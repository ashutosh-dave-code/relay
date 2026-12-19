import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import { ContactStore } from '../contacts/contact.store.js';
import type { Principal } from '../identity/identity.js';
import { InfrastructureConnections } from '../infrastructure/connections.js';
import { TemplateStore } from '../templates/template.store.js';
import { CampaignModels } from './campaign.models.js';
import { CampaignStore } from './campaign.store.js';
import { maxAttempts } from './delivery-policy.js';
import { DeliveryStore } from './delivery.store.js';
import { DeliveryTelemetry } from './delivery-telemetry.js';
import { DispatchCoordinator } from './dispatch-coordinator.js';

describe('delivery optimization (no network)', () => {
  const id = new Types.ObjectId();
  const org = new Types.ObjectId();
  const principal: Principal = {
    organisationId: org,
    kind: 'user',
    userId: new Types.ObjectId(),
    role: 'org_admin',
  };
  const record = vi.fn();
  const set = vi.fn();
  const evaluate = vi.fn();
  const queryResult = vi.fn();
  const findOneAndUpdate = vi.fn(() => ({
    lean: () => ({ exec: queryResult }),
  }));
  const aggregateResult = vi.fn();
  const aggregate = vi.fn(() => ({ exec: aggregateResult }));
  const campaignResult = vi.fn();
  const module = Test.createTestingModule({
    providers: [
      {
        provide: CampaignModels,
        useValue: {
          messages: { findOneAndUpdate, aggregate },
          campaigns: {
            findOne: () => ({ lean: () => ({ exec: campaignResult }) }),
          },
          db: { collection: () => ({ findOne: () => null }) },
        },
      },
      { provide: ContactStore, useValue: {} },
      { provide: TemplateStore, useValue: {} },
      {
        provide: InfrastructureConnections,
        useValue: { redis: { set, eval: evaluate } },
      },
      { provide: DeliveryTelemetry, useValue: { record } },
    ],
  });
  let claims: DeliveryStore;
  let campaigns: CampaignStore;
  let dispatch: DispatchCoordinator;

  beforeAll(async () => {
    const deps = await module.compile();
    const models = deps.get(CampaignModels);
    const telemetry = deps.get(DeliveryTelemetry);
    claims = new DeliveryStore(models, telemetry);
    campaigns = new CampaignStore(
      models,
      deps.get(ContactStore),
      deps.get(TemplateStore),
    );
    dispatch = new DispatchCoordinator(
      deps.get(InfrastructureConnections),
      telemetry,
    );
    await deps.close();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    findOneAndUpdate.mockImplementation(() => ({
      lean: () => ({ exec: queryResult }),
    }));
    aggregate.mockImplementation(() => ({ exec: aggregateResult }));
  });

  it('leases a due retry with one sorted conditional write, including crash-expired queued rows', async () => {
    queryResult.mockResolvedValue({ _id: id });
    await claims.claim({ _id: org, campaigns: [id] }, true);
    expect(findOneAndUpdate).toHaveBeenCalledExactlyOnceWith(
      {
        organisationId: org,
        campaignId: { $in: [id] },
        status: { $in: ['queued', 'retrying'] },
        attemptsUsed: { $gt: 0, $lt: maxAttempts },
        nextAttemptAt: { $lte: expect.any(Date) },
        leaseUntil: { $lte: expect.any(Date) },
      },
      [
        {
          $set: {
            attemptsUsed: { $add: ['$attemptsUsed', 1] },
            leaseUntil: expect.any(Date),
            leaseToken: expect.any(String),
            nextAttemptAt: {
              $add: [
                expect.any(Date),
                { $arrayElemAt: [expect.any(Array), '$attemptsUsed'] },
              ],
            },
          },
        },
      ],
      {
        sort: { nextAttemptAt: 1, _id: 1 },
        updatePipeline: true,
        returnDocument: 'after',
        writeConcern: { w: 'majority' },
      },
    );
  });

  it('falls back to a normal claim when no retry is due without dropping the attempt cap', async () => {
    queryResult.mockResolvedValueOnce(null).mockResolvedValueOnce({ _id: id });
    await expect(
      claims.claim({ _id: org, campaigns: [id] }, true),
    ).resolves.toEqual({ _id: id });
    expect(findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ attemptsUsed: { $lt: maxAttempts } }),
      expect.any(Array),
      expect.any(Object),
    );
    expect(record).toHaveBeenCalledWith('claim', 'miss', expect.any(Number));
  });

  it('uses the shared retry phase on a standard tenant turn', async () => {
    evaluate.mockResolvedValueOnce(['a', 3]).mockResolvedValueOnce(['a', 0]);
    await expect(dispatch.next(['b', 'a'])).resolves.toEqual({
      id: 'a',
      preferRetry: false,
    });
    await expect(dispatch.next(['b', 'a'])).resolves.toEqual({
      id: 'a',
      preferRetry: true,
    });
    expect(evaluate).toHaveBeenCalledWith(
      expect.any(String),
      5,
      'relay:delivery:turn',
      'relay:delivery:cooldown:a',
      'relay:delivery:cooldown:b',
      'relay:delivery:retry-turn:a',
      'relay:delivery:retry-turn:b',
      'a',
      'b',
    );
  });

  it('keeps local waiters out of Redis while admitting a different tenant independently', async () => {
    set.mockResolvedValue('OK');
    evaluate.mockResolvedValue(1);
    let release = () => {};
    let signalEntry = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      signalEntry = resolve;
    });
    const first = dispatch.serializeAdmission('a', () => {
      signalEntry();
      return held;
    });
    await entered;
    const second = dispatch.serializeAdmission('a', async () => 'second');
    await expect(
      dispatch.serializeAdmission('b', async () => 'other'),
    ).resolves.toBe('other');
    expect(
      set.mock.calls.filter(([key]) => key === 'relay:delivery:admission:a'),
    ).toHaveLength(1);
    release();
    await first;
    await expect(second).resolves.toBe('second');
    expect(
      set.mock.calls.filter(([key]) => key === 'relay:delivery:admission:a'),
    ).toHaveLength(2);
  });

  it('fails closed when Redis acquisition fails and does not strand the local tenant', async () => {
    const action = vi.fn().mockResolvedValue('allowed');
    set
      .mockRejectedValueOnce(new Error('Redis down'))
      .mockResolvedValueOnce('OK');
    evaluate.mockResolvedValueOnce(1);
    await expect(
      dispatch.serializeAdmission('a', action),
    ).rejects.toMatchObject({ status: 503 });
    expect(action).not.toHaveBeenCalled();
    await expect(dispatch.serializeAdmission('a', action)).resolves.toBe(
      'allowed',
    );
  });

  it('bounds local waiting without starting a second admission after the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    set.mockResolvedValue('OK');
    evaluate.mockResolvedValue(1);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = dispatch.serializeAdmission('a', () => held);
    const action = vi.fn().mockResolvedValue('too late');
    const waiting = expect(
      dispatch.serializeAdmission('a', action),
    ).rejects.toMatchObject({ status: 409 });
    try {
      await vi.advanceTimersByTimeAsync(951);
      await waiting;
      expect(action).not.toHaveBeenCalled();
      expect(set).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledWith(
        'admissionWait',
        'busy',
        expect.any(Number),
      );
    } finally {
      release();
      await first;
      vi.useRealTimers();
    }
  });

  it('separates waiting retries from charged reattempts in a tenant-scoped snapshot', async () => {
    campaignResult.mockResolvedValue({
      status: 'Running',
      sealedAt: new Date(),
    });
    aggregateResult.mockResolvedValue([
      {
        _id: 'queued',
        count: 2,
        recent: 0,
        pendingRetries: 1,
        cumulativeRetries: 0,
        maxAttemptsUsed: 1,
      },
      {
        _id: 'retrying',
        count: 1,
        recent: 0,
        pendingRetries: 1,
        cumulativeRetries: 0,
        maxAttemptsUsed: 1,
      },
      {
        _id: 'sent',
        count: 1,
        recent: 1,
        pendingRetries: 0,
        cumulativeRetries: 2,
        maxAttemptsUsed: 3,
      },
    ]);
    await expect(campaigns.progress(principal, id)).resolves.toMatchObject({
      targeted: 4,
      queued: 2,
      retrying: 1,
      pendingRetries: 2,
      cumulativeRetries: 2,
      maxAttemptsUsed: 3,
      sendRate: 0.1,
      averageSendRate: null,
    });
    expect(aggregate).toHaveBeenCalledWith(
      [
        { $match: { organisationId: org, campaignId: id } },
        expect.objectContaining({ $group: expect.any(Object) }),
      ],
      { maxTimeMS: undefined },
    );
  });

  it('zeroes the completed live rate even when recent receipts remain in the window', async () => {
    campaignResult.mockResolvedValue({
      status: 'Completed',
      startedAt: new Date(1000),
      finishedAt: new Date(3000),
    });
    aggregateResult.mockResolvedValue([
      {
        _id: 'sent',
        count: 6,
        recent: 6,
        pendingRetries: 0,
        cumulativeRetries: 0,
        maxAttemptsUsed: 1,
      },
    ]);
    await expect(campaigns.progress(principal, id)).resolves.toMatchObject({
      sent: 6,
      sendRate: 0,
      averageSendRate: 3,
    });
  });
});

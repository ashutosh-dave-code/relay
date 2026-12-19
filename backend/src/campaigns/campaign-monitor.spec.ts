import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Principal } from '../identity/identity.js';
import { CampaignMonitor } from './campaign-monitor.js';
import { CampaignModels } from './campaign.models.js';
import { CampaignStore } from './campaign.store.js';
import { OperatorMetricsStore } from './operator-metrics.store.js';

describe('monitoring read policy', () => {
  const id = new Types.ObjectId();
  const principal: Principal = {
    organisationId: new Types.ObjectId(),
    kind: 'user',
    userId: new Types.ObjectId(),
    role: 'org_member',
  };
  const other = { ...principal, organisationId: new Types.ObjectId() };
  const progress = vi.fn();
  const aggregate = vi.fn();
  const find = vi.fn();
  let campaigns: CampaignStore;
  let metrics: OperatorMetricsStore;

  beforeAll(async () => {
    const deps = await Test.createTestingModule({
      providers: [
        { provide: CampaignStore, useValue: { progress } },
        {
          provide: CampaignModels,
          useValue: {
            db: { collection: () => ({ find }) },
            messages: { aggregate },
          },
        },
      ],
    }).compile();
    campaigns = deps.get(CampaignStore);
    metrics = new OperatorMetricsStore(deps.get(CampaignModels));
    await deps.close();
  });

  beforeEach(() => vi.resetAllMocks());

  it('shares reads only within one tenant/campaign and releases each slot once', async () => {
    const monitor = new CampaignMonitor(campaigns);
    progress.mockResolvedValue({ targeted: 4 });
    const stream = monitor.open(principal, id);
    const same = monitor.open(principal, id);
    const foreign = monitor.open(other, id);
    await Promise.all([stream.snapshot(), same.snapshot(), foreign.snapshot()]);
    await same.snapshot();
    expect(progress).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenCalledWith(principal, id, 1500);
    expect(progress).toHaveBeenCalledWith(other, id, 1500);
    stream.close();
    stream.close();
    same.close();
    foreign.close();
    const reconnect = monitor.open(principal, id);
    await reconnect.snapshot();
    expect(progress).toHaveBeenCalledTimes(3);
    monitor.onModuleDestroy();
    expect(reconnect.shutdown.aborted).toBe(true);
    reconnect.close();
  });

  it('limits concurrent viewers for one tenant without blocking another tenant', () => {
    const monitor = new CampaignMonitor(campaigns);
    const streams = Array.from({ length: 8 }, () =>
      monitor.open(principal, id),
    );
    expect(() => monitor.open(principal, id)).toThrow(
      'Too many monitoring connections',
    );
    const another = monitor.open(other, id);
    streams.pop()?.close();
    monitor.open(principal, id).close();
    for (const stream of streams) stream.close();
    another.close();
  });

  it('queries only displayed organisations and reports windowed rates and idle defaults', async () => {
    const a = principal.organisationId;
    const b = other.organisationId;
    const cursor = new Types.ObjectId();
    const limit = vi
      .fn()
      .mockReturnValue({
        toArray: async () => [
          { _id: a, name: 'A', slug: 'a', plan: 'growth', sendingPaused: true },
          { _id: b, name: 'B', slug: 'b', plan: 'starter' },
          { _id: new Types.ObjectId() },
        ],
      });
    find.mockReturnValue({ sort: () => ({ limit }) });
    aggregate.mockReturnValue({
      option: () => ({
        exec: async () => [
          { _id: a, queueDepth: 9, recentlySent: 15, sent: 18, failed: 2 },
        ],
      }),
    });
    const data = await metrics.list(2, cursor.toHexString());
    expect(find).toHaveBeenCalledWith(
      { _id: { $gt: cursor } },
      expect.any(Object),
    );
    expect(limit).toHaveBeenCalledWith(3);
    expect(aggregate).toHaveBeenCalledWith([
      {
        $match: {
          organisationId: { $in: [a, b] },
          $or: [
            { status: { $in: ['queued', 'retrying'] } },
            {
              status: { $in: ['sent', 'failed'] },
              terminalAt: {
                $gt: new Date(data.measuredAt.getTime() - 60_000),
                $lte: data.measuredAt,
              },
            },
          ],
        },
      },
      expect.objectContaining({ $group: expect.any(Object) }),
    ]);
    expect(data).toMatchObject({
      data: [
        {
          organisationId: a.toHexString(),
          messagesPerSecond: 30,
          sendingPaused: true,
          queueDepth: 9,
          throughput: 1.5,
          failureRate: 0.1,
        },
        {
          organisationId: b.toHexString(),
          messagesPerSecond: 10,
          sendingPaused: false,
          queueDepth: 0,
          throughput: 0,
          failureRate: 0,
        },
      ],
      page: { nextCursor: b.toHexString() },
    });
  });
});

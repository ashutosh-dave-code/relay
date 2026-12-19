import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { ClientSession, mongo, Types } from 'mongoose';
import type { Plan } from '../identity/identity.js';
import { CampaignModels } from './campaign.models.js';
import { pendingStatuses } from './campaign-models.js';
import type { Campaign, DeliveryMessage } from './campaign-models.js';
import { leaseMs, maxAttempts, retryDelayMs } from './delivery-policy.js';
import { DeliveryTelemetry } from './delivery-telemetry.js';

export interface ManagedAttempt {
  _id: string;
  organisationId: Types.ObjectId;
  campaignId: Types.ObjectId;
  contactId: Types.ObjectId;
  messageId: Types.ObjectId;
  messageKey?: string;
}

interface Organisation {
  _id: Types.ObjectId;
  plan: Plan;
  sendingPaused?: boolean;
  admissionVersion?: number;
}

interface ContactGate {
  _id: Types.ObjectId;
  organisationId: Types.ObjectId;
  optedOutAt: Date | null;
  deletedAt: Date | null;
  emailNormalized?: string | null;
  phoneE164?: string | null;
  admissionVersion: number;
}

export type AdmissionSchemas = {
  [key: `${string}.messages`]: DeliveryMessage;
  [key: `${string}.campaigns`]: Campaign;
  [key: `${string}.organisations`]: Organisation;
  [key: `${string}.contacts`]: ContactGate;
};

type Lane = { _id: Types.ObjectId; campaigns: Types.ObjectId[] };
type Claimed = DeliveryMessage & { _id: Types.ObjectId };

export class DeliveryGateError extends ConflictException {
  constructor(code: string, message: string) {
    super({ code, message });
  }
}

@Injectable()
export class DeliveryStore {
  constructor(
    private readonly models: CampaignModels,
    private readonly telemetry: DeliveryTelemetry,
  ) {}

  private get orgs() {
    return this.models.db.collection<Organisation>('organisations');
  }

  async setOrganisationPause(id: Types.ObjectId, paused: boolean) {
    const org = await this.orgs.findOneAndUpdate(
      { _id: id },
      { $set: { sendingPaused: paused } },
      { returnDocument: 'after', writeConcern: { w: 'majority' } },
    );
    if (!org) throw new NotFoundException();
    return { organisationId: id.toHexString(), sendingPaused: paused };
  }

  async plan(organisationId: Types.ObjectId): Promise<Plan> {
    const org = await this.orgs.findOne({ _id: organisationId });
    if (!org || org.sendingPaused)
      throw new DeliveryGateError(
        'DELIVERY_PAUSED',
        'Organisation is not sending',
      );
    return org.plan;
  }

  activeLanes() {
    return this.models.campaigns
      .aggregate<Lane>([
        { $match: { status: 'Running', sealedAt: { $ne: null } } },
        { $group: { _id: '$organisationId', campaigns: { $push: '$_id' } } },
        {
          $lookup: {
            from: 'organisations',
            localField: '_id',
            foreignField: '_id',
            as: 'org',
          },
        },
        {
          $match: {
            'org.0': { $exists: true },
            'org.sendingPaused': { $ne: true },
          },
        },
        { $project: { campaigns: 1 } },
      ])
      .exec();
  }

  /** A reserved turn prefers due retries, but still sends regular work if none are ready. */
  async claim(lane: Lane, preferRetry = false) {
    const retry = preferRetry ? await this.claimReady(lane, true) : null;
    return retry ?? this.claimReady(lane, false);
  }

  /** Atomically choose and lease the oldest eligible row without a competing read/CAS round trip. */
  private async claimReady(lane: Lane, retriesOnly: boolean) {
    const started = performance.now();
    const now = new Date();
    const eligible = {
      organisationId: lane._id,
      campaignId: { $in: lane.campaigns },
      status: { $in: pendingStatuses },
      nextAttemptAt: { $lte: now },
      leaseUntil: { $lte: now },
      attemptsUsed: { $lt: maxAttempts, ...(retriesOnly && { $gt: 0 }) },
    };
    const delays = Array.from({ length: maxAttempts }, (_, index) =>
      retryDelayMs(index + 1),
    );
    const query = this.models.messages
      .findOneAndUpdate(
        eligible,
        [
          {
            $set: {
              attemptsUsed: { $add: ['$attemptsUsed', 1] },
              leaseToken: randomUUID(),
              leaseUntil: new Date(now.getTime() + leaseMs),
              // Stage expressions see the pre-claim budget. A crash still leaves a durable retry floor.
              nextAttemptAt: {
                $add: [now, { $arrayElemAt: [delays, '$attemptsUsed'] }],
              },
            },
          },
        ],
        {
          sort: { nextAttemptAt: 1, _id: 1 },
          returnDocument: 'after',
          updatePipeline: true,
          writeConcern: { w: 'majority' },
        },
      )
      .lean();
    try {
      const result = await query.exec();
      this.telemetry.record('claim', result ? 'ok' : 'miss', started);
      return result;
    } catch (error) {
      this.telemetry.record('claim', 'error', started);
      throw error;
    }
  }

  /** Only a worker that still owns the reservation can release it or refund a proved deferral. */
  async release(
    message: Claimed,
    code: string,
    retryMs: number,
    refund = false,
    skip = false,
  ) {
    const now = new Date();
    const exhausted = !refund && message.attemptsUsed >= maxAttempts;
    const status = skip
      ? 'skipped'
      : exhausted
        ? 'failed'
        : refund && message.attemptsUsed === 1
          ? 'queued'
          : 'retrying';
    await this.models.messages
      .updateOne(
        {
          _id: message._id,
          leaseToken: message.leaseToken,
          status: { $in: pendingStatuses },
        },
        {
          $set: {
            status,
            reasonCode: code,
            leaseUntil: new Date(0),
            ...(skip || exhausted ? { terminalAt: now } : {}),
          },
          $max: { nextAttemptAt: new Date(now.getTime() + retryMs) },
          $unset: { leaseToken: 1 },
          ...(refund && { $inc: { attemptsUsed: -1 } }),
        },
      )
      .exec();
  }

  async expireExhausted() {
    const now = new Date();
    await this.models.messages
      .updateMany(
        {
          status: { $in: pendingStatuses },
          attemptsUsed: { $gte: maxAttempts },
          leaseUntil: { $lte: now },
        },
        {
          $set: {
            status: 'failed',
            reasonCode: 'ATTEMPTS_EXHAUSTED',
            terminalAt: now,
          },
          $unset: { leaseToken: 1 },
        },
      )
      .exec();
  }

  /** Report a lost HTTP reply from the durable send state, not from the socket error. */
  async wasAccepted(id: Types.ObjectId, key: string) {
    return Boolean(
      await this.models.messages
        .findOne({ _id: id, providerKey: key, status: 'sent' })
        .select('_id')
        .read('primary')
        .readConcern('majority')
        .lean()
        .exec(),
    );
  }

  /** Build the ordered writes that make consent/control changes conflict with a provider decision. */
  admissionWrites(
    attempt: ManagedAttempt,
    dispatchToken: string,
    to: string,
    acceptedAt: Date | null,
    retryAt?: Date,
  ): mongo.ClientBulkWriteModel<AdmissionSchemas>[] {
    const db = this.models.db.databaseName;
    const contactFilter = {
      _id: attempt.contactId,
      organisationId: attempt.organisationId,
    };
    return [
      {
        namespace: `${db}.messages`,
        name: 'updateOne',
        filter: {
          _id: attempt.messageId,
          providerKey: attempt.messageKey ?? attempt._id,
          organisationId: attempt.organisationId,
          campaignId: attempt.campaignId,
          contactId: attempt.contactId,
          to,
          leaseToken: dispatchToken,
          leaseUntil: { $gt: new Date() },
          admissionToken: { $ne: dispatchToken },
          status: { $in: pendingStatuses },
        },
        update: {
          $set: {
            admissionToken: dispatchToken,
            ...(acceptedAt && {
              status: 'sent',
              sentAt: acceptedAt,
              terminalAt: acceptedAt,
            }),
          },
          ...(acceptedAt && {
            $unset: { leaseToken: 1, reasonCode: 1, reason: 1 },
          }),
          ...(retryAt && { $max: { nextAttemptAt: retryAt } }),
        },
      },
      {
        namespace: `${db}.campaigns`,
        name: 'updateOne',
        filter: {
          _id: attempt.campaignId,
          organisationId: attempt.organisationId,
          status: 'Running',
          sealedAt: { $ne: null },
        },
        update: { $inc: { admissionVersion: 1 } },
      },
      {
        namespace: `${db}.organisations`,
        name: 'updateOne',
        filter: { _id: attempt.organisationId, sendingPaused: { $ne: true } },
        update: { $inc: { admissionVersion: 1 } },
      },
      {
        namespace: `${db}.contacts`,
        name: 'updateOne',
        filter: {
          ...contactFilter,
          optedOutAt: null,
          deletedAt: null,
          $or: [
            { emailNormalized: to },
            { emailNormalized: null, phoneE164: to },
          ],
        },
        update: { $inc: { admissionVersion: 1 } },
      },
    ];
  }

  /** Diagnose a missed fence on the transaction snapshot; the caller rolls back all writes. */
  async failedAdmission(
    attempt: ManagedAttempt,
    fenceIndex: number,
    session: ClientSession,
  ): Promise<never> {
    if (fenceIndex === 0)
      throw new DeliveryGateError(
        'DELIVERY_STALE',
        'Dispatch lease is not active',
      );
    if (fenceIndex === 1) {
      const current = await this.models.campaigns
        .findById(attempt.campaignId)
        .session(session)
        .lean()
        .exec();
      if (current?.status === 'Cancelled')
        throw new DeliveryGateError('CANCELLED', 'Campaign was cancelled');
      throw new DeliveryGateError('DELIVERY_PAUSED', 'Campaign is not sending');
    }
    if (fenceIndex === 2)
      throw new DeliveryGateError(
        'DELIVERY_PAUSED',
        'Organisation is not sending',
      );

    const current = await this.models.db
      .collection<ContactGate>('contacts')
      .findOne(
        { _id: attempt.contactId, organisationId: attempt.organisationId },
        { session },
      );
    if (current?.optedOutAt)
      throw new DeliveryGateError('OPTED_OUT', 'Contact opted out');
    throw new DeliveryGateError(
      'ADDRESS_UNAVAILABLE',
      'Contact or its original address is unavailable',
    );
  }
}

import { ConflictException, Injectable } from '@nestjs/common';
import { mongo, Schema, Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import { DeliveryTelemetry } from '../campaigns/delivery-telemetry.js';
import type { AdmissionSchemas } from '../campaigns/delivery.store.js';
import { InfrastructureConnections } from '../infrastructure/connections.js';
import {
  providerKeyPattern,
  providerPayloadDigest,
  replayWindowMs,
} from './provider-attempt.js';
import type { TrustedProviderAttempt } from './provider-attempt.js';
import type { ProviderOutcome } from './provider-outcome.js';

export type ProviderDecision = Exclude<ProviderOutcome, 'delayed'>;

interface ProviderAttempt {
  _id: string;
  organisationId: Types.ObjectId;
  campaignId: Types.ObjectId;
  contactId: Types.ObjectId;
  messageId?: Types.ObjectId;
  messageKey?: string;
  claimedAt?: Date;
  backoffMs?: number;
  payloadDigest: string;
  replayUntil: Date | null;
  result?: ProviderDecision;
}

type Receipt = Pick<
  ProviderAttempt,
  'organisationId' | 'campaignId' | 'contactId'
> & {
  attemptKey: string;
  acceptedAt: Date;
  delayedResponse: boolean;
  admittedAt?: Date;
};

type DecisionSchemas = AdmissionSchemas & {
  [key: `${string}.providerAttempts`]: ProviderAttempt;
  [key: `${string}.providerReceipts`]: Receipt;
};

class AlreadyDecided extends Error {}

const attemptSchema = new Schema<ProviderAttempt>(
  {
    _id: { type: String, required: true },
    organisationId: { type: Schema.Types.ObjectId, required: true },
    campaignId: { type: Schema.Types.ObjectId, required: true },
    contactId: { type: Schema.Types.ObjectId, required: true },
    messageId: Schema.Types.ObjectId,
    messageKey: String,
    claimedAt: Date,
    backoffMs: Number,
    payloadDigest: { type: String, required: true },
    replayUntil: { type: Date, default: null },
    result: String,
  },
  { versionKey: false },
);

const receiptSchema = new Schema<Receipt>(
  {
    organisationId: { type: Schema.Types.ObjectId, required: true },
    campaignId: { type: Schema.Types.ObjectId, required: true },
    contactId: { type: Schema.Types.ObjectId, required: true },
    attemptKey: { type: String, required: true },
    acceptedAt: { type: Date, required: true },
    delayedResponse: { type: Boolean, required: true },
    admittedAt: Date,
  },
  { versionKey: false },
);

@Injectable()
export class MockProviderStore {
  private collections?: Promise<unknown>;

  constructor(
    private readonly infrastructure: InfrastructureConnections,
    private readonly telemetry: DeliveryTelemetry,
  ) {}

  private get attempts() {
    return this.infrastructure.mongo.model(
      'RelayProviderAttempt',
      attemptSchema,
      'providerAttempts',
    );
  }

  private get receipts() {
    return this.infrastructure.mongo.model(
      'RelayProviderReceipt',
      receiptSchema,
      'providerReceipts',
    );
  }

  private ready() {
    this.collections ??= Promise.all([
      this.attempts.createCollection(),
      this.receipts.createCollection(),
    ]).catch((error: unknown) => {
      this.collections = undefined;
      throw error;
    });
    return this.collections;
  }

  findAttempt(key: string) {
    return this.attempts
      .findById(key)
      .read('primary')
      .readConcern('majority')
      .lean()
      .exec();
  }

  /** Internal registration port. Reusing a key cannot change its trusted identity or payload. */
  async register(input: TrustedProviderAttempt): Promise<void> {
    if (!providerKeyPattern.test(input.idempotencyKey))
      throw new Error('Invalid provider key');
    await this.ready();
    const data = {
      _id: input.idempotencyKey,
      organisationId: input.organisationId,
      campaignId: input.campaignId,
      contactId: input.contactId,
      messageId: input.messageId,
      messageKey: input.messageKey,
      claimedAt: input.claimedAt,
      backoffMs: input.backoffMs,
      payloadDigest: providerPayloadDigest(input),
      replayUntil: null,
    };
    try {
      await this.attempts.create([data], { w: 'majority' });
    } catch (error) {
      if (
        typeof error !== 'object' ||
        error === null ||
        !('code' in error) ||
        error.code !== 11000
      )
        throw error;
      const existing = await this.findAttempt(input.idempotencyKey);
      if (
        !existing ||
        !existing.organisationId.equals(data.organisationId) ||
        !existing.campaignId.equals(data.campaignId) ||
        !existing.contactId.equals(data.contactId) ||
        existing.messageId?.toHexString() !== data.messageId?.toHexString() ||
        existing.messageKey !== data.messageKey ||
        existing.claimedAt?.getTime() !== data.claimedAt?.getTime() ||
        existing.backoffMs !== data.backoffMs ||
        existing.payloadDigest !== data.payloadDigest
      )
        throw new ConflictException(
          'Provider key already belongs to a different attempt',
        );
    }
  }

  /** Commit the first outcome and any receipt together, before responding or simulating a slow reply. */
  async decide(
    attempt: Pick<
      ProviderAttempt,
      '_id' | 'organisationId' | 'campaignId' | 'contactId'
    >,
    outcome: ProviderOutcome,
    managed?: {
      admittedAt: Date;
      fences: (
        decidedAt: Date,
      ) => mongo.ClientBulkWriteModel<AdmissionSchemas>[];
      failedFence: (index: number, session: ClientSession) => Promise<never>;
    },
  ): Promise<boolean> {
    await this.ready();
    const result = outcome === 'delayed' ? 'accepted' : outcome;
    const db = this.attempts.db.name;
    const session = await this.infrastructure.mongo.startSession();
    try {
      return await this.telemetry.transaction(
        result === 'accepted' ? 'acceptTransaction' : 'rejectTransaction',
        () =>
          session.withTransaction(
            async () => {
              const decidedAt = new Date();
              const fences = managed?.fences(decidedAt) ?? [];
              // One command includes the replay CAS, every control fence, and the receipt.
              // A missed CAS/fence aborts *all* writes; a receipt is never visible alone.
              const operations: mongo.ClientBulkWriteModel<DecisionSchemas>[] =
                [
                  {
                    namespace: `${db}.providerAttempts`,
                    name: 'updateOne',
                    filter: {
                      _id: attempt._id,
                      $or: [
                        { replayUntil: null },
                        { replayUntil: { $lte: decidedAt } },
                      ],
                    },
                    update: {
                      $set: {
                        result,
                        replayUntil: new Date(
                          decidedAt.getTime() + replayWindowMs,
                        ),
                      },
                    },
                  },
                  ...fences,
                ];
              if (result === 'accepted') {
                operations.push({
                  namespace: `${db}.providerReceipts`,
                  name: 'insertOne',
                  document: {
                    organisationId: attempt.organisationId,
                    campaignId: attempt.campaignId,
                    contactId: attempt.contactId,
                    attemptKey: attempt._id,
                    acceptedAt: decidedAt,
                    delayedResponse: outcome === 'delayed',
                    admittedAt: managed?.admittedAt,
                  },
                });
              }
              const bulk = await this.infrastructure.mongo
                .getClient()
                .bulkWrite<DecisionSchemas>(operations, {
                  session,
                  verboseResults: true,
                })
                .catch((error: unknown) => {
                  // Expose the original label so withTransaction can retry a
                  // transient conflict instead of charging it as a provider failure.
                  if (
                    error instanceof mongo.MongoClientBulkWriteError &&
                    error.cause instanceof mongo.MongoError &&
                    error.cause.hasErrorLabel('TransientTransactionError')
                  ) {
                    throw error.cause;
                  }
                  throw error;
                });
              if (!bulk.updateResults?.get(0)?.matchedCount)
                throw new AlreadyDecided();
              if (managed && bulk.matchedCount !== 1 + fences.length) {
                const missed = fences.findIndex(
                  (_, index) =>
                    !bulk.updateResults?.get(index + 1)?.matchedCount,
                );
                await managed.failedFence(missed, session);
              }
              return true;
            },
            { writeConcern: { w: 'majority' } },
          ),
      );
    } catch (error) {
      if (error instanceof AlreadyDecided) return false;
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async stats() {
    const counts = await this.receipts
      .aggregate<{
        _id: Types.ObjectId;
        delivered: number;
        duplicates: number;
      }>([
        {
          $group: {
            _id: {
              org: '$organisationId',
              campaign: '$campaignId',
              contact: '$contactId',
            },
            delivered: { $sum: 1 },
          },
        },
        {
          $group: {
            _id: '$_id.org',
            delivered: { $sum: '$delivered' },
            duplicates: { $sum: { $cond: [{ $gt: ['$delivered', 1] }, 1, 0] } },
          },
        },
      ])
      .read('primary')
      .readConcern('majority')
      .exec();
    return {
      totalDelivered: counts.reduce((sum, item) => sum + item.delivered, 0),
      deliveredPerOrganisation: Object.fromEntries(
        counts.map((item) => [item._id.toHexString(), item.delivered]),
      ),
      duplicateContactCampaigns: counts.reduce(
        (sum, item) => sum + item.duplicates,
        0,
      ),
    };
  }
}

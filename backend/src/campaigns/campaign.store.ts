import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { ContactStore } from '../contacts/contact.store.js';
import { resourceId } from '../http/tenant-resource.js';
import { tenantScope } from '../identity/identity.js';
import type { Principal } from '../identity/identity.js';
import { TemplateStore } from '../templates/template.store.js';
import { renderTemplate } from '../templates/template-render.js';
import { CampaignModels } from './campaign.models.js';
import { pendingStatuses } from './campaign-models.js';
import { maxAttempts } from './delivery-policy.js';
import type {
  Campaign,
  CampaignState,
  DeliveryMessage,
  DraftFields,
  MessageStatus,
} from './campaign-models.js';

const materializationBatch = 250;
export const invalidState = () =>
  new ConflictException({
    code: 'INVALID_STATE',
    message: 'Campaign action is not allowed in its current state',
  });

export function presentCampaign(c: Campaign & { _id: Types.ObjectId }) {
  return {
    id: c._id.toHexString(),
    name: c.name,
    templateId: c.templateId.toHexString(),
    templateVersion: c.templateSnapshot?.version ?? null,
    tags: c.tags,
    variables: c.variables,
    status: c.status,
    scheduledAt: c.scheduledAt,
    startedAt: c.startedAt,
    finishedAt: c.finishedAt,
    initializing: c.status === 'Running' && !c.sealedAt,
    targeted: c.targeted,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

@Injectable()
export class CampaignStore {
  private completionCursor?: Types.ObjectId;

  constructor(
    private readonly models: CampaignModels,
    private readonly contacts: ContactStore,
    private readonly templates: TemplateStore,
  ) {}

  async require(principal: Principal, id: Types.ObjectId) {
    const campaign = await this.models.campaigns
      .findOne({ _id: id, ...tenantScope(principal) })
      .lean()
      .exec();
    if (!campaign) throw new NotFoundException();
    return campaign;
  }

  async list(
    principal: Principal,
    limit: number,
    cursor?: string,
    status?: CampaignState,
  ) {
    if (cursor) await this.require(principal, resourceId(cursor));
    const rows = await this.models.campaigns
      .find({
        ...tenantScope(principal),
        ...(status && { status }),
        ...(cursor && { _id: { $lt: resourceId(cursor) } }),
      })
      .sort({ _id: -1 })
      .limit(limit + 1)
      .lean()
      .exec();
    const data = rows.slice(0, limit).map(presentCampaign);
    return {
      data,
      page: {
        nextCursor: rows.length > limit ? (data.at(-1)?.id ?? null) : null,
      },
    };
  }

  async create(principal: Principal, draft: DraftFields) {
    await this.templates.require(principal, draft.templateId);
    await this.models.ensureIndexes();
    return this.models.campaigns.create({
      ...draft,
      ...tenantScope(principal),
    });
  }

  async patch(
    principal: Principal,
    id: Types.ObjectId,
    patch: Partial<DraftFields>,
  ) {
    if (patch.templateId)
      await this.templates.require(principal, patch.templateId);
    const campaign = await this.models.campaigns
      .findOneAndUpdate(
        { ...tenantScope(principal), _id: id, status: 'Draft' },
        { $set: patch, $inc: { admissionVersion: 1 } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (!campaign) throw invalidState();
    return campaign;
  }

  async delete(principal: Principal, id: Types.ObjectId) {
    const result = await this.models.campaigns
      .deleteOne({ ...tenantScope(principal), _id: id, status: 'Draft' })
      .exec();
    if (!result.deletedCount) throw invalidState();
  }

  async launch(
    principal: Principal,
    id: Types.ObjectId,
    scheduledAt: Date | null,
  ) {
    const draft = await this.require(principal, id);
    if (draft.status !== 'Draft') {
      if (
        draft.templateSnapshot &&
        draft.scheduledAt?.getTime() === scheduledAt?.getTime()
      )
        return draft;
      throw invalidState();
    }
    if (scheduledAt && scheduledAt <= new Date()) throw invalidState();
    const template = await this.templates.require(principal, draft.templateId);
    const launched = await this.models.campaigns
      .findOneAndUpdate(
        {
          ...tenantScope(principal),
          _id: id,
          status: 'Draft',
          admissionVersion: draft.admissionVersion,
        },
        {
          $set: {
            status: scheduledAt ? 'Scheduled' : 'Running',
            scheduledAt,
            startedAt: scheduledAt ? null : new Date(),
            templateSnapshot: {
              body: template.body,
              version: template.version,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (launched) return launched;
    const current = await this.require(principal, id);
    if (
      current.templateSnapshot &&
      current.scheduledAt?.getTime() === scheduledAt?.getTime()
    )
      return current;
    throw invalidState();
  }

  async control(
    principal: Principal,
    id: Types.ObjectId,
    action: 'pause' | 'resume' | 'cancel',
  ) {
    const transition = {
      pause: { from: ['Running'], to: 'Paused' },
      resume: { from: ['Paused'], to: 'Running' },
      cancel: {
        from: ['Draft', 'Scheduled', 'Running', 'Paused'],
        to: 'Cancelled',
      },
    } as const;
    const { from, to } = transition[action];
    const changed = await this.models.campaigns
      .findOneAndUpdate(
        { ...tenantScope(principal), _id: id, status: { $in: from } },
        {
          $set: {
            status: to,
            ...(action === 'cancel' && { finishedAt: new Date() }),
          },
        },
        { returnDocument: 'after', writeConcern: { w: 'majority' } },
      )
      .lean()
      .exec();
    if (changed) return changed;
    const current = await this.require(principal, id);
    if (current.status === to) return current;
    throw invalidState();
  }

  async progress(principal: Principal, id: Types.ObjectId, maxTimeMS?: number) {
    const campaign = await this.require(principal, id);
    const measuredAt = new Date();
    const [groups, org] = await Promise.all([
      this.models.messages
        .aggregate<{
          _id: MessageStatus;
          count: number;
          recent: number;
          pendingRetries: number;
          cumulativeRetries: number;
          maxAttemptsUsed: number;
        }>(
          [
            { $match: { ...tenantScope(principal), campaignId: id } },
            {
              $group: {
                _id: '$status',
                count: { $sum: 1 },
                // The retry schedule includes crash-expired queued leases. Live and exhausted
                // reservations are not waiting to retry, and refunded deferrals do not add a charge.
                pendingRetries: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $in: ['$status', pendingStatuses] },
                          { $gt: ['$attemptsUsed', 0] },
                          { $lt: ['$attemptsUsed', maxAttempts] },
                          { $lte: ['$leaseUntil', measuredAt] },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                cumulativeRetries: {
                  $sum: { $max: [0, { $subtract: ['$attemptsUsed', 1] }] },
                },
                maxAttemptsUsed: { $max: '$attemptsUsed' },
                recent: {
                  $sum: {
                    $cond: [
                      {
                        $gte: [
                          '$sentAt',
                          new Date(measuredAt.getTime() - 10_000),
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
          ],
          { maxTimeMS },
        )
        .exec(),
      this.models.db
        .collection<{ _id: Types.ObjectId; sendingPaused?: boolean }>(
          'organisations',
        )
        .findOne({ _id: principal.organisationId }),
    ]);
    const bucket = (status: MessageStatus) =>
      groups.find((group) => group._id === status);
    const terminal =
      campaign.status === 'Completed' || campaign.status === 'Cancelled';
    const elapsedMs =
      campaign.startedAt && campaign.finishedAt
        ? campaign.finishedAt.getTime() - campaign.startedAt.getTime()
        : 0;
    const sent = bucket('sent')?.count ?? 0;
    return {
      campaignId: id.toHexString(),
      status: campaign.status,
      organisationSendingPaused: org?.sendingPaused === true,
      initializing: campaign.status === 'Running' && !campaign.sealedAt,
      targeted: groups.reduce((sum, group) => sum + group.count, 0),
      queued: bucket('queued')?.count ?? 0,
      retrying: bucket('retrying')?.count ?? 0,
      pendingRetries: groups.reduce(
        (sum, group) => sum + group.pendingRetries,
        0,
      ),
      cumulativeRetries: groups.reduce(
        (sum, group) => sum + group.cumulativeRetries,
        0,
      ),
      maxAttemptsUsed: Math.max(
        0,
        ...groups.map((group) => group.maxAttemptsUsed),
      ),
      sent,
      failed: bucket('failed')?.count ?? 0,
      skipped: bucket('skipped')?.count ?? 0,
      sendRate: terminal ? 0 : (bucket('sent')?.recent ?? 0) / 10,
      averageSendRate:
        terminal && elapsedMs > 0 ? (sent * 1000) / elapsedMs : null,
      measuredAt,
    };
  }

  async startDue() {
    const now = new Date();
    await this.models.campaigns
      .findOneAndUpdate(
        { status: 'Scheduled', scheduledAt: { $lte: now } },
        { $set: { status: 'Running', startedAt: now } },
        { sort: { scheduledAt: 1 } },
      )
      .exec();
  }

  /** Persist the audience rows and cursor together; no send can start until fan-out seals. */
  async materialize() {
    const candidate = await this.models.campaigns
      .findOne({ status: 'Running', sealedAt: null })
      .sort({ materializedAt: 1, _id: 1 })
      .lean()
      .exec();
    if (!candidate) return false;
    const session = await this.models.infrastructure.mongo.startSession();
    try {
      return await session.withTransaction(async () => {
        const now = new Date();
        const campaign = await this.models.campaigns
          .findOneAndUpdate(
            {
              _id: candidate._id,
              status: 'Running',
              sealedAt: null,
              materializationCursor: candidate.materializationCursor,
            },
            { $set: { materializedAt: now } },
            { session, returnDocument: 'after' },
          )
          .lean()
          .exec();
        if (!campaign?.templateSnapshot) return false;
        const targets = await this.contacts.campaignTargets(
          campaign.organisationId,
          campaign.tags,
          campaign.materializationCursor,
          materializationBatch,
          session,
        );
        const rows = targets.map((target): DeliveryMessage => {
          const render = renderTemplate(campaign.templateSnapshot?.body ?? '', {
            name: target.name,
            firstName: target.name.trim().split(/\s+/)[0],
            ...target.attributes,
            ...campaign.variables,
          });
          const to = target.emailNormalized ?? target.phoneE164;
          const skip = target.optedOutAt
            ? { code: 'OPTED_OUT', message: 'Contact opted out' }
            : !to
              ? {
                  code: 'NO_ADDRESS',
                  message: 'Contact has no delivery address',
                }
              : render.rendered && render.rendered.length > 20_000
                ? {
                    code: 'RENDER_LIMIT',
                    message: 'Rendered body exceeds provider limit',
                  }
                : render.reason;
          return {
            organisationId: campaign.organisationId,
            campaignId: campaign._id,
            contactId: target._id,
            providerKey: `campaign-${campaign._id.toHexString()}-${target._id.toHexString()}`,
            to: skip ? null : to,
            body: skip ? null : render.rendered,
            status: skip ? 'skipped' : 'queued',
            nextAttemptAt: now,
            leaseUntil: new Date(0),
            attemptsUsed: 0,
            ...(skip && {
              reasonCode: skip.code,
              reason: skip.message,
              terminalAt: now,
            }),
          };
        });
        if (rows.length)
          await this.models.messages.insertMany(rows, { session });
        await this.models.campaigns
          .updateOne(
            { _id: campaign._id },
            {
              $inc: { targeted: rows.length },
              $set: {
                materializationCursor:
                  targets.at(-1)?._id ?? campaign.materializationCursor,
                ...(targets.length < materializationBatch && { sealedAt: now }),
              },
            },
            { session },
          )
          .exec();
        return true;
      });
    } finally {
      await session.endSession();
    }
  }

  async cleanCancellation() {
    const c = await this.models.campaigns
      .findOne({ status: 'Cancelled', cleanedAt: null })
      .lean()
      .exec();
    if (!c) return;
    const now = new Date();
    await this.models.messages
      .updateMany(
        {
          organisationId: c.organisationId,
          campaignId: c._id,
          status: { $in: pendingStatuses },
        },
        {
          $set: {
            status: 'skipped',
            reasonCode: 'CANCELLED',
            reason: 'Campaign was cancelled',
            terminalAt: now,
          },
          $unset: { leaseToken: 1 },
        },
      )
      .exec();
    await this.models.campaigns
      .updateOne(
        { _id: c._id, status: 'Cancelled' },
        { $set: { cleanedAt: now } },
      )
      .exec();
  }

  async completeReady() {
    const rows = await this.models.campaigns
      .find({
        status: { $in: ['Running', 'Paused'] },
        sealedAt: { $ne: null },
        ...(this.completionCursor && { _id: { $gt: this.completionCursor } }),
      })
      .sort({ _id: 1 })
      .limit(50)
      .select('_id organisationId')
      .lean()
      .exec();
    this.completionCursor = rows.length === 50 ? rows.at(-1)?._id : undefined;
    for (const row of rows) {
      if (
        await this.models.messages.exists({
          organisationId: row.organisationId,
          campaignId: row._id,
          status: { $in: pendingStatuses },
        })
      )
        continue;
      // Sealed campaigns cannot gain more rows and terminal message states never reopen.
      await this.models.campaigns
        .updateOne(
          { _id: row._id, status: { $in: ['Running', 'Paused'] } },
          { $set: { status: 'Completed', finishedAt: new Date() } },
        )
        .exec();
    }
  }
}

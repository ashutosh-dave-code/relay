import { Injectable } from '@nestjs/common';
import type { Types } from 'mongoose';
import { resourceId } from '../http/tenant-resource.js';
import { planRates } from '../identity/identity.js';
import type { Plan } from '../identity/identity.js';
import { pendingStatuses } from './campaign-models.js';
import { CampaignModels } from './campaign.models.js';

interface OrganisationMetricsRow {
  _id: Types.ObjectId;
  slug: string;
  name: string;
  plan: Plan;
  sendingPaused?: boolean;
}

interface MessageMetrics {
  _id: Types.ObjectId;
  queueDepth: number;
  recentlySent: number;
  sent: number;
  failed: number;
}

@Injectable()
export class OperatorMetricsStore {
  constructor(private readonly models: CampaignModels) {}

  /** Page organisations first so the aggregation never scans all tenants or historical outcomes. */
  async list(limit: number, cursor?: string) {
    const organisations = await this.models.db
      .collection<OrganisationMetricsRow>('organisations')
      .find(cursor ? { _id: { $gt: resourceId(cursor) } } : {}, {
        projection: { slug: 1, name: 1, plan: 1, sendingPaused: 1 },
        maxTimeMS: 1_500,
      })
      .sort({ _id: 1 })
      .limit(limit + 1)
      .toArray();
    const page = organisations.slice(0, limit);
    const measuredAt = new Date();
    const oneMinuteAgo = new Date(measuredAt.getTime() - 60_000);
    const tenSecondsAgo = new Date(measuredAt.getTime() - 10_000);
    const groups = page.length
      ? await this.models.messages
          .aggregate<MessageMetrics>([
            {
              $match: {
                organisationId: {
                  $in: page.map((organisation) => organisation._id),
                },
                $or: [
                  { status: { $in: pendingStatuses } },
                  {
                    status: { $in: ['sent', 'failed'] },
                    terminalAt: { $gt: oneMinuteAgo, $lte: measuredAt },
                  },
                ],
              },
            },
            {
              $group: {
                _id: '$organisationId',
                queueDepth: {
                  $sum: {
                    $cond: [{ $in: ['$status', pendingStatuses] }, 1, 0],
                  },
                },
                recentlySent: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $eq: ['$status', 'sent'] },
                          { $gt: ['$terminalAt', tenSecondsAgo] },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                sent: { $sum: { $cond: [{ $eq: ['$status', 'sent'] }, 1, 0] } },
                failed: {
                  $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] },
                },
              },
            },
          ])
          .option({ maxTimeMS: 1_500 })
          .exec()
      : [];
    const metrics = new Map(groups.map((row) => [row._id.toHexString(), row]));
    return {
      data: page.map(({ _id, slug, name, plan, sendingPaused }) => {
        const organisationId = _id.toHexString();
        const group = metrics.get(organisationId);
        const sent = group?.sent ?? 0;
        const failed = group?.failed ?? 0;
        return {
          organisationId,
          slug,
          name,
          plan,
          messagesPerSecond: planRates[plan],
          sendingPaused: sendingPaused === true,
          queueDepth: group?.queueDepth ?? 0,
          throughput: (group?.recentlySent ?? 0) / 10,
          failureRate: sent + failed ? failed / (sent + failed) : 0,
        };
      }),
      page: {
        nextCursor:
          organisations.length > limit
            ? (page.at(-1)?._id.toHexString() ?? null)
            : null,
      },
      measuredAt,
    };
  }
}

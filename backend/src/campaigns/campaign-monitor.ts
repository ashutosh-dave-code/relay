import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import type { Types } from 'mongoose';
import type { Principal } from '../identity/identity.js';
import { CampaignStore } from './campaign.store.js';

export const snapshotIntervalMs = 3_000;
type Snapshot = Awaited<ReturnType<CampaignStore['progress']>>;
type Topic = {
  viewers: number;
  snapshot?: Snapshot;
  refreshAt: number;
  pending?: Promise<Snapshot>;
};

@Injectable()
export class CampaignMonitor implements OnModuleDestroy {
  private readonly topics = new Map<string, Topic>();
  private readonly tenantViewers = new Map<string, number>();
  private readonly shutdown = new AbortController();
  private viewers = 0;

  constructor(private readonly campaigns: CampaignStore) {}

  /** Coalesce concurrent reads by tenant and campaign; authentication is never shared. */
  open(principal: Principal, id: Types.ObjectId) {
    const org = principal.organisationId.toHexString();
    const key = `${org}:${id.toHexString()}`;
    const tenantViewers = this.tenantViewers.get(org) ?? 0;
    const existing = this.topics.get(key);
    if (
      this.viewers >= 64 ||
      tenantViewers >= 8 ||
      (!existing && this.topics.size >= 16)
    ) {
      throw new HttpException(
        {
          code: 'STREAM_LIMIT',
          message: 'Too many monitoring connections; try again later',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const topic = existing ?? { viewers: 0, refreshAt: 0 };
    this.topics.set(key, topic);
    this.viewers++;
    topic.viewers++;
    this.tenantViewers.set(org, tenantViewers + 1);
    const prune = () => {
      if (!topic.viewers && !topic.pending) this.topics.delete(key);
    };
    let closed = false;
    return {
      shutdown: this.shutdown.signal,
      snapshot: () => {
        if (topic.pending) return topic.pending;
        if (topic.snapshot && Date.now() < topic.refreshAt)
          return Promise.resolve(topic.snapshot);
        topic.pending = this.campaigns
          .progress(principal, id, 1_500)
          .then((snapshot) => {
            topic.snapshot = snapshot;
            topic.refreshAt = Date.now() + snapshotIntervalMs;
            return snapshot;
          })
          .finally(() => {
            topic.pending = undefined;
            prune();
          });
        return topic.pending;
      },
      close: () => {
        if (closed) return;
        closed = true;
        this.viewers--;
        topic.viewers--;
        const remaining = (this.tenantViewers.get(org) ?? 1) - 1;
        if (remaining) this.tenantViewers.set(org, remaining);
        else this.tenantViewers.delete(org);
        prune();
      },
    };
  }

  onModuleDestroy() {
    this.shutdown.abort();
  }
}

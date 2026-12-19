import { setTimeout as wait } from 'node:timers/promises';
import { Injectable, Logger, Module } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { MockProviderModule } from '../mock-provider/mock-provider.module.js';
import { MockProviderStore } from '../mock-provider/mock-provider.store.js';
import { CampaignModels } from './campaign.models.js';
import { CampaignPersistenceModule } from './campaign-persistence.module.js';
import { CampaignStore } from './campaign.store.js';
import { leaseMs, requestTimeoutMs, retryAfterMs } from './delivery-policy.js';
import { DeliveryStore } from './delivery.store.js';
import { DeliveryTelemetry } from './delivery-telemetry.js';
import { DispatchCoordinator } from './dispatch-coordinator.js';

// Keep capacity available while a subset of HTTP calls wait for the delayed-response timeout.
const sendSlots = 8;
const transientDeferrals = new Set([
  'GLOBAL_RATE_LIMITED',
  'PROVIDER_RATE_LIMITED',
  'PLAN_RATE_LIMITED',
  'DELIVERY_PAUSED',
  'DELIVERY_BUSY',
]);
const skippable = new Set(['CANCELLED', 'OPTED_OUT', 'ADDRESS_UNAVAILABLE']);
type Claimed = NonNullable<Awaited<ReturnType<DeliveryStore['claim']>>>;

function failureCode(body: unknown): string {
  if (
    typeof body === 'object' &&
    body !== null &&
    'error' in body &&
    typeof body.error === 'object' &&
    body.error !== null &&
    'code' in body.error &&
    typeof body.error.code === 'string'
  ) {
    return body.error.code;
  }
  return 'PROVIDER_ERROR';
}

@Injectable()
class DeliveryWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeliveryWorker.name);
  private readonly idle = new Map<string, number>();
  private loops: Promise<void>[] = [];
  private stopping = false;
  private laneCache?: Promise<
    Awaited<ReturnType<DeliveryStore['activeLanes']>>
  >;
  private refreshAt = 0;
  private pollAfter = 0;
  private readonly providerUrl =
    process.env.MOCK_PROVIDER_SEND_URL ?? 'http://api:3000/mock-provider/send';
  private readonly token = process.env.MOCK_PROVIDER_TOKEN;

  constructor(
    private readonly models: CampaignModels,
    private readonly campaigns: CampaignStore,
    private readonly delivery: DeliveryStore,
    private readonly coordinator: DispatchCoordinator,
    private readonly provider: MockProviderStore,
    private readonly telemetry: DeliveryTelemetry,
  ) {}

  async onApplicationBootstrap() {
    await this.models.ensureIndexes();
    this.loops.push(this.run('campaign maintenance', () => this.maintenance()));
    if (
      this.token &&
      Buffer.byteLength(this.token) >= 32 &&
      !/\s/.test(this.token)
    ) {
      for (let slot = 0; slot < sendSlots; slot++) {
        this.loops.push(this.run('campaign dispatch', () => this.dispatch()));
      }
    } else {
      this.logger.warn(
        'Delivery is waiting for a configured internal provider token',
      );
    }
  }

  private async run(label: string, tick: () => Promise<number>) {
    while (!this.stopping) {
      let delay = 250;
      try {
        delay = await tick();
      } catch {
        this.logger.warn(`${label} will retry`);
      }
      if (!this.stopping && delay > 0) await wait(delay);
    }
  }

  private async maintenance() {
    return this.coordinator.maintain(async () => {
      await this.campaigns.startDue();
      const materialized = await this.campaigns.materialize();
      await this.campaigns.cleanCancellation();
      await this.delivery.expireExhausted();
      await this.campaigns.completeReady();
      return materialized ? 10 : 150;
    });
  }

  private lanes() {
    const now = Date.now();
    if (!this.laneCache || now >= this.refreshAt) {
      this.refreshAt = now + 200;
      this.laneCache = this.delivery.activeLanes().catch((error: unknown) => {
        this.refreshAt = 0;
        throw error;
      });
    }
    return this.laneCache;
  }

  /** Each occupied slot owns only one Mongo lease. Ready lanes are rebuilt from Mongo every poll cycle. */
  private async dispatch() {
    const now = Date.now();
    // Free slots share a poll budget; eight idle slots should not spam the same Redis cursor.
    if (now < this.pollAfter) return this.pollAfter - now;
    this.pollAfter = now + 6;
    const lanes = await this.lanes();
    for (const [id, until] of this.idle) if (until <= now) this.idle.delete(id);
    const turn = await this.coordinator.next(
      lanes
        .map((lane) => lane._id.toHexString())
        .filter((org) => !this.idle.has(org)),
    );
    const lane = lanes.find((entry) => entry._id.toHexString() === turn?.id);
    if (!lane) {
      const sleepFor = lanes.length ? 12 : 75;
      this.pollAfter = Math.max(this.pollAfter, now + sleepFor);
      return sleepFor;
    }
    const message = await this.delivery.claim(lane, turn?.preferRetry);
    if (!message) {
      this.idle.set(lane._id.toHexString(), Date.now() + 65);
      return 15;
    }
    await this.send(message);
    return 0;
  }

  /** Measure response headers or timeout separately from Mongo registration and reconciliation. */
  private async providerResponse(
    providerKey: string,
    leaseToken: string,
    to: string,
    body: string,
  ) {
    const started = performance.now();
    const signal = AbortSignal.timeout(requestTimeoutMs);
    try {
      const response = await fetch(this.providerUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': providerKey,
          'X-Relay-Dispatch-Token': leaseToken,
        },
        body: JSON.stringify({ to, body }),
        signal,
        redirect: 'error',
      });
      this.telemetry.record(
        'providerResponse',
        response.ok ? 'ok' : 'httpError',
        started,
      );
      return response;
    } catch (error) {
      this.telemetry.record(
        'providerResponse',
        signal.aborted ? 'timeout' : 'error',
        started,
      );
      throw error;
    }
  }

  private async send(message: Claimed) {
    const { providerKey, leaseToken, to, body } = message;
    if (!leaseToken || !to || body === null) {
      await this.delivery.release(message, 'INVALID_PAYLOAD', 0, false, true);
      return;
    }
    // The atomic claim only returns pending rows. The provider rechecks the lease and reconciles
    // existing acceptance; a preflight majority read here would not fence a concurrent acceptance.
    try {
      // An HTTP key replays every outcome; a fresh lease can retry under a new key.
      // The stable message key and majority-write fence still permit just one acceptance.
      const attemptKey = `${providerKey}.${leaseToken}`;
      const claimedAt = new Date(message.leaseUntil.getTime() - leaseMs);
      await this.provider.register({
        messageId: message._id,
        campaignId: message.campaignId,
        contactId: message.contactId,
        organisationId: message.organisationId,
        idempotencyKey: attemptKey,
        messageKey: providerKey,
        claimedAt,
        backoffMs: message.nextAttemptAt.getTime() - claimedAt.getTime(),
        to,
        body,
      });
      const response = await this.providerResponse(
        attemptKey,
        leaseToken,
        to,
        body,
      );
      if (response.ok) {
        // The trusted provider sends 200 only after committing this message and its receipt.
        await response.body?.cancel();
        return;
      }
      const code = failureCode(await response.json());
      const retryMs = retryAfterMs(
        response.headers.get('retry-after'),
        Date.now(),
      );
      await this.delivery.release(
        message,
        code,
        retryMs,
        transientDeferrals.has(code),
        skippable.has(code),
      );
    } catch {
      // A slow acceptance is already durable. If Mongo is unavailable too, let
      // the lease expire instead of guessing; the next worker sees the durable state.
      if (!(await this.delivery.wasAccepted(message._id, providerKey))) {
        await this.delivery.release(
          message,
          'PROVIDER_TIMEOUT_OR_UNAVAILABLE',
          0,
        );
      }
    }
  }

  async onModuleDestroy() {
    this.stopping = true;
    await Promise.all(this.loops);
  }
}

@Module({
  imports: [CampaignPersistenceModule, MockProviderModule],
  providers: [DeliveryWorker],
})
export class DeliveryWorkerModule {}

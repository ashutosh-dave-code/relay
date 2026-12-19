import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';

type Stage =
  | 'claim'
  | 'admissionWait'
  | 'acceptTransaction'
  | 'rejectTransaction'
  | 'providerResponse';
type Outcome = 'ok' | 'miss' | 'busy' | 'error' | 'httpError' | 'timeout';
type Sample = { count: number; totalMs: number; maxMs: number };

/** Aggregate locally at fixed cardinality; never log tenant IDs, keys, or payloads. */
@Injectable()
export class DeliveryTelemetry implements OnModuleDestroy {
  private readonly logger = new Logger(DeliveryTelemetry.name);
  private readonly samples = new Map<string, Sample>();
  private readonly timer = setInterval(() => this.flush(), 30_000).unref();

  record(stage: Stage, outcome: Outcome, startedAt: number) {
    const elapsed = performance.now() - startedAt;
    const key = `${stage}.${outcome}`;
    const sample = this.samples.get(key) ?? { count: 0, totalMs: 0, maxMs: 0 };
    sample.count++;
    sample.totalMs += elapsed;
    sample.maxMs = Math.max(sample.maxMs, elapsed);
    this.samples.set(key, sample);
  }

  async transaction<T>(
    stage: 'acceptTransaction' | 'rejectTransaction',
    action: () => Promise<T>,
  ): Promise<T> {
    const start = performance.now();
    try {
      const result = await action();
      this.record(stage, 'ok', start);
      return result;
    } catch (error) {
      this.record(stage, 'error', start);
      throw error;
    }
  }

  private flush() {
    if (!this.samples.size) return;
    this.logger.log(JSON.stringify(Object.fromEntries(this.samples)));
    this.samples.clear();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
    this.flush();
  }
}

import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InfrastructureConnections } from '../infrastructure/connections.js';
import { planRates } from '../identity/identity.js';
import type { Plan } from '../identity/identity.js';
import { DeliveryGateError } from './delivery.store.js';
import { DeliveryTelemetry } from './delivery-telemetry.js';

const turn = `
  local last = redis.call('GET', KEYS[1]) or ''
  local first = nil
  local next = nil
  for i, id in ipairs(ARGV) do
    if redis.call('EXISTS', KEYS[i + 1]) == 0 then
      if not first then first = i end
      if id > last and not next then next = i end
    end
  end
  local chosen = next or first
  if not chosen then return false end
  local id = ARGV[chosen]
  redis.call('SET', KEYS[1], id, 'EX', 60)
  -- Stagger claims across replicas so 24 free slots don't stampede the same admission lock.
  -- This is a short dispatch hint, not a permit; the provider still checks both hard limits.
  redis.call('SET', KEYS[chosen + 1], '1', 'PX', 24)
  -- Share the retry quantum across worker replicas without adding a tenant turn.
  local retryKey = KEYS[#ARGV + chosen + 1]
  local phase = ((tonumber(redis.call('GET', retryKey)) or 0) + 1) % 4
  redis.call('SET', retryKey, phase, 'EX', 60)
  return {id, phase}
`;

const planWindow = `
  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000000 + tonumber(time[2])
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', string.format('%.0f', now - 1000000))
  local count = redis.call('ZCARD', KEYS[1])
  local limit = tonumber(ARGV[1])
  local function cool()
    local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
    local delay = math.max(1, math.ceil((tonumber(oldest[2]) + 1000000 - now) / 1000))
    if redis.call('PTTL', KEYS[2]) < delay then
      redis.call('SET', KEYS[2], '1', 'PX', delay)
    end
  end
  if count >= limit then
    cool()
    return 0
  end
  redis.call('ZADD', KEYS[1], string.format('%.0f', now), ARGV[2])
  redis.call('PEXPIRE', KEYS[1], 2000)
  if count + 1 == limit then cool() end
  return math.floor(now / 1000)
`;

const releaseAdmission = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
  return 0
`;

@Injectable()
export class DispatchCoordinator {
  private readonly localAdmissions = new Map<string, Promise<void>>();

  constructor(
    private readonly connections: InfrastructureConnections,
    private readonly telemetry: DeliveryTelemetry,
  ) {}

  private cooldown(id: string) {
    return `relay:delivery:cooldown:${id}`;
  }

  /** Reduce duplicate maintenance work; Mongo cursors remain authoritative if the hint expires. */
  async maintain(action: () => Promise<number>): Promise<number> {
    const key = 'relay:delivery:maintenance';
    const redis = this.connections.redis;
    const token = randomUUID();
    if ((await redis.set(key, token, 'PX', 2000, 'NX')) !== 'OK') return 100;
    try {
      return await action();
    } finally {
      await redis.eval(releaseAdmission, 1, key, token).catch(() => undefined);
    }
  }

  /** Smooth competing writes to one tenant before Mongo fencing; expiry never grants authority to accept. */
  async serializeAdmission<T>(
    org: string,
    action: () => Promise<T>,
  ): Promise<T> {
    const redis = this.connections.redis;
    const lock = `relay:delivery:admission:${org}`;
    const token = randomUUID();
    const started = performance.now();
    const deadline = started + 950;
    let releaseLocal: (() => void) | undefined;
    let acquired = false;
    try {
      // Same-process waiters sleep until the holder finishes instead of racing Redis every 12ms.
      // The same deadline covers both layers; a stalled holder cannot strand waiting requests.
      let predecessor = this.localAdmissions.get(org);
      while (predecessor && performance.now() < deadline) {
        const holder = predecessor;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(
            resolve,
            Math.max(1, deadline - performance.now()),
          );
          void holder.then(() => {
            clearTimeout(timer);
            resolve();
          });
        });
        predecessor = this.localAdmissions.get(org);
      }
      if (performance.now() < deadline) {
        this.localAdmissions.set(
          org,
          new Promise<void>((resolve) => {
            releaseLocal = resolve;
          }),
        );
        try {
          while (performance.now() < deadline) {
            acquired =
              (await redis.set(lock, token, 'PX', 4000, 'NX')) === 'OK';
            if (acquired) break;
            await wait(5 + Math.random() * 7);
          }
        } catch {
          this.telemetry.record('admissionWait', 'error', started);
          throw new ServiceUnavailableException();
        }
      }
      const inTime = acquired && performance.now() < deadline;
      this.telemetry.record('admissionWait', inTime ? 'ok' : 'busy', started);
      if (!inTime)
        throw new DeliveryGateError(
          'DELIVERY_BUSY',
          'Organisation admission is busy',
        );
      return await action();
    } finally {
      // Never turn a committed acceptance into an HTTP failure just because releasing the hint failed.
      if (acquired)
        await redis
          .eval(releaseAdmission, 1, lock, token)
          .catch(() => undefined);
      if (releaseLocal) {
        this.localAdmissions.delete(org);
        releaseLocal();
      }
    }
  }

  /** Rotate over the current Mongo lanes, keeping only one shared Redis cursor, not a job backlog. */
  async next(
    ids: string[],
  ): Promise<{ id: string; preferRetry: boolean } | null> {
    if (!ids.length) return null;
    const sorted = [...ids].sort();
    const value: unknown = await this.connections.redis.eval(
      turn,
      sorted.length * 2 + 1,
      'relay:delivery:turn',
      ...sorted.map((id) => this.cooldown(id)),
      ...sorted.map((id) => `relay:delivery:retry-turn:${id}`),
      ...sorted,
    );
    if (!Array.isArray(value)) return null;
    const [id, phase]: unknown[] = value;
    if (typeof id !== 'string' || typeof phase !== 'number') return null;
    return { id, preferRetry: phase === 0 };
  }

  /** Permits use the Redis clock; the provider records the permit time alongside acceptance. */
  async permit(org: string, plan: Plan): Promise<Date | null> {
    let value: unknown;
    try {
      value = await this.connections.redis.eval(
        planWindow,
        2,
        `relay:delivery:plan:${org}`,
        this.cooldown(org),
        planRates[plan],
        randomUUID(),
      );
    } catch {
      throw new ServiceUnavailableException();
    }
    if (typeof value !== 'number') throw new ServiceUnavailableException();
    return value === 0 ? null : new Date(value);
  }
}

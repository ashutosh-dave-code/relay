import { randomUUID } from 'node:crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InfrastructureConnections } from '../infrastructure/connections.js';

const rollingWindow = `
  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000000 + tonumber(time[2])
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', string.format('%.0f', now - 1000000))
  if redis.call('ZCARD', KEYS[1]) >= 50 then return 0 end
  redis.call('ZADD', KEYS[1], string.format('%.0f', now), ARGV[1])
  redis.call('PEXPIRE', KEYS[1], 2000)
  return 1
`;

@Injectable()
export class ProviderIngress {
  constructor(private readonly infrastructure: InfrastructureConnections) {}

  /** Use one shared clock and one atomic window across callers and API processes. */
  async admit(): Promise<boolean> {
    let result: unknown;
    try {
      result = await this.infrastructure.redis.eval(
        rollingWindow,
        1,
        'relay:mock-provider:ingress',
        randomUUID(),
      );
    } catch {
      throw new ServiceUnavailableException();
    }
    if (result !== 0 && result !== 1) throw new ServiceUnavailableException();
    return result === 1;
  }
}

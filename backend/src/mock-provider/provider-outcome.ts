import { randomInt } from 'node:crypto';
import { Injectable } from '@nestjs/common';

export type ProviderOutcome = 'accepted' | 'throttled' | 'failed' | 'delayed';

/** Map equally likely integers 0–99 to the assignment's four result buckets. */
export function outcomeForRoll(roll: number): ProviderOutcome {
  if (roll < 70) return 'accepted';
  if (roll < 80) return 'throttled';
  if (roll < 90) return 'failed';
  return 'delayed';
}

@Injectable()
export class ProviderOutcomeSource {
  pick(_key?: string, _body?: string): ProviderOutcome {
    return outcomeForRoll(randomInt(100));
  }
}

import { retryAfterMs, retryDelayMs } from './delivery-policy.js';

describe('campaign retry policy', () => {
  it('supports Retry-After seconds and dates, and ignores invalid values', () => {
    const now = Date.parse('2026-12-19T07:00:00Z');
    expect(retryAfterMs('2', now)).toBe(2000);
    expect(retryAfterMs('Sat, 19 Dec 2026 07:00:04 GMT', now)).toBe(4000);
    expect(retryAfterMs('invalid', now)).toBe(0);
    expect(retryAfterMs('Sat, 19 Dec 2026 06:59:59 GMT', now)).toBe(0);
  });

  it('bounds exponential jitter and respects the provider floor', () => {
    for (const [index, ceiling] of [
      300, 600, 1200, 2400, 4800, 8000,
    ].entries()) {
      const sampled = retryDelayMs(index + 1);
      expect(sampled).toBeGreaterThanOrEqual(ceiling / 2);
      expect(sampled).toBeLessThanOrEqual(ceiling);
    }
    expect(retryDelayMs(1, 2000)).toBe(2000);
  });
});

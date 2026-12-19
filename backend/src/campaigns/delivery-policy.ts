import { randomInt } from 'node:crypto';

export const maxAttempts = 5;
export const leaseMs = 8_000;
export const requestTimeoutMs = 2_000;

export function retryAfterMs(header: string | null, now: number): number {
  if (!header?.trim()) return 0;
  const value = header.trim();
  if (/^\d+$/.test(value)) {
    const ms = Number(value) * 1000;
    return Number.isSafeInteger(ms) ? ms : 0;
  }
  if (!/^[A-Za-z]{3},/.test(value)) return 0;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

export function retryDelayMs(attempt: number, minimum = 0): number {
  const ceiling = Math.min(8_000, 300 * 2 ** (attempt - 1));
  const earliest = Math.ceil(ceiling / 2);
  return Math.max(randomInt(earliest, ceiling + 1), minimum);
}

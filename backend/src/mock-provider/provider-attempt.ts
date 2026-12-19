import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';

export const providerKeyPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const replayWindowMs = 24 * 60 * 60 * 1000;

export interface ProviderMessage {
  to: string;
  body: string;
}

export interface TrustedProviderAttempt extends ProviderMessage {
  idempotencyKey: string;
  organisationId: Types.ObjectId;
  campaignId: Types.ObjectId;
  contactId: Types.ObjectId;
  messageId?: Types.ObjectId;
  messageKey?: string;
  claimedAt?: Date;
  backoffMs?: number;
}

/** Bind exact payload bytes to the internal attempt without storing the address or body. */
export function providerPayloadDigest({ to, body }: ProviderMessage): string {
  return createHash('sha256')
    .update(JSON.stringify([to, body]))
    .digest('hex');
}

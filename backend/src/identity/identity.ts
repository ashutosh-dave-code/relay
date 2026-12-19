import type { Types } from 'mongoose';

export const roles = ['org_admin', 'org_member', 'platform_operator'] as const;
export type Role = (typeof roles)[number];

export const planRates = { starter: 10, growth: 30 } as const;
export type Plan = keyof typeof planRates;

export const scopes = [
  'contacts:read',
  'contacts:write',
  'templates:read',
  'templates:write',
  'campaigns:read',
  'campaigns:write',
  'campaigns:send',
] as const;
export type Scope = (typeof scopes)[number];

export type Principal = {
  organisationId: Types.ObjectId;
} & (
  | { kind: 'user'; userId: Types.ObjectId; role: Role }
  | { kind: 'api_key'; keyId: Types.ObjectId; scopes: Scope[] }
);

/** Bind queries to an authenticated tenant, never to an organisation supplied in the request. */
export function tenantScope(principal: Principal) {
  return { organisationId: principal.organisationId };
}

export const authCookie = 'relay_access';
export const accessTokenSeconds = 900;

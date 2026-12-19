# Authentication, authorization and tenant isolation

This is the implemented security model for [the API](./Api.md). The server enforces access independently of UI visibility.

## Identity and permissions

- Login takes organisation slug, email, and password. The service looks up the active user in that organisation and verifies the bcrypt hash. Wrong credentials return a generic 401. Redis applies login budgets by account and client IP. Public registration can only create a new Starter organisation and its first admin; published demo credentials require explicit demo mode.
- Issue a short-lived JWT with verified algorithm, issuer, audience, expiry, and user subject. Resolve the current active user, role and org on each request rather than trusting stale membership claims. For the browser use a same-origin, HttpOnly, SameSite cookie, Secure under HTTPS; CLI clients can use a JWT bearer token. Enforce trusted Origin checks on cookie-authenticated unsafe requests, with no mutation via GET.
- Create API keys with a public lookup ID and high-entropy generated secret. Persist a keyed one-way digest (using a server-only pepper), use constant-time verification and return the secret exactly once with `Cache-Control: no-store`. Read revocation state from Mongo primary on every authentication, with no stale allow cache. A revoked key's next request gets 401; a request already authorised before revocation may finish. Never forward API keys in URLs or permit them to manage keys or act as platform operators.
- Reject ambiguous multiple authentication sources. Protect provider endpoints with an internal service identity distinct from tenant credentials; use an operator-authorised path for stats or explicit internal credentials in the load harness.

| Action | Admin JWT | Member JWT | Operator JWT | Tenant key |
| --- | --- | --- | --- | --- |
| Contacts/imports/opt-out | Yes | Yes | No | `contacts:read` or `contacts:write` as appropriate |
| Templates/preview | Yes | Yes | No | `templates:read` or `templates:write` |
| Draft campaign create/edit | Yes | Yes | No | `campaigns:write` |
| Campaign read/progress | Yes | Yes | No | `campaigns:read` |
| Launch/pause/resume/cancel | Yes | No | No | `campaigns:send` |
| Create/list/revoke API keys | Yes | No | No | No |
| Platform metrics and org send gate | No | No | Yes | No |

## Central tenant boundary and API security

1. The auth guard builds a typed principal. Tenant resource guards use the principal's organisation for ID lookups, and stores include that organisation in queries and writes. Request parameters cannot override it. Operators use separate aggregate/control routes, not unrestricted tenant repositories.
2. On authenticated resource paths, verify ownership in the scoped lookup before checking action permissions: absent/foreign → 404, same tenant without role/scope → 403. On collection operations enforce scope before side effects. Apply the same rule to CSV reports, SSE handshakes and reconnects, and to references in create/edit payloads.
3. Parse IDs, timestamps, page sizes, scopes, upload size, allowed fields and primitive filter values; never accept raw Mongo filters/operators or unvalidated update objects. Use plain-text template rendering, no evaluation or HTML injection. Use safe JSON/DOM rendering for reports; if providing a CSV export later, neutralise spreadsheet formulas.
4. Document runtime limits and trusted proxy settings; use TLS in deployed environments, a same-origin browser proxy (or explicit CORS allowlist), security headers, request size limits and central safe errors. SSE uses cookie or bearer headers, never tokens in query strings; bound connection lifetime, recheck active access while open, and close on revocation/auth expiry.
5. Store secrets in environment configuration, Mongo/Redis on private networks, and use synthetic seed credentials outside production. Logs/metrics must redact tokens, addresses, CSV content and message bodies. Record request identifiers, roles, non-sensitive tenant/campaign IDs and status transitions; restrict operational stats to authorised actors.

Final dispatch checks tenant/campaign/consent again in the provider admission transaction; permission to enqueue is not permission to send at an arbitrary later time. See [delivery engine](./Delivery_engin.md).

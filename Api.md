# API contract

## Implemented infrastructure endpoints

The local Compose API base URL is `http://localhost:3001` by default; use your configured `API_PORT` if different. Business routes use `/api/v1`; the bootstrap, probes and mock provider are unversioned. The [Postman collection](./Relay.postman_collection.json) covers the same method/path pairs, with separate examples for credential and response variants.

| Method and full URL | Request headers | Path/query parameters and body | Success | Expected error |
| --- | --- | --- | --- | --- |
| GET `http://localhost:3001/` | None | No parameters or request body | 200 `Hello World!` (bootstrap response, not dependency readiness) | Use `/ready` to check dependencies |
| GET `http://localhost:3001/health` | No required headers or authentication; optional `Accept: application/json` | None; send an empty request | 200 `{"status":"ok"}` — process can serve HTTP | No endpoint-specific error; dependency outages do not affect liveness |
| GET `http://localhost:3001/ready` | No required headers or authentication; optional `Accept: application/json` | None; send an empty request | 200 `{"status":"ready"}` — MongoDB has a writable primary and Redis responds | 503 `{"error":{"code":"SERVICE_UNAVAILABLE","message":"Service temporarily unavailable"}}` |

The health and readiness responses use `Content-Type: application/json; charset=utf-8` and are not wrapped in `data`; the bootstrap route returns a string. If the API process is not serving HTTP, the client receives a connection error instead of a JSON response.

```sh
curl -H "Accept: application/json" http://localhost:3001/health
curl -i -H "Accept: application/json" http://localhost:3001/ready
```

## Implemented identity API

Set distinct random values of at least 32 UTF-8 bytes for `JWT_SECRET` and `API_KEY_PEPPER` before enabling identity. Keep the same values across API replicas. Copy the environment template to an ignored local `.env` or inject the variables. Cookies are Secure by default; the loopback `.env.example` explicitly disables `Secure` for local HTTP development only. For deployment, use HTTPS, set `AUTH_COOKIE_SECURE=true` and put the exact public frontend origin in `CORS_ORIGINS`. The Next.js build uses `API_INTERNAL_URL` for the same-origin API rewrite (Compose supplies `http://api:3000`); it is not a browser-facing URL. Without the corresponding configured secret, JWT or key operations that use it return 503. Do not put real credentials into the Postman collection.

To seed a local database, start the API, set `RELAY_SEED_PASSWORD` in your shell to a local test password of 12–72 UTF-8 bytes, then run `docker compose exec -e RELAY_SEED_PASSWORD api npm run seed`. This creates both named demo organisations and all five accounts without changing existing accounts on repeat runs:

| Org slug | Notification plan | Admin | Member | Operator |
| --- | --- | --- | --- | --- |
| `starter-demo` | Starter — 10 messages/s | `admin@starter.example.test` | `member@starter.example.test` | `operator@relay.example.test` |
| `growth-demo` | Growth — 30 messages/s | `admin@growth.example.test` | `member@growth.example.test` | — |

Plan rates are exposed in the profile and enforced by shared Redis windows for managed sends. Roles on the wire are `org_admin`, `org_member`, and `platform_operator`. JWTs expire after 900 s. Choose one credential source per request: `Authorization: Bearer <jwt>` or cookie `relay_access=<jwt>` for the routes listed below. Scope-protected directory and campaign APIs may also accept `X-API-Key: <secret>`; an API key cannot use the user-only or admin-only endpoints below. Cookie mutations require an exact allowlisted `Origin` (local default `http://localhost:3000`). Optional for JSON responses: `Accept: application/json`. No request body or `Content-Type` is required for GET/DELETE or logout.

| Method and full URL | Headers and role | Parameters / JSON request | Success | Expected errors |
| --- | --- | --- | --- | --- |
| POST `http://localhost:3001/api/v1/auth/login` | `Content-Type: application/json`; no auth; trusted `Origin` required in default cookie mode | No URL parameters. `{"organisationSlug":"starter-demo","email":"admin@starter.example.test","password":"<seed-password>","mode":"bearer"}`. Omit mode or use `"cookie"` for browser cookie login. | 200 profile (examples below); `Cache-Control: no-store`; cookie mode sets HttpOnly, SameSite=Lax JWT cookie with path `/api/v1` and no token in body. | 400 invalid DTO/password length; 401 bad credentials; 403 untrusted cookie-mode Origin; 429 login throttle (`Retry-After: 60`); 503 dependency/secret unavailable |
| POST `http://localhost:3001/api/v1/auth/logout` | Trusted `Origin`; accepts expired/absent cookie so the browser can clear it | No parameters or body | 204; clears JWT cookie and returns no body; bearer JWTs are unaffected | 403 untrusted/missing Origin |
| GET `http://localhost:3001/api/v1/auth/me` | JWT bearer or cookie; any of the three user roles | No parameters or body | 200 profile; `Cache-Control: no-store` | 401 invalid or ambiguous credentials; 403 valid API key; 503 missing authentication config |
| POST `http://localhost:3001/api/v1/api-keys` | Admin JWT bearer or cookie + trusted Origin; `Content-Type: application/json` | No URL parameters. `{"label":"Campaign sender","scopes":["campaigns:send"]}`; 1–80 character nonblank label, unique nonempty scope list | 201 metadata plus one-time `secret`; `Cache-Control: no-store` | 400 invalid DTO; 401 invalid/ambiguous credentials; 403 role/credential type/Origin denied; 503 missing authentication config |
| GET `http://localhost:3001/api/v1/api-keys` | Admin JWT bearer or cookie | Optional `?limit=25&cursor=<nextCursor>`; no body; limit 1–100. Cursor must come from a same-tenant list. | 200 tenant key metadata only, including revoked entries and next cursor; `Cache-Control: no-store` | 400 invalid query; 401 invalid/ambiguous credentials; 403 non-admin; 404 missing or foreign cursor; 503 missing authentication config |
| DELETE `http://localhost:3001/api/v1/api-keys/:id` | Admin JWT bearer or cookie + trusted Origin | `:id` is a 24-character hexadecimal key ID from create/list. Example: `http://localhost:3001/api/v1/api-keys/507f1f77bcf86cd799439011`. No query/body. | 204; no body; repeating a same-tenant revoke is safe. Subsequently presenting the revoked key returns 401. | 400 malformed ID; 401 invalid/ambiguous credentials; 403 same-tenant non-admin or untrusted cookie Origin; 404 absent or foreign key; 503 missing authentication config |

Allowed key scopes: `contacts:read`, `contacts:write`, `templates:read`, `templates:write`, `campaigns:read`, `campaigns:write`, and `campaigns:send`. Scopes and roles are enforced by shared guards, independently of tenant-scoped resource lookup.

Success examples:

```json
{"data":{"userId":"507f1f77bcf86cd799439012","role":"org_admin","organisation":{"id":"507f1f77bcf86cd799439013","slug":"starter-demo","name":"Starter Demo","plan":"starter","messagesPerSecond":10},"token":"<jwt>","expiresIn":900}}
```

Cookie login and `GET /auth/me` return the same profile without `token` or `expiresIn`.

### Public registration and local demo discovery

| Method and full URL | Headers and request | Success | Errors |
| --- | --- | --- | --- |
| POST `http://localhost:3001/api/v1/auth/register` | `Content-Type: application/json`; `Origin: http://localhost:3000` (or the exact allowlisted frontend origin); optional `Accept: application/json`; no credentials, path or query parameters required. Body: `{"organisationSlug":"acme-alerts","organisationName":"Acme Alerts","email":"owner@example.test","password":"<12-to-72-byte-password>"}` | 201 Starter `org_admin` profile in `data`, `Set-Cookie: relay_access=<jwt>; Path=/api/v1; HttpOnly; SameSite=Lax` (also Secure on HTTPS configuration), `Cache-Control: no-store`. No bearer token in the response. | 400 invalid fields/password; 403 missing/untrusted Origin; 409 reserved or existing slug/email; 429 registration budget reached (`Retry-After: 60`); 503 configuration/Redis unavailable; 500 unexpected persistence error. |
| GET `http://localhost:3001/api/v1/auth/demo` | Optional `Accept: application/json`. No credentials, parameters or body. | 200 `{"data":[]}` unless `DEMO_MODE=true`. In explicit demo mode, `data` lists the three published cards with `role`, `organisationSlug`, `email` and `password`. `Cache-Control: no-store`. | No endpoint-specific client errors. |

Registration inserts a **new** organisation and admin in a single MongoDB transaction. It never joins an existing tenant, accepts a role/plan, or creates an operator. Organisation slug and email are normalized; already-used email addresses and seed-only slugs are rejected. The registration budget is separate from login: 5 requests/minute per IP and 3/minute per normalized email through Redis.

```json
{"data":{"userId":"507f1f77bcf86cd799439012","role":"org_admin","organisation":{"id":"507f1f77bcf86cd799439013","slug":"acme-alerts","name":"Acme Alerts","plan":"starter","messagesPerSecond":10}}}
```

Error examples: 400 `{"error":{"code":"VALIDATION_ERROR","message":"Password must contain 12–72 UTF-8 bytes"}}`; 403 `{"error":{"code":"FORBIDDEN","message":"Forbidden"}}`; 409 `{"error":{"code":"REGISTRATION_CONFLICT","message":"Organisation slug or email is unavailable"}}`; 429 `{"error":{"code":"RATE_LIMITED","message":"Rate limited"}}`; 503 `{"error":{"code":"SERVICE_UNAVAILABLE","message":"Service temporarily unavailable"}}`. Other DTO rejections use the generic 400 validation envelope below.

A demo entry is shaped like `{"role":"org_admin","organisationSlug":"relay-demo","email":"admin@relay.demo","password":"RelayAdmin@123"}`. The full demo access list is in [README](./README.md). The demo tenant's JWTs and API keys are rejected when demo mode is disabled, even if the demo records remain in MongoDB. Never enable this mode on a network-accessible deployment with real data.

```json
{"data":{"id":"507f1f77bcf86cd799439011","label":"Campaign sender","scopes":["campaigns:send"],"createdAt":"2026-12-19T00:00:00.000Z","revokedAt":null,"secret":"<returned-once>"}}
```

```json
{"data":[{"id":"507f1f77bcf86cd799439011","label":"Campaign sender","scopes":["campaigns:send"],"createdAt":"2026-12-19T00:00:00.000Z","revokedAt":null}],"page":{"nextCursor":null}}
```

| Status | Error response |
| --- | --- |
| 400 | `{"error":{"code":"VALIDATION_ERROR","message":"Request validation failed"}}` (DTO/ID validation); malformed JSON uses `{"error":{"code":"BAD_REQUEST","message":"Bad request"}}` |
| 401 | `{"error":{"code":"UNAUTHORIZED","message":"Unauthorized"}}` |
| 403 | `{"error":{"code":"FORBIDDEN","message":"Forbidden"}}` |
| 404 | `{"error":{"code":"NOT_FOUND","message":"Not found"}}` |
| 429 | `{"error":{"code":"RATE_LIMITED","message":"Rate limited"}}` |
| 500 | `{"error":{"code":"INTERNAL_ERROR","message":"Internal server error"}}` for unexpected server errors |
| 503 | `{"error":{"code":"SERVICE_UNAVAILABLE","message":"Service temporarily unavailable"}}` |

## Implemented contacts, CSV imports and templates

All URLs below use the local default API base `http://localhost:3001`. Org Admins and Members can use these routes. Send exactly one credential: `Authorization: Bearer <jwt>`, `Cookie: relay_access=<jwt>`, or `X-API-Key: <key>` with the scope shown. Cookie-authenticated writes require a trusted `Origin` header. Optional `Accept: application/json`; JSON requests require `Content-Type: application/json`. Request fields not listed are rejected. List pages have `{"data":[...],"page":{"nextCursor":null}}` by default; use the returned cursor if it is non-null.

### Contacts

Contact IDs are 24-character hexadecimal values; replace `:id` with an ID from create/list (e.g. `507f1f77bcf86cd799439011`).

| Method and full URL | Key scope | Request | Success | Expected errors |
| --- | --- | --- | --- | --- |
| GET `http://localhost:3001/api/v1/contacts` | `contacts:read` | Optional query `?tag=class&limit=25&cursor=<nextCursor>`; limit 1–100; no path parameters or body | 200 contact list/page | 400 invalid query, 401/403, 404 foreign or absent cursor |
| POST `http://localhost:3001/api/v1/contacts` | `contacts:write` | No URL parameters. `{"name":"Ada","email":"Ada@example.test","phone":"+12025550123","tags":["Class"],"attributes":{"firstName":"Ada"}}` | 201 contact data | 400 invalid contact/DTO, 401/403, 409 duplicate address |
| GET `http://localhost:3001/api/v1/contacts/:id` | `contacts:read` | ID only; no query or body | 200 contact data | 400 invalid ID, 401/403, 404 foreign/absent |
| PATCH `http://localhost:3001/api/v1/contacts/:id` | `contacts:write` | ID only; supply at least one create field, e.g. `{"phone":null,"tags":["class"]}`; `null` clears an address only if the other remains | 200 updated contact data | 400 invalid ID/contact, 401/403, 404, 409 duplicate or concurrent change |
| POST `http://localhost:3001/api/v1/contacts/:id/opt-out` | `contacts:write` | ID only; no query or body | 200 contact data with `optedOutAt`; repeats preserve timestamp | 400 invalid ID, 401/403, 404 |
| DELETE `http://localhost:3001/api/v1/contacts/:id` | `contacts:write` | ID only; no query or body | 204, no body | 400 invalid ID, 401/403, 404 |

Name: 1–120 characters; at least one valid email or international phone required. Email is trimmed/lowercased and phone stored in E.164. Tags are trimmed, lowercased and deduplicated (up to 30, 64 characters each). Attributes are optional flat string/number/boolean variables. Deletion hides the contact and reserves its addresses for that organisation, so reimporting cannot undo consent. Ordinary edits and imports never opt a contact back in.

Example 201/200 contact response: `{"data":{"id":"507f1f77bcf86cd799439011","name":"Ada","email":"ada@example.test","phone":"+12025550123","tags":["class"],"attributes":{"firstName":"Ada"},"optedOutAt":null}}`. An opted-out contact returns an ISO UTC timestamp instead of `null`; unavailable addresses are `null`.

### CSV contact imports

Import IDs are 24-character hexadecimal values. Use UTF-8 comma-separated CSV (BOM and RFC-style quotes supported), extension `.csv`, max 8 MiB, 20,000 data records, and a max 32,768-character parser record buffer. Header names are case-insensitive: include `name`, at least one of `email` or `phone`, and optionally `tags` separated by semicolons. A worker rejects malformed CSV or a file beyond the row limit in full before applying rows. A well-formed file may still report invalid or duplicate individual rows. Report numbering is by CSV record, including the header at 1 (a newline inside a quoted field does not increment the record number).

| Method and full URL | Key scope | Request | Success | Expected errors |
| --- | --- | --- | --- | --- |
| POST `http://localhost:3001/api/v1/contact-imports` | `contacts:write` | `Content-Type: multipart/form-data` with generated boundary; one file field named `file`; no URL parameters | 202; status data plus `Location: /api/v1/contact-imports/<id>` | 400 missing/empty/not CSV/invalid UTF-8 or wrong multipart fields; 401/403; 413 file exceeds 8 MiB |
| GET `http://localhost:3001/api/v1/contact-imports/:id` | `contacts:read` | ID only; no query or body | 200; status and counts, including file-level failure | 400 invalid ID, 401/403, 404 foreign/absent |
| GET `http://localhost:3001/api/v1/contact-imports/:id/report` | `contacts:read` | ID plus optional `?outcome=invalid&limit=25&cursor=12`; no body. Limit 1–100. Cursor is last record number. Outcome can be `invalid`, `duplicate` or `imported`; default includes invalid and duplicate only | 200 paged row outcomes | 400 invalid ID/query, 401/403, 404 foreign/absent |

```csv
name,email,phone,tags
Ada,ada@example.test,+12025550123,class;morning
"Example, Inc.",example@example.test,,class
```

202/200 queued example: `{"data":{"id":"507f1f77bcf86cd799439014","status":"queued","totalRows":null,"processed":0,"imported":0,"duplicate":0,"invalid":0,"error":null}}`. Poll until `completed` or `failed`; `processed = imported + duplicate + invalid`. If the file exceeds the row limit, the status request returns 200 with `status:"failed"` and `error:{"code":"ROW_LIMIT_EXCEEDED","message":"CSV may contain at most 20000 data rows"}`; no contacts from that file are applied. Malformed files use `INVALID_CSV`, and exhausted background job retries use `IMPORT_FAILED`. Report response example: `{"data":[{"rowNumber":3,"outcome":"invalid","reason":"Email address is invalid"}],"page":{"nextCursor":null}}`.

### Templates

Template `:id` is 24 hexadecimal characters. Templates store plain text with `{{variableName}}` placeholders, never expressions. Names are 1–120 characters, bodies 1–5,000. Keys are case-sensitive; values are scalar strings, numbers or booleans. Preview never evaluates values as code or interpolates them recursively.

| Method and full URL | Key scope | Request | Success | Expected errors |
| --- | --- | --- | --- | --- |
| GET `http://localhost:3001/api/v1/templates` | `templates:read` | Optional query `?limit=25&cursor=<nextCursor>`; limit 1–100; no body | 200 template list/page | 400 invalid query, 401/403, 404 absent or foreign cursor |
| POST `http://localhost:3001/api/v1/templates` | `templates:write` | No URL parameters. `{"name":"Class","body":"Hi {{firstName}}, class at {{time}}"}` | 201 template data, version 1 | 400 invalid DTO/template, 401/403 |
| GET `http://localhost:3001/api/v1/templates/:id` | `templates:read` | ID only; no query or body | 200 template data | 400 invalid ID, 401/403, 404 foreign/absent |
| PATCH `http://localhost:3001/api/v1/templates/:id` | `templates:write` | ID only, e.g. `{"name":"New class"}`; at least one of `name` or `body` | 200 version incremented | 400 invalid ID/DTO/template, 401/403, 404 |
| DELETE `http://localhost:3001/api/v1/templates/:id` | `templates:write` | ID only; no query or body | 204, no body | 400 invalid ID, 401/403, 404 |
| POST `http://localhost:3001/api/v1/templates/preview` | `templates:write` | No URL parameters. `{"body":"Hi {{firstName}}, class at {{time}}","variables":{"firstName":"Ada"}}` | 200 preview with rendering or a structured skip reason | 400 invalid DTO/template, 401/403 |

Template example: `{"data":{"id":"507f1f77bcf86cd799439015","name":"Class","body":"Hi {{firstName}}, class at {{time}}","version":1,"createdAt":"2026-12-19T00:00:00.000Z","updatedAt":"2026-12-19T00:00:00.000Z"}}`.

Preview success: `{"data":{"rendered":"Hi Ada, class at 9am","missingVariables":[],"reason":null}}`. Missing variable example: `{"data":{"rendered":null,"missingVariables":["time"],"reason":{"code":"MISSING_TEMPLATE_VARIABLE","message":"Missing variables: time"}}`. Campaign materialization uses the same reason when skipping a target with missing variables.

Contacts/imports/templates use the common HTTP errors above for 400 DTO errors, 401, 403, 404, and 500. Additional examples:

| Status | Typical response |
| --- | --- |
| 400 | `{"error":{"code":"INVALID_CONTACT","message":"Email or phone is required"}}`, `{"error":{"code":"INVALID_CSV","message":"Upload one nonempty .csv file using the file field"}}`, or `{"error":{"code":"INVALID_TEMPLATE","message":"Use nonempty text and placeholders like {{firstName}}"}}` |
| 409 | `{"error":{"code":"DUPLICATE_ADDRESS","message":"Address already exists in this organisation"}}` or `{"error":{"code":"CONTACT_CHANGED","message":"Contact changed; retry the update"}}` |
| 413 | `{"error":{"code":"PAYLOAD_TOO_LARGE","message":"Payload too large"}}` |

## Implemented mock provider

These are intentionally **unversioned** internal routes; the business APIs remain under `/api/v1`. Set a separate `MOCK_PROVIDER_TOKEN` (random, at least 32 bytes, no whitespace). It is not a user JWT or tenant API key. The delivery worker registers its attempted send through the server-side `MockProviderStore.register` port before calling the provider. Registration is not exposed over HTTP: it pins the organisation, campaign, contact and a hash of the exact `to`/`body` payload. Unverified metadata in headers cannot affect delivery or stats; extra JSON fields are rejected.

| Method and full URL | Required headers | URL parameters / request body | Success |
| --- | --- | --- | --- |
| POST `http://localhost:3001/mock-provider/send` | `Authorization: Bearer <provider-token>`, `Content-Type: application/json`, `Idempotency-Key: <registered-key>`; new campaign-linked attempts require `X-Relay-Dispatch-Token: <lease-token>` | No path or query parameters. JSON: `{"to":"contact@example.test","body":"Class starts at 9am"}`. Both strings must be nonblank; maximum lengths 254 and 20,000. Keys are 1–128 characters: initial letter/digit, then letters/digits or `._:-`. | 200 `{"data":{"accepted":true}}`, either immediate or delayed by 10 seconds on the first acceptance |
| GET `http://localhost:3001/mock-provider/stats` | `Authorization: Bearer <provider-token>` | No parameters, body or `Content-Type` required | 200 `{"data":{"totalDelivered":2,"deliveredPerOrganisation":{"507f1f77bcf86cd799439011":2},"duplicateContactCampaigns":1}}` |

Optional for both: `Accept: application/json`. A newly adjudicated attempt chooses about 70% immediate 200, 10% simulated 429, 10% simulated 500 and 10% delayed 200. Its **first simulated result** is committed before replying and is replayed for 24 hours for the same key and payload, including a simulated 429 (with `Retry-After: 2`) or 500. Replays of delayed 200 return the same status and body immediately, even if the first caller timed out. To retry a simulated failure, the worker uses a separately registered key on a fresh lease for the same logical message. A terminal campaign message cannot be resent even after the replay window; a standalone key may receive a fresh decision after expiry. Receipts count acceptances only and are retained.

The global limit is **50 send requests in a rolling second**, shared across all callers and API instances using the same Redis database. It includes admitted replays; when saturated the ingress 429 takes precedence, so no request can bypass the global cap by replaying a known key. Ingress/plan limits, failed dispatch gates, and validation/authentication responses occur outside adjudication and are not cached as an attempt's first simulated result. Stats reads do not consume send capacity. `duplicateContactCampaigns` counts distinct organisation/campaign/contact combinations with more than one acceptance, including across distinct keys; it is not the number of extra sends.

| Status | Error response | Applies to |
| --- | --- | --- |
| 400 | `{"error":{"code":"INVALID_IDEMPOTENCY_KEY","message":"Supply a valid Idempotency-Key header"}}` or `{"error":{"code":"VALIDATION_ERROR","message":"Request validation failed"}}` | Send with missing/invalid key or invalid DTO; malformed JSON uses `BAD_REQUEST` |
| 401 | `{"error":{"code":"UNAUTHORIZED","message":"Unauthorized"}}` | Missing or invalid internal bearer token |
| 404 | `{"error":{"code":"NOT_FOUND","message":"Not found"}}` | Send with no matching registered key |
| 409 | `{"error":{"code":"IDEMPOTENCY_PAYLOAD_MISMATCH","message":"Key is registered for a different payload"}}` | Send changes the payload bound to the key |
| 429 | `{"error":{"code":"PROVIDER_THROTTLED","message":"Retry after 2 seconds"}}` for simulated failure, or `{"error":{"code":"PROVIDER_RATE_LIMITED","message":"Retry after 2 seconds"}}` at ingress | Send only; both include `Retry-After: 2` |
| 500 | `{"error":{"code":"INTERNAL_ERROR","message":"Internal server error"}}` | Simulated send failure or unexpected server error |
| 503 | `{"error":{"code":"SERVICE_UNAVAILABLE","message":"Service temporarily unavailable"}}` | Internal credential not configured; send also fails closed if Redis is unavailable or a concurrent acceptance is not yet durably visible |

Campaign-linked sends can additionally return `429 PLAN_RATE_LIMITED` with `Retry-After: 1` and `{"error":{"code":"PLAN_RATE_LIMITED","message":"Retry after 1 seconds"}}`. A fresh attempt's dispatch token must match the lease bound to that HTTP key. Provider admission can return 409 with `DELIVERY_STALE`, `DELIVERY_PAUSED`, `DELIVERY_BUSY`, `CANCELLED`, `OPTED_OUT`, or `ADDRESS_UNAVAILABLE`; for example, `{"error":{"code":"DELIVERY_STALE","message":"Dispatch lease is not active"}}`. A stored result still replays after a control gate closes if the request is admitted by the global rate limit.

The [Postman collection](./Relay.postman_collection.json) uses placeholders for the internal token and registered key. The [live provider test](./backend/test/mock-provider.live.mjs) registers its own fixtures in a disposable MongoDB/Redis Compose project. It replaces the injected outcome source for its test applications only; requests cannot force an outcome in the normal provider.

## Implemented campaigns and organisation controls

Campaign routes accept exactly one credential: `Authorization: Bearer <jwt>`, `Cookie: relay_access=<jwt>`, or `X-API-Key: <key>`. Cookie writes also require a trusted `Origin`. JSON requests use `Content-Type: application/json`; `Accept: application/json` is optional. Admins and Members can read and edit drafts; only Admins can launch and control campaigns. API keys require the listed scope. Organisation controls accept a Platform Operator JWT only.

| Method and full URL | API key scope | Request | Success |
| --- | --- | --- | --- |
| GET `http://localhost:3001/api/v1/campaigns` | `campaigns:read` | Optional `?limit=25&cursor=<nextCursor>&status=Running`; no body; limit 1–100 | 200 campaign list and `page.nextCursor` |
| POST `http://localhost:3001/api/v1/campaigns` | `campaigns:write` | No URL parameters. `{"name":"Class notice","templateId":"507f1f77bcf86cd799439015","tags":["class"],"variables":{"time":"9am"}}` | 201 Draft campaign |
| GET `http://localhost:3001/api/v1/campaigns/:id` | `campaigns:read` | ID only; no query or body | 200 campaign |
| PATCH `http://localhost:3001/api/v1/campaigns/:id` | `campaigns:write` | ID only; at least one draft field, e.g. `{"name":"Updated class notice"}` | 200 updated Draft |
| DELETE `http://localhost:3001/api/v1/campaigns/:id` | `campaigns:write` | ID only; no query or body | 204; Draft only |
| POST `http://localhost:3001/api/v1/campaigns/:id/launch` | `campaigns:send` | ID only; `{}` for now or e.g. `{"scheduledAt":"2030-01-15T09:00:00Z"}` for a future ISO instant | 202 Running or Scheduled campaign; the same launch is safe to repeat |
| POST `http://localhost:3001/api/v1/campaigns/:id/pause` | `campaigns:send` | ID only; no query or body | 200 Paused campaign |
| POST `http://localhost:3001/api/v1/campaigns/:id/resume` | `campaigns:send` | ID only; no query or body | 200 Running campaign; organisation pause remains in effect |
| POST `http://localhost:3001/api/v1/campaigns/:id/cancel` | `campaigns:send` | ID only; no query or body | 200 Cancelled campaign; unsent rows settle as skipped |
| GET `http://localhost:3001/api/v1/campaigns/:id/progress` | `campaigns:read` | ID only; no query or body | 200 snapshot with message counts and send rate |
| POST `http://localhost:3001/api/v1/operator/organisations/:id/pause` | Operator JWT only | Organisation ID only; no query or body | 200 `{"data":{"organisationId":"507f1f77bcf86cd799439011","sendingPaused":true}}` |
| POST `http://localhost:3001/api/v1/operator/organisations/:id/resume` | Operator JWT only | Organisation ID only; no query or body | 200 same object with `sendingPaused:false`; campaign pauses remain in force |

IDs are 24 hexadecimal characters. A campaign name is 1–120 characters; an audience matches **any** of 1–30 normalized tags. Launch pins a tenant-owned template's body and version. Send-now and scheduled launches materialize targets asynchronously. Variable precedence is built-in contact name/first name, then contact attributes, then campaign variables. Missing variables are recorded as skipped messages with reasons. Sealed campaigns complete after all rows settle; a paused campaign can complete if all rows were already terminal. Cancel freezes further materialization and cannot be undone.

Example campaign:

```json
{"data":{"id":"507f1f77bcf86cd799439016","name":"Class notice","templateId":"507f1f77bcf86cd799439015","templateVersion":1,"tags":["class"],"variables":{"time":"9am"},"status":"Running","scheduledAt":null,"startedAt":"2026-12-19T00:00:00.000Z","finishedAt":null,"initializing":false,"targeted":2,"createdAt":"2026-12-19T00:00:00.000Z","updatedAt":"2026-12-19T00:00:00.000Z"}}
```

Example progress:

```json
{"data":{"campaignId":"507f1f77bcf86cd799439016","status":"Running","organisationSendingPaused":false,"initializing":false,"targeted":2,"queued":0,"retrying":1,"pendingRetries":1,"cumulativeRetries":0,"maxAttemptsUsed":1,"sent":1,"failed":0,"skipped":0,"sendRate":0.1,"averageSendRate":null,"measuredAt":"2026-12-19T00:00:00.000Z"}}
```

For `GET http://localhost:3001/api/v1/campaigns/:id/progress`, send an existing campaign ID and the campaign-read authentication documented above. No query parameters or request body are used.

- `queued` and `retrying` remain persisted state buckets; together with `sent`, `failed` and `skipped` they sum to `targeted`.
- `pendingRetries` counts pending rows with a prior charged attempt, remaining budget and no active lease, including backoff and an expired first-attempt lease still in the queued bucket. It is not an additional state to add to the total.
- `cumulativeRetries` is the sum of charged reservations beyond each message's first attempt. A proved deferral refunds its reservation, so this snapshot is net of refunds and is not a monotonic traffic counter. `maxAttemptsUsed` is the largest current charged attempt count on any message; it is zero for an empty campaign.
- `sendRate` is the trailing 10-second acceptance rate, zero once Completed or Cancelled. `averageSendRate` is the terminal average in messages/sec over start-to-finish wall-clock time (including initialization and pauses), or `null` if duration is unavailable or the campaign has not finished.

Campaign routes use the common 400/401/403/404/500 JSON errors above. Invalid campaign data may produce `{"error":{"code":"INVALID_CAMPAIGN","message":"Tags must be 1–64 characters"}}`. Missing or foreign campaign, cursor, or template IDs return 404. Incompatible transitions and concurrent draft changes at launch return 409 `{"error":{"code":"INVALID_STATE","message":"Campaign action is not allowed in its current state"}}`. Repeating a control that reached its requested state returns the existing state.

## Live campaign events

**GET `http://localhost:3001/api/v1/campaigns/:id/events`**. Replace `:id` with a 24-hex-character campaign ID. No query parameters or request body. Required credential (choose exactly one): `Authorization: Bearer <jwt>` or `Cookie: relay_access=<jwt>` for an Org Admin/Member, or `X-API-Key: <key>` with `campaigns:read`. No query-string credentials. Recommended: `Accept: text/event-stream`. If supplied, `Origin` must match the configured frontend allowlist; CLI requests may omit it. An optional `Last-Event-ID` is ignored: reconnecting replaces local state with the current snapshot, rather than replaying intermediate updates.

```bash
curl -N -H "Accept: text/event-stream" -H "Authorization: Bearer <jwt>" \
  http://localhost:3001/api/v1/campaigns/507f1f77bcf86cd799439016/events
```

**200:** `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: private, no-store, no-transform`. The initial frame and subsequent frames (about every 3 seconds) use the same JSON snapshot as REST progress. A recently shared snapshot can be reused within its refresh interval. Each frame replaces client state; the five delivery buckets always sum to `targeted`. One API process allows up to 64 streams and 16 distinct topics, with at most 8 streams per tenant.

```text
retry: 3000

event: progress
data: {"data":{"campaignId":"507f1f77bcf86cd799439016","status":"Running","organisationSendingPaused":false,"initializing":false,"targeted":2,"queued":0,"retrying":1,"pendingRetries":1,"cumulativeRetries":0,"maxAttemptsUsed":1,"sent":1,"failed":0,"skipped":0,"sendRate":0.1,"averageSendRate":null,"measuredAt":"2026-12-19T00:00:00.000Z"}}

```

Before streaming, errors are ordinary JSON responses:

| Status | Example |
| --- | --- |
| 400 | `{"error":{"code":"VALIDATION_ERROR","message":"Request validation failed"}}` (invalid ID or unexpected query) |
| 401 | `{"error":{"code":"UNAUTHORIZED","message":"Unauthorized"}}` (missing, expired, invalid or mixed credentials) |
| 403 | `{"error":{"code":"FORBIDDEN","message":"Forbidden"}}` (role, scope, or untrusted Origin) |
| 404 | `{"error":{"code":"NOT_FOUND","message":"Not found"}}` (missing or foreign campaign) |
| 429 | `{"error":{"code":"STREAM_LIMIT","message":"Too many monitoring connections; try again later"}}` |
| 500 | `{"error":{"code":"INTERNAL_ERROR","message":"Internal server error"}}` |
| 503 | `{"error":{"code":"SERVICE_UNAVAILABLE","message":"Service temporarily unavailable"}}` (server shutting down before the first frame) |

After streaming starts, HTTP status cannot change. The server rechecks credentials before each frame; on failure it sends a `stream-error` event and closes. Refresh credentials after 401/403 before reconnecting. After a network interruption reconnect normally; close clients when finished, including after a terminal snapshot with no pending work.

```text
event: stream-error
data: {"error":{"code":"UNAUTHORIZED","message":"Unauthorized"}}

```

## Operator organisation dashboard API

**GET `http://localhost:3001/api/v1/operator/organisations?limit=25`**. Requires Platform Operator JWT: `Authorization: Bearer <jwt>` or `Cookie: relay_access=<jwt>`. API keys and other roles are not allowed. Optional `Accept: application/json`. No path parameters or request body. Optional `limit` (integer 1–100, default 25) and `cursor` (previous page's 24-hex `nextCursor`).

```json
{"data":[{"organisationId":"507f1f77bcf86cd799439011","slug":"starter-demo","name":"Starter Demo","plan":"starter","messagesPerSecond":10,"sendingPaused":false,"queueDepth":14,"throughput":5.5,"failureRate":0.02}],"page":{"nextCursor":null},"measuredAt":"2026-12-19T00:00:00.000Z"}
```

**200** returns each organisation's plan limit (Starter 10/s or Growth 30/s). `queueDepth` includes queued and retrying rows, including active leases and deferred retries. `throughput` is sent messages per second over the trailing 10 seconds. `failureRate` is a fraction from 0 to 1: terminal failures divided by sent plus failed over the trailing 60 seconds, excluding skips and still-retrying messages; zero if there are no outcomes. `nextCursor:null` means there is no next page.

Errors: **400** `{"error":{"code":"VALIDATION_ERROR","message":"Request validation failed"}}` for invalid or unexpected query fields; **401** `{"error":{"code":"UNAUTHORIZED","message":"Unauthorized"}}`; **403** `{"error":{"code":"FORBIDDEN","message":"Forbidden"}}`; **500** `{"error":{"code":"INTERNAL_ERROR","message":"Internal server error"}}` if metrics cannot be read.

**POST `http://localhost:3001/api/v1/operator/organisations/:id/pause`** and **POST `http://localhost:3001/api/v1/operator/organisations/:id/resume`** retain their existing contract. Use the same operator JWT headers as above; cookie mutations also require an allowlisted `Origin`. The only parameter is the organisation ID in the path; no query or request body. Success is **200** `{"data":{"organisationId":"507f1f77bcf86cd799439011","sendingPaused":true}}` for pause and the same with `false` for resume. Errors include 400 invalid ID, 401 failed authentication, 403 wrong role/key or forbidden origin, and 404 missing organisation in the same JSON error format above. Controls apply only to the selected organisation and do not resume individually paused campaigns.

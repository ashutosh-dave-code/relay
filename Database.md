# Database schema and indexes

Relay uses MongoDB 8/Mongoose, ObjectIds, UTC instants and validated transport input. Compose initiates a single-node replica set: registration, message/control fencing and provider receipts require Mongo transactions. Production requires replicated persistence, backups and a retention policy. Default Mongo `_id` indexes are implicit.

## Collections and relationships

| Collection | Key fields and relationships |
| --- | --- |
| `organisations` | `_id, slug, name, plan: starter/growth, sendingPaused, admissionVersion`. Parent of tenant records; the provider transaction writes the admission version to serialize with operator pause. Absent pause flags on existing tenants mean sending is enabled. |
| `users` | `_id, organisationId, emailNormalized, registrationEmail?, passwordHash, role, active`. One org per user, including the operator's home org; operator privileges are explicit. The sparse registration field serializes public sign-up without changing legacy tenant email uniqueness. |
| `apiKeys` | `_id, organisationId, publicKeyId, keyDigest, label, scopes[], createdBy, createdAt, revokedAt`. One-way secret digest; never persist raw key. |
| `contacts` | `_id, organisationId, name, attributes, emailNormalized?, phoneE164?, tags[], optedOutAt, deletedAt, admissionVersion`. Require at least one address; both address types are independently deduplicated. Deletion retains a tombstone and reserves the addresses. |
| `imports` | `_id, organisationId, status, csv?, totalRows, processed, imported, duplicate, invalid, revision, error, createdAt, updatedAt`. Store bounded UTF-8 CSV privately in Mongo (8 MiB cap, below the document limit); remove it at terminal status. BullMQ payloads carry IDs only. The durable import record doubles as publication intent. |
| `importRows` | `organisationId, importId, rowNumber, outcome: imported/duplicate/invalid, reason`. Write the outcome and advance the cursor/progress transactionally with contacts; duplicates receive a report entry. |
| `templates` | `_id, organisationId, name, body, version, createdAt, updatedAt`. Campaign pins body/version at launch. |
| `campaigns` | `_id, organisationId, templateId, templateSnapshot, name, tags[], variables, status, scheduledAt, materializationCursor, materializedAt, sealedAt, targeted, startedAt, finishedAt, cleanedAt, admissionVersion, createdAt, updatedAt`. Launch pins the template snapshot and worker batches persist the target cursor and inserted rows together. Sealed audiences are immutable. |
| `messages` | `_id, organisationId, campaignId, contactId, providerKey, to, body, status, nextAttemptAt, attemptsUsed, leaseUntil, leaseToken?, admissionToken?, reasonCode?, reason?, sentAt?, terminalAt?`. One logical delivery per contact/campaign. IDs create a stable provider key; retries replace only the lease/token. Delivery acceptance and the transition to sent commit together, so socket timeouts cannot produce a second send. |
| `providerAttempts` | `_id: idempotencyKey, organisationId, campaignId, contactId, messageId?, messageKey?, claimedAt?, backoffMs?, payloadDigest, result?, replayUntil`. A managed HTTP key is scoped to a lease and bound to the stable logical message key. Registration pins immutable IDs, claim timing and the exact payload digest; no raw address or body is retained here. The first admitted simulation persists `accepted`, `throttled` or `failed`; existing nonexpired windows with no result were historical acceptances. |
| `providerReceipts` | `_id, attemptKey, organisationId, campaignId, contactId, acceptedAt, admittedAt?, delayedResponse`. Append-only acceptance records. Managed receipts include the Redis permit timestamp in `admittedAt`. The majority transaction sets the replay window, writes delivery fences and records the receipt only for a 200 acceptance. |

Logical references must be checked with both ID and authorised tenant. Operator projections do not expose private fields. Do not cascade-delete data needed by active campaigns; if contact deletion is supported, retain a tombstone or enforce an equivalent dispatch exclusion. Do not TTL-delete receipts while any recoverable work or recorded run may need them; future retention needs a reconciled cutoff and rollup policy.

## Query-driven indexes

`org` below abbreviates `organisationId`; key order shown is intentional. Tenant-scoped identity lookups can use Mongo's unique `_id` index and verify tenant in the same query; do not add redundant indexes for every lookup.

| Collection | Index | Use |
| --- | --- | --- |
| Organisations | unique `{ slug: 1 }` | Stable seed/operator identifiers. |
| Users | unique `{ org: 1, emailNormalized: 1 }`; `{ emailNormalized: 1 }`; sparse unique `{ registrationEmail: 1 }` | Tenant login, signup's existing-address lookup, and concurrent public-signup deduplication without changing legacy per-org uniqueness. |
| API keys | unique `{ publicKeyId: 1 }`; `{ org: 1, createdAt: -1, _id: -1 }` | Look up credentials per request; cursor-page admin key list. |
| Contacts | partial unique `{ org: 1, emailNormalized: 1 }` and `{ org: 1, phoneE164: 1 }` for canonical string addresses; `{ org: 1, deletedAt: 1, tags: 1, _id: 1 }`; `{ org: 1, deletedAt: 1, _id: 1 }` | Race-safe dedup for each address; tagged and unfiltered active-contact scans with stable ID cursors. |
| Imports | `{ status: 1, _id: 1 }` | Scan unfinished Mongo imports and reconcile publication/terminal status with BullMQ. |
| Import rows | unique `{ org: 1, importId: 1, rowNumber: 1 }`; `{ org: 1, importId: 1, outcome: 1, rowNumber: 1 }` | Idempotent row application; page invalid/duplicate rows without scanning the CSV again. |
| Templates | `{ org: 1, updatedAt: -1, _id: -1 }` | Tenant editor list. |
| Campaigns | `{ org: 1, _id: -1 }`; `{ status: 1, scheduledAt: 1 }`; `{ status: 1, sealedAt: 1, materializedAt: 1 }`; `{ status: 1, cleanedAt: 1 }` | Tenant cursor list, due starts, ordered fan-out, and cancelled-campaign cleanup. |
| Messages | unique `{ org: 1, campaignId: 1, contactId: 1 }`; `{ org: 1, campaignId: 1, status: 1, nextAttemptAt: 1, _id: 1 }`; `{ status: 1, attemptsUsed: 1, leaseUntil: 1 }` | Idempotent fan-out, lane claims, campaign counts/cleanup and recovery after an exhausted lease. |
| Messages | `ready_retries`: `{ organisationId: 1, campaignId: 1, status: 1, nextAttemptAt: 1, _id: 1 }`, partial filter `{ attemptsUsed: { $gt: 0 } }` | Supports retry-first turns without walking untouched work, including messages still queued after a worker crash. Existing general claim index remains. |
| Messages | `{ organisationId: 1, status: 1, terminalAt: 1 }` | Operator queue counts use the tenant/status prefix; the same index bounds sent/failed outcomes to the trailing minute for the requested organisation page. |
| Provider attempts | Unique default `_id` on the HTTP attempt key | Point lookup and conditional update of one replay window, fencing competing decisions. The logical message lease and unique campaign/contact index fence acceptances across different retry keys. |
| Provider receipts | Unique default `_id` on each receipt | One immutable row per acceptance. Stats intentionally aggregate all accepted receipts by organisation/campaign/contact; there is no secondary stats index before a selective query requires it. |

Check hot queries with `explain("executionStats")` at representative volumes. Document approved indexes and any replacements in the [README](./README.md); do not add indexes speculatively.
### Atomic lease and progress

The sorted Mongo update matches a running sealed lane's tenant/campaign IDs, pending state, due date, expired lease and remaining attempt budget. In one majority write it creates a new lease, increments the charge and computes jittered backoff from the pre-update attempt count. No message field migration is required; the worker creates the partial retry index during index initialization. Retry-After raises the durable due date with `$max`.

Progress adds retry and throughput metrics to the existing tenant-scoped message aggregation, not a separate counter collection. The transaction that fences the lease, campaign, organisation and recipient still commits acceptance together with the replay marker and receipt.

Delivery admission uses [MongoDB 8 cross-collection bulkWrite](https://www.mongodb.com/docs/manual/reference/command/bulkwrite/) to send the replay decision, four conditional fence writes and optional receipt in one request inside the majority transaction. A missed replay compare-and-set or fence rolls back all writes. The fences still conflict with a concurrent pause, cancellation or change in consent; snapshot reads alone would not provide that ordering. The attempt ledger is retained for audit and replay expiry is enforced by the stored deadline; physical archival/TTL for that history is not implemented.

### Monitoring reads

SSE reuses the progress aggregation and its `organisationId, campaignId` prefix, so all five state counts and the total come from the same grouped read. It shares in-flight reads and recent snapshots per authorised tenant/campaign within an API process, with a three-second refresh interval and a 1.5-second Mongo aggregation budget. Authentication and role/scope checks are per connection/frame, not cached with data. No monitoring writes occur on the worker path.

The operator list keyset-pages on organisation `_id` and returns dashboard fields only. The message query matches pending rows and recent sent/failed rows for that page. The 10-second throughput and 60-second failure windows use `terminalAt`. Operator metrics were checked on the deployed API; sustained concurrent SSE/operator read load was not benchmarked.
### Public registration and seed isolation

Public registration commits a new `organisations` document (unique `slug`) and its first `users` document in one majority-committed transaction. The first user has server-chosen `org_admin` and bcrypt hash; the tenant starts on Starter. The existing unique `{ organisationId, emailNormalized }` index still protects ordinary sign-in and seed accounts. The `emailNormalized` lookup index detects existing addresses, and a unique sparse `registrationEmail` index serializes concurrent public registrations without imposing a new unique constraint on historical per-tenant accounts. Legacy seed organisation slugs and `relay-demo` are reserved in registration. The demo rollout stores only bcrypt hashes as for other users.

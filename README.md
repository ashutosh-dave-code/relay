# Relay — Multi-tenant notification campaign engine

Relay lets organisations import contacts, render templates, and run tagged notification campaigns through an intentionally unreliable mock provider. A platform operator can pause an organisation's sending.

**Current status:** the main demo runs the optimized build with three workers. The existing full 20,000/100 benchmark passed with a worker kill/restart and zero duplicate pairs. Starter finished in **26.692 s** while Growth was sending. See the [final audit](./progress.md#final-submission-audit), [checklist](./FINAL_CHECKLIST.md), and [handoff](./SUBMISSION.md).

**Stack:** strict TypeScript, Next.js/React, NestJS on Node.js, MongoDB with Mongoose, Redis for distributed decisions, and BullMQ for background CSV jobs.

## Local setup

Prerequisites: Docker with Compose v2 and Node.js 24 or newer. To run the normal local stack, copy `.env.example` to `.env` and set distinct random values of at least 32 bytes for `JWT_SECRET`, `API_KEY_PEPPER` and `MOCK_PROVIDER_TOKEN`. Only API and frontend have host-facing ports.

From the repository root, run `docker compose -p relay up --build -d --scale worker=3 --wait`. The frontend defaults to `http://localhost:3000` and the API to `http://localhost:3001`. The local template uses `AUTH_COOKIE_SECURE=false` for loopback HTTP; for HTTPS deployment retain Secure cookies and configure the exact frontend origin.

For a **local-only demo**, set `DEMO_MODE=true` in the ignored `.env` before starting Compose. Set a local seed password (12–72 UTF-8 bytes) and seed without overwriting any existing accounts:

```powershell
$env:RELAY_SEED_PASSWORD = node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))"
docker compose -p relay exec -T -e RELAY_SEED_PASSWORD api npm run seed
```

The usual Starter/Growth seed accounts and load runner remain unchanged. The additional cards are enabled only in explicit demo mode and fill organisation slug `relay-demo`:

| Role | Email | Published local demo password |
| --- | --- | --- |
| Admin | `admin@relay.demo` | `RelayAdmin@123` |
| Member | `member@relay.demo` | `RelayMember@123` |
| Platform Operator | `operator@relay.demo` | `RelayOperator@123` |

Outside demo mode, sign up to create a new isolated Starter organisation and its first admin. Do not enable demo mode with real data: the demo Platform Operator can manage organisation sending.

## Mandatory load test

Start Docker Desktop (or the local Docker Engine) and run from the repository root. **Do not start the normal stack as a prerequisite.** The runner builds/starts a uniquely named Compose project with private MongoDB and Redis volumes, random credentials, a free loopback API port, and exactly three healthy workers. It uses normal provider probabilities. It imports **A (Growth): 20,000 contacts** and **B (Starter): 100 contacts**, launches B as soon as A is actually delivering, then waits for both to complete without cancelling A. Save the console output: the runner verifies cleanup of its own containers, volumes and network.

Windows PowerShell (including Docker Desktop installs whose CLI is not on PATH):

```powershell
if (-not (Get-Command docker.exe -ErrorAction SilentlyContinue)) { $env:RELAY_DOCKER_EXE = "$env:ProgramFiles\Docker\Docker\resources\bin\docker.exe" }
npm.cmd run load -- --crash-worker
```

macOS/Linux with Docker on PATH:

```sh
npm run load -- --crash-worker
```

Run `npm run load -- --short --crash-worker` first for a 900/100 smoke, not as a replacement for the full workload. Omit `-- --crash-worker` for a clean full baseline. In crash mode, after B completes and A has sent at least 100 messages but is still running, the runner sends SIGKILL to one worker, starts that same container, and checks the three original replicas. A full run takes **at least 11 minutes** at the theoretical 30 sends/sec, before retries and startup. There is no default completion deadline; optionally set `RELAY_LOAD_TIMEOUT_MINUTES` in the same shell.

The runner prints both snapshots, 10-second send rate, cumulative charged retries, failures, provider acceptances/duplicates, and exact start/completion times. It verifies that B finishes within 45 seconds with independently observed Growth receipts during B's active window. It checks the count invariant, complete settlement, a maximum of five charged attempts, matching provider receipts, zero duplicate pairs, and no early retries against the durable decision ledger. It uses actual Redis admissions, including failed simulated sends, to verify the rolling one-second limits of Growth 30, Starter 10 and provider 50. Terminated failures remain counted as failures. A failed check exits nonzero.

Add `--verify-provider` to run the direct replay and rate-limit regressions after the benchmark in separate Mongo and Redis databases. The **reported original baseline** timed out after 90 minutes with 11,636 Growth deliveries and zero duplicate pairs. The **second historical run** completed both campaigns with zero duplicates, but Starter took 97.751 seconds. See those [historical results](./progress.md#existing-load-results--separate-from-current-images) and the [current run](./progress.md#optimized-delivery-verification) separately.

In the optimized full run, Growth settled 20,000 targets in **24m 58.627s** (19,994 sent, six terminal failures), averaging **13.34 sent/s** versus **3.29 sent/s** in the completed historical full run. Starter sent 100/100, with 163 Growth acceptances during its active window. No nonterminal rows or duplicate pairs remained. Rolling permit peaks were Starter 10, Growth 30, and provider 46 per second. A follow-up corrected an unrelated HTTP-batch assertion and verified the provider's 50/s rolling limit independently; no second full run was needed.

## Runtime sketch

```text
Browser ────── REST ────> API ──────> MongoDB (tenant state, jobs, receipts)
                           ▲             ▲
                           │ HTTP        │ leases / reconciliation
                     mock provider <── workers × 3
                           │             │
                           └─── Redis ───┘ (fair turns, wake hints, shared rates)
```

- **Duplicates:** A campaign/contact pair creates one message with one stable logical key. Each lease gets a distinct HTTP attempt key, which replays its first simulated 200, 429 or 500 result for 24 hours. The provider atomically commits an acceptance and marks the logical message sent; after a timeout, the worker checks that durable state before retrying. Independent receipt statistics expose any repeat acceptance.
- **Fairness:** Workers rotate through eligible tenants and lease one message per slot, staggering claims to avoid flooding admission. Every fourth tenant turn prefers due retries, then falls back to other eligible work. The benchmark checks elapsed time independently of scheduling order.
- **Rates:** Redis admits provider traffic against one global rolling window and tenant-plan rolling windows, using one shared clock. Three workers do not triple the allowance. The provider also checks the durable pause/cancel and consent gates before accepting anything new.

## Failure modes

| Failure | Handling | Verified? |
| --- | --- | --- |
| Duplicate job or expired lease | Unique logical message, fenced leases, same-key replay | Yes |
| Timeout after accepted send | Reconcile durable provider receipt before retrying | Yes |
| Rate limit or transient provider error | Backoff with jitter, Retry-After floor, bounded attempt budget | Yes |
| Worker crash/restart | Durable pending work, expiry/reclaim, lease fencing and replay | Yes |
| Cancel/pause/opt-out races | Transactional final admission gate; already accepted sends cannot be undone | Yes |
| Redis/Mongo temporarily unavailable | Fail closed and recover after readiness; not available for new sends during outage | No |
| Permanent loss of Mongo/provider receipt data | Not handled by this single-node local design; outcome safety depends on durable records | No |
| External provider accepting requests without durable idempotency/receipt lookup | Not covered by the in-project simulator guarantee | No |

## Indexes and rationale

| Area | Index purpose |
| --- | --- |
| Organisations | Unique `slug` for login and atomic registration conflicts. |
| Users | Unique `organisationId, emailNormalized` for tenant-scoped login; `emailNormalized` for signup's existing-address lookup; sparse unique `registrationEmail` serializes competing signups without changing legacy seed uniqueness. |
| API keys | Unique `publicKeyId` for current revocation checks; `organisationId, createdAt, _id` for cursor listings. |
| Contacts | Partial unique `organisationId, emailNormalized` and `organisationId, phoneE164` deduplicate populated addresses. `organisationId, deletedAt, _id` and `organisationId, deletedAt, tags, _id` support visible contact lists and audience materialization. |
| Imports and report rows | `status, _id` discovers unfinished imports for republishing. Unique `organisationId, importId, rowNumber` protects row outcomes, and `organisationId, importId, outcome, rowNumber` supports filtered report pages. |
| Templates | `organisationId, updatedAt, _id` for descending template lists and cursor order. |
| Campaigns | `organisationId, _id` for tenant lists; `status, scheduledAt` for due launches; `status, sealedAt, materializedAt` for unsealed work; `status, cleanedAt` for cancelled campaign cleanup. |
| Messages | Unique `organisationId, campaignId, contactId` prevents repeat materialization. `organisationId, campaignId, status, nextAttemptAt, _id` supports sorted claims, progress and cleanup; its partial `ready_retries` variant excludes unattempted work. `status, attemptsUsed, leaseUntil` finds exhausted expired leases; `organisationId, status, terminalAt` bounds operator outcome scans. |
| Provider attempts/receipts | A unique attempt `_id` binds immutable payload and replay state. Receipts have an independent `_id` so stats expose repeated campaign/contact acceptance rather than hiding it behind a unique pair key. |

See [Database](./Database.md) for precise fields and index shapes.

Campaign monitoring reuses the tenant/campaign claim index prefix and shares snapshots across viewers.

### Use the Relay workspace

Open `http://localhost:3000` and sign in with an account from the configured API. Org members can manage contacts and templates, create drafts, and view live campaign progress. Org admins additionally get send controls and API key management. Platform operators land on Operations, where they can inspect metrics and pause or resume organisations.

Open a campaign from the campaign list or enter its ID on `http://localhost:3000/monitor`. The browser uses the existing HttpOnly cookie and the SSE endpoint, without storing a JWT in browser storage. Use the configured frontend origin from the API's CORS allowlist so sign-in and cookie-authenticated writes succeed.

## Scope cuts and one more day

Quiet hours, dead-letter/manual retry UI, and signed webhooks are deferred. Durable admission still serializes concurrent writes for one tenant, which protects consent and duplicate prevention but can hold throughput below the plan ceiling. The local stack uses a single-member MongoDB 8 replica set and does not prove production failover. Global admission takes precedence over replay so repeat callers cannot bypass the cap. With one more day: profile admission on multi-member MongoDB, run Redis-loss and replica failover drills, add receipt archiving and improve keyboard/accessibility coverage.

## Design and handoff

[Requirements](./Requirements.md) · [Plan](./plan.md) · [Architecture](./Architecture.md) · [Security](./Security.md) · [API](./Api.md) · [Delivery](./Delivery_engin.md) · [Frontend](./Frontend.md) · [Testing](./testing.md) · [Agent rules](./AGENTS.md) · [AI log](./AI_LOG.md)

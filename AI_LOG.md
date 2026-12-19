# AI usage log

## Documentation phase — 2026-12-19

Tool: Codex. Inputs: repository scaffold and [four-page assignment PDF](./Mern_Task_Ashutosh_Dave.pdf). No application code was generated, no dependencies were installed, and no runtime test or benchmark was run during this phase.

### Actual user prompt (verbatim)

> Readthe task pdf avalible in the root directory and analyze all the requirements
>
> create the markdown files for:-
>
> 1. Requirements.md - complate task requirements and acceptamnce criteria
> 2.plan.md - step by step impementation plan
> 3. Architecture.md - system architecture and data flow
> 4. Database.md - schema relatioship and indees
> 5. Security.md - authentiacation authorization , telenet isolation and api securtites
> 5. Api.md - api endpoints and respocnce format
> 6. Delivery_engin.md - queuse retires, firness, rate limiting, and crash recovery
> 7. Frontend.md  - professtional responsive ui desing
> 8. testing.,md - requires test and load testing
> 9. agents.md - devlopment rules
> 10. Ai_log.md - actual prompts  and coreectness
> 11. README.md - project ovrview and setup
> 12. progress.md- requirementwise rogress tracking
>
> Follow the pad strictly , use clenad architecture ,strict typescript , reuslable componentsa and secure coding practices ,prioritize backend reliablity and keep the frontend professional
>
> only crate the documentations file for now.
> do not implement code or install dependencies.

### Actual corrections to AI-authored drafts

| Initial weakness | Change made | What remains to prove |
| --- | --- | --- |
| The operator design required a trailing failure-rate window, but the first database draft had no indexed terminal timestamp for failures. The sent rate also risked reflecting the time a crashed worker recovered instead of when delivery happened. | Added `terminalAt` and its org/status/time index; explicitly set `sentAt` from the provider's acceptance time in [Database](./Database.md). | Verify indexed operator queries and that delayed reconciliation does not distort send rates. |
| The API draft said to reject over-limit CSV “at preflight” without defining whether the request blocks or what clients see after a 202. | [API](./Api.md) now separates synchronous upload byte enforcement from the worker's row-count preflight; the import status reports `ROW_LIMIT_EXCEEDED` and no contacts are applied. | Test the 20,000 and 20,001 row cases and the UI error state. |
| The first architecture draft described resumable materialisation but did not serialize each batch against cancellation, allowing a late batch to grow a supposedly frozen campaign. | [Architecture](./Architecture.md) now requires the batch and cursor to commit with a conditional campaign write and defines the frozen set at seal or earlier cancellation. | Race cancellation against an in-progress materialisation batch and check the progress invariant. |

### Evidence and follow-up

All four PDF pages were read and the drafts were cross-checked against the stack, business rules, graded tests and submission checklist. The corrections above are documentation/design corrections found in this session, not observed runtime bugs or human review claims. For subsequent AI-assisted implementation, append the actual main prompts, code-level corrections and evidence from tests or logs. Do not invent prompts, results or mistakes.

## Infrastructure phase — 2026-12-19

### Actual user prompt (verbatim)

> okay now
> Readthetask pdf and all planning MD files .implement docker compose, MongoDB, mongoose, redis and BullMQ configuration.
>
> create sepratre AP, worker and fronetend services using the downloaded cocker images . confgure envirements variables , hgelth checks persistent volumes, centralizes validation exception handling , cors and API versoing
>
> ensure three workers can run simultaneously without port conflict use the exact error formart frome the pdf.
>
> create the DOckerfiles, .dockerignore and .env.example. build and test the infrastructure. update proegress.md and Ai_LOG.md with actual results. and cannot change in the other things or functionliaties

The read-only attachment was empty.

### Corrections and observed results

| Issue in the initial implementation or verification | Actual correction and evidence |
| --- | --- |
| The Mongoose readiness call supplied a generic to the MongoDB driver's non-generic `Admin.command`, failing with TS2558 in both the first host and Docker builds. | Treat the response as unknown, then narrow the `isWritablePrimary` field. The host build and Docker image build passed. |
| The first error filter only recognised Nest `HttpException` status codes. Express can also raise its own HTTP errors, e.g. for oversized JSON. | Use Nest's HTTP-error detection and continue to redact details. The expanded e2e suite confirmed 413 in the same envelope, plus 400, 404, 500 and 503 responses. |
| A persisted health timestamp could briefly outlive the old worker after restarting the same container. | Clear the old heartbeat before creating the worker context; the healthcheck still requires a live PID and a fresh dependency check. |
| The first sandboxed e2e run failed even on the pre-existing scaffold with `EACCES` for loopback. | Reran with loopback access: 5/5 e2e passed. The unit test passed separately, and backend build and lint passed. |

Compose reused the three downloaded base images. Both app images built and the seven-container stack (including three workers) became healthy. Live checks confirmed the `rs0` transaction rollback, a Redis-backed BullMQ job round trip on a disposable queue, the Next.js API rewrite, and both MongoDB/Redis data mounts. Each worker had no published port; one restarted successfully while the other two remained running. Both host HTTP probes returned 200. These checks cover infrastructure only, not campaign delivery, fairness, deduplication or the graded load test.

## Permanent development rules update

### Actual user prompt (verbatim, excluding the file reference)

> Updates the agent.md with thease perment devlopment rules :
>
> add meaningfull code comments and jsdoc for important methods , complex business logic,security checks and background procession, Avoid unnecessary comments
>
> for evry api created or modified provide the full url , methods, header, requiest body , sucess, and error responce and update the api.md and postmand collection after each phase , report modified files actual test results and remening issues
>
> update the progress.md and ailog.md

Updated [AGENTS.md](./AGENTS.md), [progress.md](./progress.md), and this log. Replaced the outdated current-phase wording with a permanent rule to follow the user-authorised scope. Reviewed the documentation; no runtime tests ran and no endpoint changed. The Postman export remains pending.

## Infrastructure audit and health API handoff

### Actual user prompt (verbatim, excluding the file reference)

> First, inspect the existing project structure, TASK.md, configurations and implemented functionality. Identify completed, partially completed and missing requirements before making any changes.
>
> Implement only missing infrastructure requirements:
>
> - NestJS, Next.js, MongoDB, Redis and BullMQ with strict TypeScript.
> - Separate API and worker processes with shared modules.
> - Docker Compose with api, worker, frontend, mongo and redis.
> - Health checks, persistent volumes and .env.example.
> - Use /api/v1 for new business APIs and preserve required /mock-provider routes.
> - Health API with full URL, request and response documentation.
> - Meaningful code comments and genuine AI_LOG.md updates.
> Do not rewrite, remove or modify existing working functionality, business logic, API contracts or unrelated files. Reuse existing implementations and make only necessary infrastructure changes.
>
> Verify docker compose up --build --scale worker=3 and report completed features, new changes, modified files, test results and pending requirements.
>
> Do not implement additional business modules in this phase.

The audit found no `TASK.md` and no Postman collection. The previous [API document](./Api.md) covered planned business routes but omitted the live probes. The correction documents the existing probes separately, includes the readiness 503 from the implementation, and adds a [Postman collection](./Relay.postman_collection.json) for those probes only. Added explanatory JSDoc to the [health controller](./backend/src/http/health.controller.ts) without changing its logic.

Fresh verification: backend lint passed; 1 unit test and 5 HTTP e2e tests passed, including the readiness 503. A static check compared the Postman requests and all three saved examples with the documented methods, URLs, and responses.

Docker Compose configuration validation and the requested three-worker build/start passed. All seven containers were healthy and worker port mappings were empty. The two collection requests were sent to the live API and returned their documented 200 bodies; the frontend also returned 200. Both mock-provider paths returned 404 as expected for unimplemented routes. No database failure was induced for the live probe; readiness 503 was verified by the HTTP e2e suite. Campaign/load tests were not run.

## Identity and tenancy phase

### Actual user prompt (verbatim, excluding the file reference)

> First audit existing authentication, user, organisation, role and API key modules against the assignment requirements. Implement only missing or incomplete requirements.
>
> - JWT login with bcrypt password hashing.
> - Org Admin, Org Member and Platform Operator roles.
> - Starter (10 messages/sec) and Growth (30 messages/sec) plans.
> - Centralized tenant scoping and RBAC guards.
> - Scoped API keys, shown once, stored hashed and immediately revocable.
> - Return 404 for cross-tenant access, 403 for insufficient permissions and 401 for invalid credentials.
> - DTO validation, secure CORS, Helmet and centralized error format: {"error":{"code":"...","message":"..."}}.
> - Seed two organisations, each with one admin and one member, plus one platform operator.
> Preserve existing working functionality and API contracts. Do not modify unrelated modules.
>
> Add meaningful code comments, document full API URLs, headers, requests and responses in Api.md, and update the Postman collection, progress.md and genuine AI_LOG.md.
>
> Run authentication, tenant isolation, role, API key scope and revocation tests. Report changes, actual test results and pending requirements.

The audit found pre-existing global validation, credentialed CORS restricted to allowed origins, and the central error filter, but no identity module. Reused the HTTP setup and infrastructure and added identity only. The first e2e attempt exposed an integration issue: the reusable guard was visible to its test consumer module, but its injected service was not. Exported the service from the identity module and reran the tests. The Postman export contains placeholders only; no signing secrets, seed passwords, JWTs, or API keys were recorded.

The live seed emitted a Mongoose deprecation warning for the draft's `new: true` option. Switched to `returnDocument: 'after'`, then rebuilt and reran the seed twice in a fresh test database: two organisations and five users, with no Mongoose option warning.

Verified backend build/lint, 1 unit test, 9 HTTP tests (including a test-only role/scope fixture), and a static check of all 7 Postman identity requests. The live isolated MongoDB/Redis smoke passed JWT login, bad-password rejection, Starter/Growth rate metadata, listing/pagination, cross-tenant 404, role 403, same-tenant repeat revoke, and revoked-key 401. MongoDB confirmed two organisations and five users after duplicate seeding, and hash-only password/API-key storage. No delivery tests ran.

## Contacts, CSV imports, and templates phase

### Actual user prompt (verbatim, excluding the file reference)

> First audit existing contact, CSV import and template modules. Implement only missing assignment requirements.
>
> - Tenant-scoped contact CRUD with name, email or phone, tags and opt-out.
> - Prevent duplicate normalized addresses per organisation using compound unique indexes.
> - Background CSV import using BullMQ, supporting 20,000 contacts, batch processing, progress tracking and invalid-row reports.
> - Validate CSV format, file size and row limit.
> - Template CRUD, dynamic variables and preview. Missing variables must return a clear reason for campaign-level skipping.
> - Apply existing JWT, RBAC, tenant isolation and API key scope guards to all new APIs.
> - Support Org Admin and Org Member permissions as specified.
> Preserve existing working functionality, API contracts and unrelated code. Add meaningful comments for complex logic.
>
> Update Api.md with full API URLs, headers, requests and responses, Postman collection, progress.md and genuine AI_LOG.md.
>
> Run tests for CSV imports, duplicate prevention, invalid rows, opt-out, template variables and tenant isolation. Report actual results and pending requirements.

The audit found no implementation for the three requested features; reused the core NestJS API, JWT/API-key RBAC, infrastructure clients, and error filter. Implemented a bounded Mongo staging record plus BullMQ jobs carrying IDs, rather than putting CSV bodies in Redis. Preflight parses the full bounded file before any contact write. The worker commits progress, contacts, and outcomes in one transaction per batch.

The initial strict build rejected implicit array inference inside a mapping closure, an incorrectly typed CSV parser callback, a widened status filter, and the inferred return type of a guard mixin with a private field. Corrected them with explicit document/callback/filter/guard types, rather than using `any` or suppressing errors. Moved worker shutdown to the destroy hook so an active batch can drain before the shared database and Redis connections close.

Build, strict TypeScript checking, lint, and all 6 unit tests passed. In an isolated Compose project, all three workers reached healthy status and the backend HTTP suite passed all 15 tests, including the six live cases against real MongoDB/Redis. The mixed import recorded one success, one invalid record, and two duplicates. Concurrent imports retained one copy of a shared address. The 20,001-row import applied zero contacts; a separate 20,000-row import completed with all rows imported. Live checks also covered normalized CRUD, updated/deleted/opted-out contacts, tenant isolation, key permissions, template versions, and missing variables. Checked all 15 new Postman requests against the API URL documentation. No campaign load or mid-import worker kill was tested.

## Mock provider phase

### Actual user prompt (verbatim, excluding the file reference)

> First audit existing provider and delivery modules. Implement only missing requirements from the assignment PDF.
>
> - POST /mock-provider/send with {to,body} and Idempotency-Key header.
> - Simulate 70% immediate HTTP 200, 10% HTTP 429 with Retry-After: 2, 10% HTTP 500 and 10% HTTP 200 delayed by 10 seconds.
> - Enforce a global limit of 50 requests/sec across all callers using atomic Redis operations.
> - Persist accepted deliveries before responding, including delayed responses.
> - Prevent concurrent duplicate delivery using durable, atomic idempotency records valid for 24 hours.
> - Return the original accepted result for repeated keys, including after worker timeout. Allow retryable failures to be retried and document this interpretation.
> - GET /mock-provider/stats with total delivered, per-organisation deliveries and duplicate campaign/contact delivery counts.
> - Use trusted internal organisation and campaign metadata, not unverified client claims.
> - Add deterministic test scenarios without changing normal provider behavior.
> Preserve existing functionality, API contracts and unrelated code. Add meaningful comments explaining atomicity, idempotency and timeout handling.
>
> Update Api.md with full URLs, headers, requests and responses, Postman collection, Database.md, progress.md and genuine AI_LOG.md.
>
> Run concurrent duplicate, timeout, retry and global rate-limit tests using real MongoDB and Redis. Report actual results and pending requirements.

The audit found an unversioned prefix exclusion and shared infrastructure but no provider handlers or delivery processor. The original delivery design would have cached simulated errors and used fresh keys on retry. Revised that rule to the requested accepted-only replay, so 429/500 never establish a replay window. The live harness replaces the injected outcome source on test applications only; it does not add request-controlled behavior to the normal provider.

Backend build, strict type-check, lint, and 7 unit tests passed. Existing HTTP e2e: 9 passed and 6 live-directory tests skipped (their separate stack was not run). The live provider harness ran against real MongoDB and Redis, with two Nest API instances: 18 same-key requests produced one receipt; the same key remained retryable after 429 and 500; a client aborted after durable acceptance and replay produced no further receipt. Observed a separate genuine 10-second delay, checked the exact persisted 24-hour window and simulated expiry, and verified retained receipts and duplicate stats. Both direct Redis reservations and the live HTTP burst admitted 50 out of 60; the other 10 HTTP requests returned global 429 with no duplicate acceptance. The disposable project was removed after the checks.

## Campaign delivery phase

### Actual user prompt (verbatim, excluding the file reference)

> Audit existing campaign, worker, contact, template and mock-provider modules. Implement only missing requirements.
>
> - Campaign CRUD, tag targeting, send now, scheduling, launch, pause, resume and cancel.
> - Enforce Draft, Scheduled, Running, Paused, Completed and Cancelled transitions.
> - Create durable message records with unique campaign/contact indexes and stable idempotency keys.
> - Implement fair round-robin organisation dispatch with bounded queues to prevent large campaigns starving smaller ones.
> - Enforce atomic Redis plan limits: Starter 10/sec and Growth 30/sec across all workers.
> - Retry maximum 5 attempts with exponential backoff, jitter and Retry-After.
> - Register provider metadata before sending and reconcile accepted deliveries after timeouts or crashes.
> - Recover stalled jobs and missing queue entries without duplicate deliveries.
> - Recheck campaign status, organisation pause and contact opt-out immediately before sending. Pause/cancel must stop new sends within 2 seconds.
> - Skip missing template variables with reasons. Maintain accurate message counts and campaign completion.
> - Enforce existing tenant, role and API key guards. Members cannot launch; API keys require campaigns:send.
> Preserve existing working functionality and API contracts. Add meaningful comments explaining fairness, atomicity, retries and crash recovery.
>
> Update Api.md with full URLs, headers, requests and responses, Postman collection, Database.md, progress.md and genuine AI_LOG.md.
>
> Test with three workers and real MongoDB/Redis. Report actual results, changed files and pending requirements.

The audit found a BullMQ CSV worker, tenant-scoped contacts and templates, and an independently idempotent mock provider; there was no campaign or delivery processor. Reused those modules. MongoDB is the durable delivery queue; a small Redis cursor only arbitrates ready-tenant turns. The managed-provider path adds control and lease fencing without changing standalone provider registration or replay.

The first live three-worker run passed lifecycle/access, retry, pause/opt-out, and the worker kill/restart cases but only sent 99/100 messages in the deterministic small campaign under the large backlog. The failure was not accepted as passing. Added a short per-tenant admission mutex to reduce contention before the Mongo transaction, extended the worker's HTTP timeout to two seconds (still shorter than the mock provider's slow response), and added a differential terminal-reason assertion to the fairness test. The mutex is a throughput optimization; Mongo fences remain authoritative for correctness.

The rerun with three workers and real MongoDB/Redis passed. B completed 100 sends in 25.763 seconds while A was still running at 152/20,000; clearing the Redis rotation cursor did not lose work. The suite verified scheduled launch, authorization, missing-variable skips, retries, pause, cancellation, opt-out, and an 80-send delayed campaign across a real worker kill/restart. Provider counters matched sent rows and reported zero duplicates. Receipt-window peaks were 10/s Starter and 9/s Growth. In a separate saturation test, three real Redis clients admitted exactly 10 of 45 Starter requests and 30 of 45 Growth requests. The existing standalone provider suite also passed with its 50/60 global burst.

Backend build, strict TypeScript, lint, 9 unit tests, 9 regression HTTP tests, and the static check of 12 Postman requests passed. Six environment-dependent directory tests were skipped. The large campaign was cancelled after the fairness measurement rather than waiting for all 20,000 deliveries. No failover or live SSE/metrics tests were run.

## Active load performance audit

### Actual user prompt (verbatim)

> Audit the active load test performance. Growth allows 30 messages/sec but actual throughput is only 4.4/sec with three workers. Investigate worker concurrency, dispatch batch size, polling intervals, MongoDB transaction contention, Redis rate limiting, provider timeout handling and retry scheduling.
>
> Also investigate 315 retrying messages with zero cumulative retries and stale throughput after campaign completion.
>
> Identify actual root causes and propose minimal fixes without weakening rate limits, fairness, idempotency, crash safety or security.
>
> Do not restart containers or interrupt the active load test. Preserve existing functionality. Record verified findings in AI_LOG.md and progress.md.

Identified `relay-load-9d405de17230` as the already-running load project and confirmed its API and three healthy workers used the same image. Only read-only diagnostic commands were run against it. No code, stack, lease, counter, Redis setting, or provider behaviour was changed during the audit. A second Compose load project was visible, so host resource contention is a confounder rather than a controlled variable.

The live MongoDB result corrected two initial hypotheses: all 711 retrying rows at 09:08:20 were already due and had exactly one charged attempt, so Retry-After was not what kept them waiting; untouched first attempts were ordered ahead of them by older due dates. The representative claim query used the compound index (2 keys/1 document), not a collection scan. The runner's cumulative calculation is `sum(max(attemptsUsed - 1, 0))`; its count and the pending-retry bucket answer different questions.

The live throttle was below the plan ceiling: Growth permit samples were 2/0/3/2 with no cooldown; global ingress was 9/2/5/7. At the status snapshot 2,482 queued rows showed a refunded `DELIVERY_BUSY` deferral. The serial admission lock was present in each Redis sample; MongoDB was ~122% CPU in one Docker sample. A later ~10.55 s interval had 84 write conflicts and 18 commits with no newly aborted transactions, consuming ~5.49 s of cumulative transaction latency. These observations point to contention and the cost of serialized admission plus competing polling/claims, not insufficient plan capacity. Exact latency attribution would require per-stage instrumentation in a later run. A slow provider success occupies a slot only until the 2 s client timeout, while acceptance is durable before the 10 s delayed reply; nine delayed successes out of 67 in the trailing minute are not enough to account for the observed shortfall alone.

B's database finish time was 81.785 seconds after launch (99 sent, one exhausted transport failure) and its receipts were absent in the latest 60 s window. A sealed after B completed. The stale B rate is presentation of a cached terminal snapshot, not a new receipt stream. Current runner source already labels a completed campaign instead of reprinting a live rate. No running process was redeployed to change the output. Proposed improvements and their safety boundaries are listed in [progress.md](./progress.md). No new benchmark or runtime test suite was started by this audit.

## Delivery optimization follow-up

### Actual user prompt

> Optimize the delivery engine based on the latest audit.
>
> - Replace read-then-claim with an atomic sorted claim.
> - Prevent retry starvation by reserving fair turns for due retries while respecting Retry-After.
> - Reduce admission lock contention without compromising delivery safety.
> - Measure claim misses, lock wait, transaction duration and provider response time.
> - Correct pending retry, cumulative retry and completed campaign throughput metrics.
> Preserve tenant fairness, distributed rate limits, idempotency, durable receipts, cancellation, opt-out and crash recovery.
>
> Add meaningful code comments and regression tests. Update progress.md, AI_LOG.md, Database.md and API documentation wherever applicable.
>
> Do not interrupt active load tests, rebuild Docker images or start another load test. Run safe unit tests and report actual results.
>
> @d:\Relay Multi Tenant Notification Campaign Engine\relay\backend\package.json

Re-read the assignment and the preceding audit. The retry-only filter uses prior charged attempts rather than just the `retrying` bucket: a crashed worker can leave an expired lease on a row still labelled `queued`. Reserved retry turns remain inside the tenant rotation, do not bypass the existing due date, and use a partial index to exclude untouched work. The Redis mutex is still needed to limit competing writes; same-process requests now wait on its current local holder, and the majority replay read is outside the critical section. The durable lease, provider key and acceptance-control transaction remain authoritative.

The first check exposed two test issues: `Promise.withResolvers` was outside the configured ES2023 TypeScript library, and the mocked aggregation returned an `exec` object while the store awaited the Mongoose thenable. Replaced the unsupported test helper and made execution explicit in the store. Also verified the ordinary claim fallback and the bounded local wait. Final results: 17/17 backend unit tests, 1/1 load-observer unit test, strict TypeScript, lint, load-script syntax, and the saved Postman progress example check passed. No real-database or Redis tests, Docker builds, container actions, or new load tests were run; no live throughput result or change to the active run is claimed.

## Phase 6 — monitor campaigns and organisations

### Actual user prompt

> Implement Phase 6: real-time campaign monitoring using SSE and the operator dashboard backend.
>
> Requirements:
>
> - Live campaign status, targeted, queued, sent, retrying, failed, skipped and send rate.
> - Ensure all delivery counts sum to the targeted count.
> - Secure SSE authentication, tenant isolation, reconnection and connection cleanup.
> - Operator APIs for organisation-wise queue depth, throughput, failure rate and plan limits.
> - Operator controls to pause and resume individual organisations without affecting others.
> - Enforce existing JWT, roles, API key scopes and tenant security.
> - Ensure monitoring queries are indexed and do not introduce delivery bottlenecks.
> Reuse existing services and preserve all previous functionality. Add meaningful code comments and regression tests.
>
> Update Api.md with full API URLs, headers, requests, responses and SSE examples. Update Postman, Database.md, progress.md and AI_LOG.md with actual findings.
>
> Do not restart containers, rebuild Docker images or interrupt running load tests. Run safe tests and report actual results.

The audit found the pause/resume controls already existed and the REST progress aggregation already produced internally consistent counts. Reused both rather than creating separate control logic or a second counter. A guard that ran only at the SSE handshake would have left a revoked key receiving data; the stream now rechecks the existing credential and access policy immediately before each frame. It shares only snapshots, never authentication decisions, and bounds both viewers and concurrent topics. Operator metrics page organisation IDs before aggregating only pending or recent terminal rows.

Initial HTTP tests hit sandbox `connect EACCES` on ephemeral localhost ports, not a route or assertion failure. Retried with loopback access using mocked storage; all four monitoring and four identity HTTP regressions passed. Backend unit suite passed 20/20. Both apps passed strict TypeScript and lint; the Postman SSE and operator examples matched their documented contracts. Real MongoDB/Redis, the deployed UI, index-plan measurement and live throughput were not exercised. No Docker actions or load tests were initiated.

## Relay frontend workspace

### Actual user prompt

> Complete the existing Next.js frontend with a professional, responsive SaaS dashboard named Relay.
>
> Implement and integrate:
>
> - Login, logout and role-based navigation.
> - Dashboard with campaign statistics and recent activity.
> - Contacts management, CSV upload progress, invalid row reports and opt-out.
> - Template management with variable preview.
> - Campaign creation, tag targeting, scheduling, send now, pause, resume and cancel.
> - Real-time campaign monitoring using SSE with progress charts.
> - API key creation, scope selection and revocation.
> - Operator dashboard with organisation metrics and pause/resume controls.
> Use existing APIs without mock data. Add reusable components, form validation, loading skeletons, toast notifications, confirmation dialogs, pagination, search and proper error handling.
>
> Maintain strict TypeScript, secure authentication, tenant isolation and meaningful code comments. Use a consistent modern design.
>
> Update progress.md and AI_LOG.md. Run frontend build, lint and type checks. Do not restart Docker or interrupt active load tests.

Checked the frontend scaffold and backend contracts before implementing. The CSV worker's active status is `running`, not the initial client decoder's `processing`; changed the decoder to match the store. Replaced comma splitting in the first tag form with individual removable tags so an existing tag containing a comma stays intact. Added local-time round-trip validation so a skipped daylight-saving time cannot silently schedule an hour later. Existing endpoints lack global keyword search and campaign totals, so search and recent metrics are explicitly scoped rather than presenting fabricated data.

The original scaffold's Tailwind loader failed to connect to a Turbopack child process over loopback (`EACCES`), even on a retry with loopback access requested. The Relay stylesheet doesn't require Tailwind transforms; removed the unused loader and kept the existing Next.js proxy. The normal production build then passed for `/` and `/monitor`. Frontend ESLint and a standalone strict TypeScript check also passed. No deployed API/browser smoke or new Docker/load run was performed; the running stacks were not changed.

## Pre-deployment integration audit

### Actual user prompt

> Perform a complete frontend and backend integration audit before final deployment.
>
> Verify authentication, cookie security, CSRF protection, RBAC, tenant isolation, API key scopes and immediate revocation, CSV imports, template validation, campaign lifecycle, SSE reconnection, operator controls, retries, distributed rate limits and idempotency.
>
> Check all frontend API integrations, routes, request/response contracts, error handling and environment configurations.
>
> Fix confirmed issues with minimal changes and meaningful comments. Run available unit tests, isolated HTTP tests, builds, lint and strict TypeScript checks.
>
> Update Api.md, Postman, progress.md and AI_LOG.md with actual results. Do not fabricate test results or interrupt active load tests. Do not rebuild Docker images yet.

Reviewed the frontend calls and decoders against controllers, error envelopes, cookie settings, same-origin proxy configuration, queue/status DTOs, and the operator/SSE contracts. The audit found Compose's missing-value cookie default was the local HTTP exception, not the safer backend default; changed it to Secure while preserving the explicit local template. CORS had prevented a foreign browser from reading SSE, but not from opening and consuming a slot; moved the origin requirement before stream allocation and covered the 403 with an HTTP regression. Corrected stale API statements that asserted plan enforcement and campaign template skips were still future work.

The first unit invocation timed out one scaffold hook under host load (19/20); the reduced-worker rerun passed 20/20. The first isolated HTTP invocation was blocked by loopback `EACCES`; the approved rerun passed 14/14. Both applications built and passed lint/strict TypeScript, and the load-observer unit and script syntax passed. The existing frontend dev server held its workspace lock, so the first live smoke did not proceed. Reran with an isolated copy of the frontend sources, a local compiled API, and two disposable dependencies from cached MongoDB/Redis images. Real proxy/browser, CSV and campaign checks passed. The isolated dev helper warned about its temporary cache during cleanup; only the audit-owned helper and copy were removed, and no audit containers remained.

The functional send had one receipt, zero duplicates and a 2,532 ms retry. The separate real provider suite accepted 18 concurrent same-key calls once, verified the delayed-response replay and 24-hour window, and observed 50/60 ingress accepts. Separate limit tests admitted exactly 10/45 Starter and 30/45 Growth attempts across three Redis clients. These are functional and gate checks, not a new end-to-end load test. No Docker image rebuild, change to an existing stack, external HTTPS test or full workload rerun was performed.

## Final submission

### Actual user prompt

> Finalize the Relay application for immediate project submission. Complete all the following tasks quickly without unnecessary refactoring.
>
> ### 1. Authentication and demo access
>
> - Improve the login page with professional Relay branding.
> - Add Sign In and Sign Up options.
> - Add three demo account cards for Admin, Member and Platform Operator with click-to-fill credentials.
> - Configure demo seed accounts:
>
> - [admin@relay.demo](mailto:admin@relay.demo) / RelayAdmin@123
> - [member@relay.demo](mailto:member@relay.demo) / RelayMember@123
> - [operator@relay.demo](mailto:operator@relay.demo) / RelayOperator@123
> - Preserve existing seed accounts for both Starter and Growth organisations and existing load test compatibility.
> - Public registration must create a new isolated organisation with an Admin account and Starter plan.
> - Never allow public registration as Platform Operator or into an existing organisation.
> - Implement secure password hashing, validation, duplicate email handling, rate limiting and CSRF protection.
> - Enable demo accounts and credential cards only in explicit demo mode.
>
> ### 2. Frontend verification
> Verify all pages and functionality:
>
> - Dashboard and role-based navigation.
> - Contacts, CSV import, progress and invalid row reports.
> - Templates and variable previews.
> - Campaign creation, scheduling, send now, pause, resume and cancel.
> - Live SSE monitoring and delivery charts.
> - API key management.
> - Operator dashboard and organisation controls.
> - Responsive layouts, loading states, validation and error messages.
> Use actual backend APIs without mock data.
>
> ### 3. Final deployment
>
> - Rebuild and deploy only the main Relay Compose project with three workers.
> - Do not interrupt or remove the existing isolated load test.
> - Verify frontend, backend, MongoDB, Redis and all workers are healthy.
> - Configure explicit local HTTP cookie settings while retaining secure HTTPS production defaults.
> - Smoke-test the deployed application with all three roles.
>
> ### 4. Testing and security
>
> - Run existing backend and frontend tests, builds, lint and strict TypeScript checks.
> - Verify tenant isolation, RBAC, API key revocation, CSRF, retries, idempotency and distributed rate limits.
> - Collect available load test and crash recovery results.
> - Do not start another full load test or fabricate results.
> - Clearly document unverified requirements.
>
> ### 5. Final documentation
> Finalize:
>
> - README.md
> - Api.md
> - Database.md
> - AI_LOG.md
> - progress.md
> - Delivery_engin.md
> - Postman collection
> - .env.example
> - SUBMISSION.md
> Document architecture, database indexes, failure handling, setup commands, demo credentials, actual test results, known limitations, trade-offs and future improvements.
>
> For every new API, document the full URL, HTTP method, headers, request body, success response and error responses using the existing /api/v1/ convention.
>
> Include at least three genuine AI mistakes and their corrections based on actual development history.
>
> ### 6. Submission preparation
>
> - Verify Git status and .gitignore.
> - Ensure no production secrets, node_modules, temporary files or database dumps are committed.
> - Prepare a five-minute demonstration recording script.
> - Provide final application URLs, all demo credentials, startup commands, test summary and remaining limitations.
> Preserve all existing functionality, security, API contracts, tenant fairness and crash recovery. Add meaningful comments to changed code. Prioritize mandatory assignment requirements and submission readiness. Do not push to GitHub without my approval.

### Genuine development mistakes and corrections

1. The first delivery-optimization test patch used `Promise.withResolvers`, which is outside the backend's ES2023 library. Replaced it with compatible promises and reran strict TypeScript.
2. The first contacts screen decoder expected the CSV job status `processing`, but the worker persists `running`. Corrected the decoder against the backend contract and checked the real import.
3. The first local frontend build retained the starter Tailwind loader even though Relay uses plain CSS. Turbopack's loader child failed on loopback. Removed the unused transform without changing the API rewrite; the standard build passed.
4. The original SSE implementation considered CORS sufficient. Audit showed a foreign origin could still occupy an authenticated connection slot without reading it. Added the origin guard before stream reservation and a 403 regression.
5. The first submission query for isolated load statistics was mangled by Windows native argument quoting. Reran the same bounded read-only query over standard input successfully instead of inferring results from container health.

### Result

Added atomic Starter registration and server-controlled demo access. Rebuilt only `relay`; all seven main containers were healthy and the isolated worker/API/database container IDs were unchanged. Both builds, both lints, strict TypeScript, 20 backend unit tests and 16 isolated HTTP tests passed. Deployed API and headless browser smoke passed for the three demo roles, signup, roles/tenancy/CSRF/key revocation, CSV, templates, campaigns and live progress. No new full load or worker crash was injected. The read-only load snapshot showed two completed campaigns and zero duplicate pairs but Starter took 97.751 seconds; the latest available data did not satisfy the fairness target. See [progress](./progress.md) and [SUBMISSION](./SUBMISSION.md) for detailed evidence and remaining deployment limitations.

## Final audit correction trail

The latest request was to “Perform the final end-to-end assignment completion audit for Relay.” Its load instructions explicitly said “Clearly distinguish baseline results from optimized deployment results” and “Do not start another full 20,000-contact load test.” The audit uses new short regressions plus labeled historical evidence, not a replacement benchmark.

| Incorrect or insufficient AI output | How it was identified | Actual corrective instruction | Change and verified result |
| --- | --- | --- | --- |
| The early deterministic fairness evidence stopped the large campaign after observing the small campaign. It was insufficient proof of full-load completion. | The test cancels A after B finishes, so the 25.763-second number cannot certify the mandatory normal-provider load. | User: “Allow A to complete fully without early cancellation.” | The root load runner waits for both campaigns without cancelling A. A legacy isolated run did finish both with zero duplicate pairs, but B took 97.751 seconds; the full fairness requirement still failed. |
| The initial claim path chose a candidate before trying to lease it. Retry work also fell behind old first-attempt rows. | The user surfaced low throughput and retrying rows without charged second attempts. The audit found 711 already-due retries behind older untouched rows and competing claims. | User: “Replace read-then-claim with an atomic sorted claim.” Also: “Prevent retry starvation by reserving fair turns for due retries while respecting Retry-After.” | Replaced it with a sorted conditional Mongo write and a reserved retry-first tenant turn. Claim/retry regression tests pass, and a real smoke observed 2,532 ms before retry. No claim that the optimized images meet the full-load fairness target. |
| The CSV progress screen expected `processing`, but the actual import service uses `running`. | Comparing the new browser decoder against the Nest import status contract identified a mismatch on a real worker transition. | User: “Use existing APIs without mock data.” The corrective implementation matched the decoder to the API instead of simulating a browser status. | The decoder accepts the real `running` value. Deployed CSV upload, worker progress and invalid-row reports were exercised with the real API. |
| The original SSE implementation relied on CORS and still let an untrusted browser reserve a stream slot. | The pre-deployment audit followed the authenticated SSE handshake and found that the CORS response check was not a resource admission check. | User: “Verify authentication, cookie security, CSRF protection,” and “SSE reconnection, operator controls, retries, distributed rate limits and idempotency.” | Added the origin check before stream reservation and a 403 regression. The isolated HTTP suite passes; ordinary clients with no Origin continue to use the established auth contract. |

This audit also corrected a stale README index list and a planning recipe that misidentified A/B plans and suggested a blanket worker kill. Current docs match the implementation and restrict any future crash drill to the runner-owned project. The local rerun passed 20 unit tests, 16 HTTP tests, one load-observer test, both builds, lints and strict checks. Only health/session reads and short auth smoke were run against the deployed main project; no full load, restart, commit or push was performed.

## Delivery performance and first-result replay follow-up

Actual user request: “Fix all remaining failed, partial and unverified mandatory assignment requirements in Relay. Focus on actual implementation and verification, not documentation-only changes.” The user also said “First run a short isolated benchmark to identify and fix performance problems quickly” and “Do not reduce the mandatory workload, change provider probabilities, bypass rate limits or manipulate test results.”

| Mistake or insufficient suggestion | How it was identified | Corrective instruction and actual change |
| --- | --- | --- |
| Earlier accepted-only replay let one key return a 429, then 500, then 200. | The original assignment requires the first result; the old real-provider fixture explicitly expected all three statuses on one key. | “Review the original assignment's 24-hour idempotency requirement.” Persist the first admitted simulated outcome for each HTTP key; preserve lease-scoped retries and the unique logical-message fence. The integration fixture checks different results racing on one key and replay of both simulated errors. |
| The first optimized short run improved neither Growth throughput nor its pre-admission overhead. | Growth averaged 7.08/s versus the fresh 8.81/s baseline, and 2,256 global permits produced only 1,249 plan permits. | “Investigate the remaining bottlenecks in worker concurrency, atomic claims, MongoDB transactions, admission locks, dispatch batches, provider timeouts and retry scheduling.” Staggered claims, set proactive cooldowns on filled plans, coalesced workers' idle polls and removed Mongo round trips from admission. The intermediate pacing run still averaged only 6.68/s for Growth; that did not justify declaring a performance improvement. |
| The new retry-audit script initially reported an error on a valid terminal run. | The first short run failed after both campaigns completed because mongosh could not read `equals` while iterating its cursor. | “Do not mark any requirement as passed without actual evidence.” Explicitly selected dated managed attempts, materialized the shell cursor, and compared stable ObjectId strings. The intermediate rerun audited 273 transitions, found zero early, and observed 150–300 ms first-bucket jitter. |
| The first single-command proof did not compile. | Both Nest build and Docker build exposed the driver defaulting the string attempt `_id` to an ObjectId; the next type-only attempt used interfaces without the record constraint required by the driver. | Preserved strict types with namespace-specific type aliases for the MongoDB bulk operation rather than coercing the ID, weakening compiler checks, or changing existing keys. Failed preflight Docker resources were cleaned up. |
| The provider test treated 60 concurrently issued HTTP promises as one one-second Redis window. | After the full workload had passed, the standalone HTTP burst returned 52 successful replays, whereas the preceding direct Redis saturation admitted 50/60 and the actual full-run rolling peak was 46/s. The failed test only counted successes over an entire batch and did not record permit timing. | “Verify distributed limits of Starter 10/sec, Growth 30/sec and provider 50/sec.” The corrected HTTP fixture independently observes Redis permit timestamps, requires the burst to saturate at exactly 50 in a rolling second, verifies status accounting and checks for zero additional receipts. The isolated workload was not repeated and its initial combined exit status remains recorded. |

The full workload settled all 20,100 targets, with 20,094 accepted and six terminal Growth failures, zero duplicate pairs, 26.692 s Starter completion, and a verified worker restart and cleanup. Growth averaged 13.34 sent/s, compared with 3.29/s in the completed historical full run. The corrected real-HTTP test then passed with 58 successes, two global 429s, an exact rolling peak of 50/s and no extra receipts; Redis plan saturation, all six directory cases and the deterministic campaign/crash suite passed in that same follow-up project. See [progress](./progress.md#optimized-delivery-verification). No seed accounts, public business contracts or running main/retained deployments were changed.

## Final submission audit

Actual user prompt: “Perform the final submission audit of Relay against the original assignment PDF. The screen recording is already completed and the mandatory full-load benchmark has passed.” The user also asked to “Do not repeat the full benchmark unless a critical delivery-engine change invalidates the existing evidence” and “Do not commit or push without my approval.”

- The previous collection count was misleading: 42 saved requests covered only 41 distinct server routes. The corrective instruction was “Ensure Api.md and Postman contain all endpoints”. Compared actual controller paths and added the missing bootstrap request using its deployed response. The final result is 43 requests covering all 42 distinct routes.
- A healthy Docker frontend did not prove the browser was using it. The dev badge exposed a stale Relay Next.js listener on IPv6 port 3000. Identified it through the listening process and its launcher, stopped only that verified local dev server, and reran the three-role browser smoke against the production URL.
- Rebuilt and deployed the optimized main stack, rechecked seven healthy services, and reran short real-storage fixtures without touching the retained load project. The full benchmark was reused. The recording is marked complete based on the user's confirmation, not a video review. See [current audit results](./progress.md#final-submission-audit).

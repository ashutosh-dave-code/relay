# Relay requirements and acceptance criteria

Source: [Relay practical assignment](./Mern_Task_Ashutosh_Dave.pdf), pages 1–4. This is the acceptance baseline. Design choices in the other documents do not override the PDF. “Planned” does not mean implemented; see [progress](./progress.md).

## Functional and platform requirements

| ID | PDF requirement | Acceptance criterion |
| --- | --- | --- |
| R01 | Required stack and local runtime (p. 1, 4) | Strict TypeScript for backend and frontend; Node.js with Express or NestJS, MongoDB with Mongoose, Redis for queue/coordination, React or Next.js. API and workers are separate processes sharing code. From a documented setup, `docker compose up --scale worker=3` starts the whole system with three worker replicas. |
| R02 | JWT login and tenant isolation (p. 1, 3) | Every user belongs to one organisation. Tenant scope has one enforced entry point; Organisation A users or API keys get 404 for Organisation B's resources, including indirect resources such as reports and progress streams. Collections never return B's records to A. |
| R03 | Role and scope enforcement (p. 1, 3) | Org Admin manages contacts, templates, campaigns, and API keys; can launch, pause, resume and cancel. Org Member manages contacts and templates and creates drafts but gets 403 on launch/send. An API key without `campaigns:send` gets 403 on sending. Platform Operator sees per-organisation metrics and can pause/resume all sending for an organisation, not browse private tenant data. |
| R04 | API key lifecycle (p. 1, 3) | Admin can create scoped credentials (e.g. `contacts:write`, `campaigns:send`) and revoke them. Raw key is returned once, never stored in plaintext, and the next authentication using a revoked key fails immediately. |
| R05 | CSV import, contacts, opt-out (p. 2) | Upload up to 20,000 rows with name, email or phone, and tags. Import is asynchronous and has a progress bar. Validate each row; report row numbers and reasons rather than silently dropping invalid rows. The same address cannot create duplicate contacts in one org; the same address can exist in a different org. Contacts can opt out at any time. |
| R06 | Templates and preview (p. 2) | Support substitution such as `Hi {{firstName}}, your class starts at {{time}}` and a preview. If a contact lacks a variable, record that target as skipped with a reason and continue the campaign. |
| R07 | Campaign targeting and schedule (p. 2) | Create a draft, target contacts by tag, and launch immediately or at a future time. Support Draft → Scheduled → Running → Paused → Running → Completed, immediate Draft → Running, and cancellation of nonterminal campaigns. |
| R08 | Fast control and late opt-out (p. 2–3) | Pause/resume/cancel affect already queued work as well as new work in about 2 seconds. Pause preserves work for resume. No new message acceptance after cancellation takes effect; opt-out suppresses messages not yet accepted by the provider. Already accepted sends cannot be recalled. |
| R09 | Retry policy (p. 2) | Send through the specified mock provider. Use exponential backoff and jitter, honor `Retry-After`, and allow at most five attempts including the first. On exhaustion record failure with a reason; resolve already accepted sends as sent even if the worker timed out. |
| R10 | Distributed rate limits and fairness (p. 2–3) | Starter never exceeds 10 messages/s, Growth never exceeds 30 messages/s across all workers, and the mock provider admits at most 50 requests/s across all callers. In the graded 20,000-vs-100 scenario, B finishes well under a minute while A is still running. |
| R11 | No duplicates and worker recovery (p. 3) | At most one message per targeted contact per campaign; rerunning a job or killing/restarting a worker mid-send does not redeliver. Campaign still completes without indefinitely in-progress messages. Verify with provider stats, not just database state. |
| R12 | Live campaign and operator metrics (p. 2–3) | Live via SSE or WebSockets: queued, sent, retrying, failed, skipped, and current send rate. At each published snapshot, queued + sent + retrying + failed + skipped = targeted, including with three workers. Operator sees queue depth, messages/s, and failure rate per org. |
| R13 | Mock provider and statistics (p. 2) | `POST /mock-provider/send` accepts `{ to, body }` and `Idempotency-Key`. For new in-limit requests, approximately 70% immediate 200, 10% 429 with `Retry-After: 2`, 10% 500, 10% 200 delayed by 10 seconds. Delivery means provider acceptance independent of response timing. Repeating a provider key within 24 hours returns its first result without redelivery. Exceeding the aggregate cap yields 429. `GET /mock-provider/stats` returns total delivered, per-organisation deliveries, and contacts receiving the same campaign more than once. |
| R14 | Frontend (p. 3) | Login; contacts with CSV upload and import report; template editor with preview; campaign creation and launch/pause/resume/cancel; live progress and operator pages; loading and error states. User additionally requests a professional, responsive UI with reusable components. |
| R15 | Backend boundaries (p. 3) | Validate inputs on every endpoint. Central error handling always returns `{"error":{"code":"...","message":"..."}}` with appropriate HTTP status, including guard and provider errors. Explain every query-driven index in the README. |

## Graded verification

| ID | Required evidence |
| --- | --- |
| T01 | Run the same send job twice; provider stats show one delivery, zero duplicates. |
| T02 | Retry/backoff honors `Retry-After`; fake timers are acceptable. |
| T03 | An automated test or script with printed results shows plan rates hold with multiple workers. |
| T04 | Verify cancel stops new sends and opt-out during a running campaign suppresses pending delivery. |
| T05 | Verify cross-organisation isolation for JWT and API keys, including scope and role rejection. |
| T06 | `npm run load` seeds A with 20,000 contacts and B with 100, launches both campaigns, and prints each finish time and provider duplicate count. Check B's completion, A still running, and zero duplicates. |

## Submission and prioritisation

| ID | Required handoff |
| --- | --- |
| S01 | GitHub link (public or invite reviewer); commit source and supporting materials. |
| S02 | README with setup, architecture sketch, own-words explanation of duplicates/fairness/rates, handled/unhandled failure modes, index rationale, what was cut, and one-more-day improvements. |
| S03 | Working Compose setup and `.env.example`; seed two organisations (one Starter, one Growth) with one admin and one member each, plus a platform operator. |
| S04 | API collection export (Postman, Bruno or Thunder Client). |
| S05 | `AI_LOG.md` with main prompts and at least three genuine wrong/weak AI outputs and what was changed. |
| S06 | Screen recording ≤5 minutes: run the load script, kill a worker mid-run, show final provider stats. Prepare to explain the design, fairness and duplicate prevention and make a small live change. |

The PDF budgets 3–4 hours with AI, puts 80% of scoring on the backend, and prefers honest cuts over an incorrect implementation. Optional only: quiet hours, dead-letter/manual retry UI, and signed delivery webhooks. For current dispositions, use the [final checklist](./FINAL_CHECKLIST.md), not the original planning phase.

The final audit counts 27 mandatory checklist items: 15 functional/platform, six graded verification, and six submission items. Additional local demo accounts and signup are verified separately from the PDF count.

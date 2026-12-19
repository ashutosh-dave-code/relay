# Implementation plan

This is a future implementation sequence; no step here authorises implementation during the documentation-only phase. Follow [acceptance criteria](./Requirements.md) and mark evidence in [progress](./progress.md). Budget is 3–4 hours; the estimates below total roughly 3¾ hours, with no allowance for optional features.

| Step | Budget | Implement and verify before continuing |
| --- | --- | --- |
| 1. Runtime foundation | 20 min | Keep NestJS and Next.js scaffolds, verify strict TypeScript on both, establish config parsing and API/worker entry points with shared modules. Set up Compose with a single-member Mongo replica set for transactions, Redis, API, three scalable workers, and frontend. Add bootstrap readiness and seed roles. |
| 2. Security and contracts | 25 min | Implement validation, the single error shape, JWT login, central tenant scope, role and scope rules, API key issue/revoke. Prove cross-tenant 404 and same-tenant unauthorized action 403 before wiring unrestricted calls. |
| 3. Minimal control plane | 30 min | Add Mongoose schemas/indexes, async CSV import/report, dedup and opt-out, template preview, draft campaign targeting and schedule. Make launch, materialisation and retries restartable; freeze campaign template content and make target membership immutable before first dispatch. |
| 4. Delivery correctness | 50 min | Implement mock provider with stored receipts and independent duplicate stats. Add durable ready state and leases, reconciliation before replay, retry policy, current-state admission gate, and cancellation cleanup. Prove repeat-job, slow-accept, opt-out, and kill-after-accept invariants before optimising. |
| 5. Fairness, rates and live snapshots | 30 min | Implement the Redis rotating tenant scheduler and atomic rate governors, isolate bulk work from sends, and add consistent metrics, SSE and operator control. Exercise simultaneous Starter/Growth dispatch using separate worker processes. |
| 6. Thin professional UI | 30 min | Implement shared layout/form/status components and all required pages, with import polling and campaign SSE. Verify keyboard use, mobile layout, error/loading states and permitted actions for each role. |
| 7. Graded evidence and handoff | 40 min | Run automated tests, load and true worker kill/restart, check stats and records, document observed results and cuts, export API collection, update AI log with real corrections, and capture ≤5-minute recording. Verify setup from a clean checkout before sharing a GitHub link. |

## Stop/go decisions

- If time is short, defer bonuses and visual polish first. Keep the mandatory UI thin; do not trade delivery correctness or graded tests for cosmetic work.
- Do not claim completion from mocked repository counters, one worker, or successful HTTP responses alone. Compare actual provider receipts, lease cleanup, and snapshots.
- Reconcile the actual implementation and README. List any unmet mandatory item explicitly, with its impact. Use [testing](./testing.md) for evidence recipes.

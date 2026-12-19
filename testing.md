# Testing and load validation

This document describes the planned assertions and safe reproduction. See [final checklist](./FINAL_CHECKLIST.md) and [actual results](./progress.md) for what ran. Isolated HTTP fixtures do not replace real Mongo transaction, Redis and multi-worker evidence.

## Graded tests

| ID | Scenario | Assertions |
| --- | --- | --- |
| T01 | Enqueue one logical send twice (also concurrently); force a slow 200, kill after acceptance before local completion, then recover | Provider stats delta exactly one delivered, zero duplicate contact/campaign pairs; one logical message, sent; no stale lease. Include a check that stats detect duplicates in synthetic accepted-receipt fixtures rather than masking them. |
| T02 | Force outcomes 429 + `Retry-After: 2`, 500, slow accept, then exhaustion in a separate scenario | No attempt before persisted due time; jitter bounds and Retry-After floor; separate definitively rejected keys from replay of unknown outcomes; cap at five and meaningful failure reason; slow accepted send counted even after client timeout. Check 24-hour first-result behavior and aggregate 429. |
| T03 | Start at least two workers (prefer three), saturate Starter/Growth and aggregate provider rate using enough lanes/callers | Slide over authoritative admission timestamps; ≤10/30 per tenant and ≤50 total in every rolling second. Print observed maxima, worker count and time range. Include boundary bursts, replays and Redis-unavailable fail-closed check. |
| T04 | Cancel or pause a campaign with queued, delayed and in-flight targets; opt out a pending contact after launch | No new provider acceptance after the ~2s control window; already committed acceptance still reported; cancellation skips remaining unsent rows; pause/resume continues without duplication; opt-out suppresses target. Test operator org pause separately. |
| T05 | Authenticate two tenants with JWT and API keys; probe reads, mutations, reports and event streams | Foreign resources 404; own-resource Member launch and scope-less send 403; lists filtered; revoked key immediately 401; unknown/malformed credentials safe; operator sees aggregate/control only. |
| T06 | Run A=20,000 and B=100 concurrently through `npm run load`, then repeat with kill/restart | Print launch and finish timestamps/durations, A status when B finishes, max plan/global rates, delivered/failed/skipped counts, and independent provider duplicates. B finishes well under a minute while A remains active; local engineering target ≤45 s, not a PDF-defined threshold. Zero duplicates; campaign terminates after kill/restart with zero nonterminal rows. |

## Additional risk coverage

- CSV handles 20,000 rows, rejects an over-limit file before application, reports malformed/duplicate rows and progresses after a crash. Concurrent import/dedup and same-address different-org cases.
- Future schedule does not dispatch early; seal and duplicate materialisation are restartable; missing variables skip; state transitions reject conflicts. Assert progress sum on every SSE snapshot with three workers, across disconnect/reconnect and terminal races.
- At the HTTP boundary, check invalid IDs, bodies, upload limits, nested foreign references, central error shape and provider authorization. Exercise control/opt-out directly against the provider acceptance race, not just before job enqueue.
- Manual browser smoke: role-specific navigation, all PDF workflows, accessible keyboard interaction, readable narrow layouts, clear skeleton/empty/error states and SSE failure recovery.

## Reproducible load and recording checklist

1. Run `npm run load -- --short --crash-worker` for the bounded A=900/B=100 smoke. Run `npm run load -- --crash-worker` for the mandatory A=20,000/B=100 workload. Run one at a time. Both use a clean Compose project, exactly three workers and the normal provider probabilities. The runner starts B immediately after A starts delivering, not merely after A is reported as Running.
2. Save terminal output including exact times, rate peaks, final counters, provider duplicates and telemetry. The runner checks independently that A's provider accepted deliveries during B's active time window, that both settle, and that B takes no more than 45 seconds.
3. Crash mode kills and starts only one worker belonging to the new project and waits for all original IDs to become healthy. Cleanup removes only the disposable containers, volumes and network, and checks for all three resource types by project label.
4. The durable ledger audit checks for no early adjudicated retries, including the two-second 429 floor, and observes first-bucket jitter. The retry-policy unit test separately checks the expected exponential bands and maximum attempt budget. The delivered count is independently cross-checked against receipts.
5. Add `--verify-provider` to either workload command to run the [real-storage provider regression](./backend/test/mock-provider.live.mjs) and [three-client plan saturation](./backend/test/campaign-rate.live.mjs) after both campaigns complete, in a different Mongo database and Redis logical database. The fixture overrides only the two test applications' injected simulator. It covers simultaneous accepted and failed replays, 429/500, a fresh retry key, delayed acceptance, expiry, duplicate reporting, admission rollback on pause/cancel/opt-out, and the shared global cap.
6. Record only actual evidence. Do not kill workers in the main or retained test project just to make a recording.

## Results from delivery optimization

- The [full optimized workload](./progress.md#optimized-delivery-verification) passed the delivery assertions with three workers, a kill/restart, zero duplicate pairs and complete cleanup. Starter took 26.692 s while Growth still received acceptances. Both campaigns settled; hard Redis ceilings held.
- The first supplemental HTTP test incorrectly treated all concurrently issued requests as one one-second window. The corrected fixture checked actual Redis scores: 58 successes over the batch, two global 429s, a rolling maximum of 50/s, and no additional receipts. The standalone expiry test inspects the written 24-hour decision deadline and simulates expiry by adjusting only a fixture record, not the server clock.

## Final audit rerun

20 backend unit tests, 16 isolated HTTP tests, six real-directory tests, the rate-observer test, and the real-storage provider, plan saturation and campaign fixtures passed. Both apps passed their production build, lint and strict TypeScript checks. The existing full workload remains the capacity evidence; the final audit reran only the existing test suites and bounded smoke checks. See [final results](./progress.md#final-submission-audit).

# System architecture and data flow

Relay runs a NestJS HTTP API and separate NestJS worker processes on Node.js, with MongoDB 8/Mongoose, Redis, BullMQ for CSV jobs, and a Next.js/React UI. Campaign messages and leases live in Mongo; Redis holds fair-turn and rate-limit state. The mock provider is an HTTP adapter in the API process. Compose runs a local single-member Mongo replica set, Redis, API, frontend, and three workers. No worker owns unique durable state.

```mermaid
flowchart LR
    UI[Next.js UI] -->|REST and SSE| API[NestJS API]
    CLI[API clients and load runner] -->|REST| API
    API -->|Tenant data, snapshot, control writes| M[(MongoDB)]
    API -->|Wake hints and rate admission| R[(Redis)]
    W[Separate worker process x3] -->|Rotate, rate hints, wake| R
    W -->|Import batches, target leases, reconcile| M
    W -->|HTTP send with persisted attempt key| P[Mock provider in API]
    P -->|Receipt and acceptance gate| M
    P -->|Shared rates| R
```

## Dependencies and module responsibilities

| Boundary | Implementation |
| --- | --- |
| HTTP | Controllers, DTO and upload validation, authentication and access guards, JSON errors and SSE. |
| Shared features | Identity, contacts/imports, templates, campaign state and retry policies used by API and workers. |
| Persistence and coordination | Mongo stores scoped data, cursors, leases and receipts; Redis coordinates rate windows and fair turns; BullMQ runs background imports. |
| Composition | Separate API and worker entry points share injected Nest modules. Only the API exposes HTTP. |

## Read/write flows

1. **Login/API access:** Verify credentials, resolve the active user or API key, then pass typed principal and a tenant-scoped repository context into the use case. Operator access uses separate explicit methods.
2. **CSV import:** Validate size/format, stage the CSV durably, then return an import ID. A BullMQ worker processes bounded batches and records idempotent row outcomes; the UI polls progress and report.
3. **Campaign launch:** Atomically change the draft to Scheduled or Running and pin an immutable template/target specification. At due time, materialise matching contact IDs in resumable batches, one message document per tenant/campaign/contact. Commit each batch and cursor with a conditional campaign write so cancellation cannot race in a new batch after freezing the target set. Tag membership edits during bounded materialisation are not a point-in-time snapshot; the exact target set is the materialised set at seal time (or at cancellation if earlier). No provider call before seal. Before seal, return `initializing: true` and counts for materialised rows to date; then fix `targeted` permanently.
4. **Dispatch:** Rotate over ready tenant lanes and atomically lease eligible messages. Use a stable logical message key and a distinct registered HTTP key per lease. The provider checks shared rate windows, then atomically commits the decision, control/consent checks, and any acceptance receipt before responding. After timeout, the worker reconciles from durable message state.
5. **Read model:** Mongo remains the source of truth. Campaign totals come from the message records in a consistent read; publish whole snapshots by SSE rather than adding deltas in the client. Operator metrics group by tenant over the same durable data. Redis hints are disposable and periodically rebuilt from Mongo.

See [database](./Database.md), [delivery engine](./Delivery_engin.md), [security](./Security.md) and [API](./Api.md) for invariants and interface details.

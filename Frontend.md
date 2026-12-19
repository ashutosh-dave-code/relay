# Frontend design

Relay is a responsive Next.js/React console using strict TypeScript. The workspace has role-specific navigation, and `/monitor` provides direct access to campaign monitoring. Local demo cards appear only when the API has demo mode enabled.

## Pages and workflows

| Screen | Main user task | Required states |
| --- | --- | --- |
| Login | Enter organisation slug, email, password | Pending, generic invalid login, session expired; visible labels and keyboard submit |
| Contacts | Filter by tag, view or edit contacts, opt out, upload CSV | Empty, paginated list, upload/processing progress, invalid/duplicate report with row reasons, retryable errors |
| Templates | Create/edit a plain-text template next to preview inputs and rendered output | Loading/saving, validation, missing-variable list, unsaved changes |
| Campaign list/editor | Create draft, choose template and tag targets, select now or schedule | Draft and status filters, disabled/hidden unauthorized actions, display timezone and send UTC, launch error/retry |
| Campaign detail | Monitor live counts and rate; launch/pause/resume/cancel as permitted | Preparing audience, all five buckets, targeted total, rate, last update, reconnecting/stale, org-paused banner; confirmation for irreversible cancel |
| Operator | See org, plan, queue depth, send rate, failure rate and send gate; pause/resume per org | Initial load, empty/error, refreshing, per-row pending and success/failure; avoid exposing contact data |
| API keys (Admin) | Create with allowed scopes, see metadata, revoke | Copy raw secret once, never persist it in browser storage, confirm revoke and reset transient display state |

## Layout and components

- Desktop: compact navigation sidebar, tenant/role context, constrained main content with task-focused page headings. Mobile: top bar with accessible navigation, single-column forms, stacked metric tiles, and responsive rows or scroll containers for dense tables.
- Reuse `AppShell`, `PageHeader`, `DataTable`, `StatusBadge`, `FormField`, `ErrorNotice`, `EmptyState`, `ConfirmDialog`, `ProgressBar`, and `MetricCard` only where behaviours actually repeat. Compose server-loaded lists with small client components for forms, dialogs and live events.
- Use semantic headings/tables/forms, visible focus, accessible modal focus management, keyboard navigation, text equivalents for status, polite announcements for state changes (not every live tick), and reduced motion. Test at approximately 360, 768, and 1440 px; do not hide destructive controls off-screen.

## Data and state

- Use typed API DTOs and parsed responses; same-origin auth via cookie per [Security](./Security.md). Never expose server secrets, raw provider errors, or unauthorized actions. A stale UI never grants access.
- Campaign detail subscribes to one SSE stream, replaces snapshots atomically, gracefully reconnects, falls back to progress fetch on transport failure, and closes on unmount. Distinguish lost connectivity from zero rate. Import progress polls with a bounded interval and stops on completion/error. Operator metrics can use modest polling; SSE is required for campaign progress, not operator pages.
- Disable duplicate submissions while pending; show actionable outcomes and re-read server state after mutations, especially when an HTTP response is lost. Format dates and rates for display, keep UTC on the wire.

## Implemented workspace

The workspace uses the existing same-origin Next.js rewrite to call `/api/v1`. Since the session cookie is scoped to API paths, the browser checks `/auth/me` after loading the page. The server remains responsible for tenancy and permissions; the navigation is not an authorization layer.

Keyword search filters the loaded page where the API has no keyword parameter. Contact tags and campaign statuses use their existing server-side filters. Dashboard totals describe the most recent 50 campaigns, not organisation-wide counts; activity is derived from campaign update timestamps. CSV progress resumes by import ID. The live chart uses the current browser session's SSE samples, with REST fallback while streaming reconnects.

The final production browser smoke verified the three demo roles, role-specific navigation, the signup form, direct monitor route and the main workspace screens. A separate deployed API smoke verified real signup, CSV reports and terminal SSE counts. See [final results](./progress.md#final-submission-audit) for what was exercised.

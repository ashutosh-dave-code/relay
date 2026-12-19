# Relay development rules

## Phase and sources

- Follow the scope of the current user-authorised phase. A documentation-only request does not authorise implementation, dependency installation, settings changes, or scaffold generation.
- Read the [source PDF](./Mern_Task_Ashutosh_Dave.pdf), [requirements](./Requirements.md), [delivery design](./Delivery_engin.md), and [progress tracker](./progress.md). Follow nested [backend rules](./backend/AGENTS.md) and [frontend rules](./frontend/AGENTS.md) in their respective directories. The assignment/user scope takes precedence over suggestions to add tools or telemetry.

## Permanent implementation standards

- Strict TypeScript in both apps. Treat HTTP, file, database and queue payloads as untrusted until parsed. Avoid `any`, unsafe casts and suppression of compiler errors. Preserve project ESM conventions and the existing package manager.
- Keep HTTP/controllers and persistence adapters separate from use cases and domain logic. Share typed contracts and establish one source for each invariant; prefer simple, cohesive modules to framework-independent abstractions with no use.
- Do not bypass tenant repository scopes, role checks, validation or the central HTTP error mapper. Never persist credentials or secrets in logs, examples or source.
- Persist intent before network calls. Use unique constraints, conditional transitions, bounded retries, shared rate limits and fenced execution. Think through retry, overlapping workers, lost replies, pause/cancel and opt-out for each delivery change.
- Reuse meaningful UI components. Keep all role workflows usable by keyboard and on narrow screens; make errors and loading states explicit. Do not substitute frontend authorization for server checks.
- Write concise JSDoc for important methods and targeted comments where complex business logic, security checks, or background processing needs explanation. Explain intent, invariants, failure handling, or why the order matters. Do not narrate obvious code or repeat what names and types already say. Keep comments accurate when behavior changes.
- Run relevant build/lint/test tasks once implementation is authorised. Always prove graded behavior with provider receipts and genuine multi-worker execution. Do not mark work verified without evidence or claim exactly-once without stating provider and retention assumptions.
- Update requirements/progress if decisions change; retain actual prompts and real corrections in [AI_LOG](./AI_LOG.md). Keep unrelated scaffolding, files and dependency versions unchanged unless required.

## API documentation and phase closeout

- For every created or modified endpoint, document its full URL (including base URL and version or an explicit unversioned path), HTTP method, required and optional headers, path/query parameters, and request body with a representative example. Mark fields that do not apply. Include success and error status codes and response examples that match the implementation and the assignment's error envelope. Use placeholders, not real credentials.
- At the end of each phase that creates or modifies an endpoint, update [Api.md](./Api.md) and the committed Postman collection together. Verify that collection URL variables, methods, headers, payloads, and saved examples match the documented contract. Do not present planned endpoints as runnable.
- At each phase closeout, report the modified files, the tests actually run and their results, checks not run or blocked, and remaining issues. Update [progress.md](./progress.md) with evidence and outstanding work, and [AI_LOG.md](./AI_LOG.md) with the actual prompt, substantive corrections, and verification results. For a docs-only phase, state that no runtime tests ran rather than carrying previous results forward as new evidence.

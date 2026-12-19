# Relay — submission handoff

## Run and sign in

- Application: [http://localhost:3000](http://localhost:3000). Direct monitor: [http://localhost:3000/monitor](http://localhost:3000/monitor).
- API: [http://localhost:3001/api/v1](http://localhost:3001/api/v1) (use the individual paths in [Api.md](./Api.md)); [readiness](http://localhost:3001/ready).
- This is a loopback HTTP demonstration. The main Compose project is `relay`; MongoDB and Redis are private and the worker has no host port. Do not apply deployment or cleanup commands to a `relay-load-*` project.

Copy [.env.example](./.env.example) to an ignored `.env` if it does not already exist. Generate separate local values for `JWT_SECRET`, `API_KEY_PEPPER` and `MOCK_PROVIDER_TOKEN`. Set `DEMO_MODE=true` explicitly for this demo and keep `AUTH_COOKIE_SECURE=false` only for loopback HTTP. In an HTTPS deployment use Secure cookies, an exact CORS origin, and demo mode off.

```powershell
docker compose -p relay up -d --build --scale worker=3 --wait
$env:RELAY_SEED_PASSWORD = node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))"
docker compose -p relay exec -T -e RELAY_SEED_PASSWORD api npm run seed
docker compose -p relay ps
```

| Demo role | Email | Published local-only password |
| --- | --- | --- |
| Admin | admin@relay.demo | `RelayAdmin@123` |
| Member | member@relay.demo | `RelayMember@123` |
| Platform Operator | operator@relay.demo | `RelayOperator@123` |

All three use slug `relay-demo`. Click a card to fill the form; click **Sign in** to authenticate. The legacy Starter/Growth seed and its load-runner inputs are unchanged. **Sign Up** creates a separate Starter organisation and a single admin. It cannot select a role, join a tenant, or take a reserved seed slug.

## Design and review

The browser talks to versioned NestJS APIs through the Next.js rewrite. HttpOnly JWT cookies and server-enforced tenant scopes protect the workspace. API and worker processes share modules but run separately. MongoDB stores targets, leases, receipts and import progress; BullMQ handles CSV imports. Redis coordinates fair tenant turns and atomic plan/provider admission. The mock provider persists acceptance before a delayed reply. See [README](./README.md), [Database](./Database.md), [delivery design](./Delivery_engin.md), [API](./Api.md) and [Postman](./Relay.postman_collection.json).

Durability and consent take precedence over peak throughput. A majority transaction fences cancellation, pausing, opt-out and overlapping workers, then commits the decision and any acceptance receipt. On timeout the worker checks the stable message before a fresh lease can use a distinct HTTP key. Terminal failures remain visible. Demo mode is deliberately unsafe for real data because its published operator credentials are globally privileged.

## Verification and limitations

The rebuilt main project reported seven healthy containers. Frontend and API readiness returned HTTP 200, and the historical container IDs were unchanged. Both production builds, lints and strict checks passed, as did 20 backend unit, 16 isolated HTTP, six real-directory, and the provider, rate and campaign fixtures. The production browser verified demo login, role-specific pages, the terminal delivery panel and logout. The deployed API verified signup, tenant isolation, CSRF, revocation, CSV/report, preview, campaign controls and live SSE. See [the final audit](./progress.md#final-submission-audit).

The optimized full run settled Growth in **24m 58.627s** (19,994 sent, six terminal failures), and Starter sent **100/100 in 26.692s** while Growth logged 163 overlapping acceptances. One of three workers was killed and restarted; no duplicate pairs or disposable resources remained. Growth averaged 13.34 sends/s, versus 3.29 sends/s in the previous completed full run. The [benchmark evidence](./progress.md#optimized-delivery-verification) preserves the historical timeout, failed fairness run, and corrected supplemental HTTP test. The main demo now runs the optimized source; see the [final audit](./progress.md#final-submission-audit).

For production, add email ownership verification and operational abuse controls for public signup, and enforce secret rotation, backups, retention and multi-node recovery. The Git branch has no tracked files yet; local environment/secrets, dependencies, builds, logs and dumps are ignored. Review the working tree before the first commit. Nothing was pushed to GitHub.

## Recording commands

Use the already deployed app. Run these from the repository root before recording; they only show the main stack and readiness:

```powershell
$docker = (Get-Command docker.exe -ErrorAction SilentlyContinue).Source
if (-not $docker) { $docker = "$env:ProgramFiles\Docker\Docker\resources\bin\docker.exe" }
& $docker compose -p relay ps
Invoke-RestMethod http://localhost:3001/ready
Start-Process 'http://localhost:3000/'
```

Only if the main project is stopped, start its existing images without rebuilding:

```powershell
& $docker compose -p relay up -d --scale worker=3 --wait
```

**Recording: complete, as confirmed by the user.** Attach its reviewer-accessible link at submission. The audit did not receive the file or verify its duration/content. The script below remains a walkthrough reference; no new recording or full benchmark is required for this audit.

## Five-minute recording script

| Time | Show and say |
| --- | --- |
| 0:00–0:40 | Open the dashboard and show the seven healthy main services. Explain that the API and workers are separate and that the provider is a simulator. Show the demo cards and sign in as Admin. |
| 0:40–1:35 | Create or import a tiny tagged contacts CSV with one invalid row, show progress and its report, then preview a template with a missing variable and a filled variable. |
| 1:35–2:45 | Launch a small tagged campaign. Show the SSE chart, the state-count invariant, and a pause/resume transition. Show a scheduled draft and cancel it. |
| 2:45–3:35 | Create a scoped key without recording its displayed secret, then revoke it. Sign in as Member and show the lack of admin launch/key actions. |
| 3:35–4:15 | Sign in as Platform Operator, show both plan limits and pause or resume only the demo organisation. |
| 4:15–5:00 | Show [actual benchmark evidence](./progress.md#optimized-delivery-verification) from the disposable project, including the mid-run restart and final provider results if available. Explain lease expiry, distinct retry keys and the stable logical message fence. State what remains unverified. |

## GitHub submission

Create an **empty** GitHub repository, public or with the reviewer invited. When you approve publication, run the following manually. The allowlist excludes the local environment, editor settings, build outputs, dependencies, dumps and recording files. Review the staged content before committing.

```powershell
git status -sb
git check-ignore -- .env backend/node_modules frontend/node_modules backend/dist frontend/.next dump/example.archive recordings/demo.mp4
git add -- .gitignore .env.example AGENTS.md README.md Api.md Architecture.md Database.md Delivery_engin.md Frontend.md Security.md Requirements.md plan.md testing.md progress.md AI_LOG.md SUBMISSION.md FINAL_CHECKLIST.md Mern_Task_Ashutosh_Dave.pdf Relay.postman_collection.json compose.yaml package.json backend frontend scripts
git diff --cached --stat
git diff --cached --check
```

After reviewing the staged files:

```powershell
git commit -m "Complete Relay assignment submission"
git branch -M main
$remote = Read-Host 'GitHub repository HTTPS URL'
git remote add origin $remote
git push -u origin main
git status -sb
```

Submit the repository URL and a separate reviewer-accessible recording link. Do not attach `.env`, a live API key, database files, or secret-bearing browser network traces.

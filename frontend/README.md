# Relay frontend

The Next.js workspace uses the real Relay API through the same-origin `/api/v1` rewrite. For the production-style local demo, use the [root Compose setup](../README.md#local-setup).

Run `npm ci`, `npm run build`, and `npm run lint` from this directory. If running `npm run dev` alongside Compose, choose a different port and add its exact origin to the API allowlist, or stop the dev server before checking the production URL. See the [frontend design](../Frontend.md) for navigation and live progress.

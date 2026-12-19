# Relay backend

The NestJS API and worker use separate entry points and share feature modules. Use the [root setup](../README.md#local-setup) for MongoDB, Redis, and three workers.

From this directory, use `npm ci`, `npm run build`, `npm run lint`, `npm test`, and `npm run test:e2e`. The real-directory suite requires a seeded disposable deployment; see [testing](../testing.md). Use the [API contract](../Api.md) for requests and the [delivery design](../Delivery_engin.md) for worker invariants.

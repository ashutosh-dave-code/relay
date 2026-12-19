// Copy only into the disposable test API container at /app/campaign-provider.fixture.mjs.
import { NestFactory } from '@nestjs/core';
import { ApiModule } from './dist/api.module.js';
import { configureHttp } from './dist/http/configure-http.js';
import { ProviderOutcomeSource } from './dist/mock-provider/provider-outcome.js';

const app = await NestFactory.create(ApiModule, { logger: false });
configureHttp(app, []);
app.enableShutdownHooks();
const seen = new Map();
app.get(ProviderOutcomeSource).pick = (key, text) => {
  if (text === 'fixture:slow') return 'delayed';
  if (text === 'fixture:fail') return 'failed';
  if (text === 'fixture:retry') {
    // Campaign keys append the current lease; sequence the fixture by logical message.
    const logicalKey = key.split('.')[0];
    const count = seen.get(logicalKey) ?? 0;
    seen.set(logicalKey, count + 1);
    if (count === 0) return 'throttled';
    if (count === 1) return 'failed';
  }
  return 'accepted';
};
await app.listen(3002, '0.0.0.0');

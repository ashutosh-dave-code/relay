// Run from /app in a disposable, built API container (real MongoDB and Redis).
import assert from 'node:assert/strict';
import { NestFactory } from '@nestjs/core';
import { Types } from 'mongoose';
import { CampaignPersistenceModule } from './dist/campaigns/campaign-persistence.module.js';
import { DispatchCoordinator } from './dist/campaigns/dispatch-coordinator.js';

const apps = await Promise.all(
  Array.from({ length: 3 }, () =>
    NestFactory.createApplicationContext(CampaignPersistenceModule, { logger: false }),
  ),
);
try {
  const coordinators = apps.map((app) => app.get(DispatchCoordinator));
  for (const [plan, limit] of [['starter', 10], ['growth', 30]]) {
    const org = new Types.ObjectId().toHexString();
    const admissions = await Promise.all(
      Array.from({ length: 45 }, (_, i) => coordinators[i % 3].permit(org, plan)),
    );
    assert.equal(admissions.filter(Boolean).length, limit, `${plan} must share one budget across clients`);
    console.log(`${plan}: exactly ${limit}/45 admitted across three real Redis clients`);
  }
} finally {
  await Promise.all(apps.map((app) => app.close()));
}

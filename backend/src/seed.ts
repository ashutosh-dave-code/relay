import { NestFactory } from '@nestjs/core';
import bcrypt from 'bcryptjs';
import { IdentityModule } from './identity/identity.module.js';
import { bcryptCost } from './identity/identity.service.js';
import { IdentityStore } from './identity/identity.store.js';
import { demoAccounts, demoEnabled, demoOrganisation } from './identity/demo-accounts.js';

const password = process.env.RELAY_SEED_PASSWORD;
if (
  !password ||
  Buffer.byteLength(password) < 12 ||
  Buffer.byteLength(password) > 72
) {
  throw new Error(
    'Set RELAY_SEED_PASSWORD to a local test password containing 12–72 UTF-8 bytes',
  );
}

const app = await NestFactory.createApplicationContext(IdentityModule);
try {
  const passwordHash = await bcrypt.hash(password, bcryptCost);
  await app.get(IdentityStore).seed(
    [
      {
        slug: 'starter-demo',
        name: 'Starter Demo',
        plan: 'starter',
        accounts: [
          { emailNormalized: 'admin@starter.example.test', role: 'org_admin' },
          {
            emailNormalized: 'member@starter.example.test',
            role: 'org_member',
          },
          {
            emailNormalized: 'operator@relay.example.test',
            role: 'platform_operator',
          },
        ],
      },
      {
        slug: 'growth-demo',
        name: 'Growth Demo',
        plan: 'growth',
        accounts: [
          { emailNormalized: 'admin@growth.example.test', role: 'org_admin' },
          { emailNormalized: 'member@growth.example.test', role: 'org_member' },
        ],
      },
    ],
    passwordHash,
  );
  console.log(
    'Seeded Starter and Growth demo organisations; existing accounts were not changed.',
  );
  if (demoEnabled()) {
    const accounts = await Promise.all(demoAccounts.map(async ({ email, password, role }) => ({
      emailNormalized: email, role, passwordHash: await bcrypt.hash(password, bcryptCost),
    })));
    await app.get(IdentityStore).seed([{ ...demoOrganisation, accounts }], passwordHash);
    console.log('Seeded the explicit Relay Demo organisation.');
  }
} finally {
  await app.close();
}

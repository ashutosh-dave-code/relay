import { randomBytes } from 'node:crypto';
import { Controller, Get, NotFoundException, UseGuards } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { ApiModule } from '../src/api.module.js';
import { configureHttp } from '../src/http/configure-http.js';
import type { Principal, Role, Scope } from '../src/identity/identity.js';
import {
  AccessGuard,
  IdentityGuard,
  RequireAccess,
} from '../src/identity/identity.guards.js';
import { IdentityModule } from '../src/identity/identity.module.js';
import { IdentityStore } from '../src/identity/identity.store.js';
import { InfrastructureConnections } from '../src/infrastructure/connections.js';
import { RuntimeConfig } from '../src/infrastructure/runtime-config.js';

// Exercise the reusable role/scope guard without exposing a fake delivery API in production.
@Controller('test-dispatch')
@UseGuards(IdentityGuard, AccessGuard)
class PolicyFixture {
  @Get()
  @RequireAccess({ roles: ['org_admin'], scope: 'campaigns:send' })
  sendScope() {
    return { allowed: true };
  }

  @Get('operator')
  @RequireAccess({ roles: ['platform_operator'] })
  operator() {
    return { allowed: true };
  }
}

interface StoredKey {
  publicKeyId: string;
  keyDigest: string;
  label: string;
  scopes: Scope[];
  _id: Types.ObjectId;
  organisationId: Types.ObjectId;
  revokedAt: Date | null;
}

describe('Identity HTTP boundaries', () => {
  let app: INestApplication<App>;
  const origin = 'http://localhost:3000';
  const starter = {
    _id: new Types.ObjectId(),
    slug: 'starter',
    name: 'Starter',
    plan: 'starter',
  };
  const growth = {
    _id: new Types.ObjectId(),
    slug: 'growth',
    name: 'Growth',
    plan: 'growth',
  };
  const accounts: {
    _id: Types.ObjectId;
    organisationId: Types.ObjectId;
    role: Role;
    emailNormalized: string;
    active: boolean;
  }[] = [
    {
      _id: new Types.ObjectId(),
      organisationId: starter._id,
      role: 'org_admin',
      emailNormalized: 'admin@relay.example.test',
      active: true,
    },
    {
      _id: new Types.ObjectId(),
      organisationId: starter._id,
      role: 'org_member',
      emailNormalized: 'member@relay.example.test',
      active: true,
    },
    {
      _id: new Types.ObjectId(),
      organisationId: growth._id,
      role: 'org_admin',
      emailNormalized: 'admin@relay.example.test',
      active: true,
    },
    {
      _id: new Types.ObjectId(),
      organisationId: growth._id,
      role: 'platform_operator',
      emailNormalized: 'operator@relay.example.test',
      active: true,
    },
  ];
  const password = randomBytes(18).toString('hex');
  const keys: StoredKey[] = [];
  let passwordHash: string;
  let admission = 1;
  const register = vi.fn((input: Parameters<IdentityStore['register']>[0]) => ({
    organisation: { _id: new Types.ObjectId(), slug: input.slug, name: input.name, plan: 'starter' },
    user: { _id: new Types.ObjectId(), role: 'org_admin' },
  }));

  it('publishes only the three demo roles, and only in explicit demo mode', async () => {
    vi.stubEnv('DEMO_MODE', 'false');
    await request(app.getHttpServer()).get('/api/v1/auth/demo').expect(200, { data: [] });
    vi.stubEnv('DEMO_MODE', 'true');
    try {
      const response = await request(app.getHttpServer()).get('/api/v1/auth/demo').expect(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body.data).toHaveLength(3);
      expect(response.body.data.map((account: { role: string }) => account.role)).toEqual(['org_admin', 'org_member', 'platform_operator']);
    } finally {
      vi.stubEnv('DEMO_MODE', 'false');
    }
  });

  it('guards registration and returns a Starter admin cookie with no bearer token', async () => {
    const input = { organisationSlug: 'public-audit', organisationName: 'Public Audit', email: 'new@example.test', password };
    const signup = () => request(app.getHttpServer()).post('/api/v1/auth/register');
    await signup().set('Origin', 'https://foreign.invalid').send(input).expect(403);
    await signup().set('Origin', origin).send({ ...input, role: 'platform_operator' }).expect(400);
    await signup().set('Origin', origin).send({ ...input, organisationSlug: 'starter-demo' }).expect(409);
    admission = 0;
    try {
      await signup().set('Origin', origin).send(input).expect('Retry-After', '60').expect(429);
    } finally {
      admission = 1;
    }
    const created = await signup().set('Origin', origin).send(input).expect(201);
    expect(created.body.data).toMatchObject({ role: 'org_admin', organisation: { slug: input.organisationSlug, plan: 'starter', messagesPerSecond: 10 } });
    expect(created.body.data).not.toHaveProperty('token');
    expect(String(created.headers['set-cookie'])).toMatch(/Path=\/api\/v1.*HttpOnly.*Secure/);
    const submitted = register.mock.calls[0]?.[0];
    expect(submitted?.passwordHash && await bcrypt.compare(password, submitted.passwordHash)).toBe(true);
  }, 20_000);

  beforeAll(async () => {
    vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
    vi.stubEnv('API_KEY_PEPPER', randomBytes(32).toString('hex'));
    vi.stubEnv('CORS_ORIGINS', origin);
    vi.stubEnv('AUTH_COOKIE_SECURE', 'true');
    passwordHash = await bcrypt.hash(password, 4);
    const testing = await Test.createTestingModule({
      imports: [ApiModule, IdentityModule],
      controllers: [PolicyFixture],
    })
      .overrideProvider(RuntimeConfig)
      .useValue({})
      .overrideProvider(InfrastructureConnections)
      .useValue({ redis: { eval: () => Promise.resolve(admission) } })
      .overrideProvider(IdentityStore)
      .useValue({
        register,
        organisationBySlug: (slug: string) =>
          [starter, growth].find((org) => org.slug === slug),
        organisationById: (id: Types.ObjectId) =>
          [starter, growth].find((org) => org._id.equals(id)),
        loginUser: (id: Types.ObjectId, email: string) => {
          const user = accounts.find(
            (account) =>
              account.organisationId.equals(id) &&
              account.emailNormalized === email &&
              account.active,
          );
          return user ? { ...user, passwordHash } : null;
        },
        activeUser: (id: string) =>
          accounts.find((account) => account._id.equals(id) && account.active),
        activeKey: (publicKeyId: string) =>
          keys.find((key) => key.publicKeyId === publicKeyId && !key.revokedAt),
        addKey: (
          principal: Principal,
          input: Pick<
            StoredKey,
            'publicKeyId' | 'keyDigest' | 'label' | 'scopes'
          >,
        ) => {
          const key = {
            ...input,
            _id: new Types.ObjectId(),
            organisationId: principal.organisationId,
            revokedAt: null,
          };
          keys.push(key);
          return {
            id: key._id.toHexString(),
            label: key.label,
            scopes: key.scopes,
          };
        },
        requireKey: (principal: Principal, id: string) => {
          const key = keys.find(
            (item) =>
              item.organisationId.equals(principal.organisationId) &&
              item._id.equals(id),
          );
          if (!key) throw new NotFoundException();
          return key;
        },
        revokeKey: (principal: Principal, id: string) => {
          const key = keys.find(
            (item) =>
              item.organisationId.equals(principal.organisationId) &&
              item._id.equals(id),
          );
          if (key && !key.revokedAt) key.revokedAt = new Date();
        },
      })
      .compile();
    app = testing.createNestApplication();
    configureHttp(app, [origin]);
    await app.init();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
  });

  const http = () => request(app.getHttpServer());
  async function bearer(
    organisationSlug: string,
    account = 'admin',
  ): Promise<string> {
    const response = await http()
      .post('/api/v1/auth/login')
      .send({
        organisationSlug,
        email: `${account}@relay.example.test`,
        password,
        mode: 'bearer',
      })
      .expect(200);
    const token: unknown = response.body.data.token;
    if (typeof token !== 'string') throw new Error('JWT was not returned');
    return `Bearer ${token}`;
  }

  it('logs in by org/email, exposes the correct plan, and sends safe errors for bad credentials', async () => {
    const jwt = await bearer('starter');
    const me = await http()
      .get('/api/v1/auth/me')
      .set('Authorization', jwt)
      .expect(200)
      .expect('x-content-type-options', 'nosniff');
    expect(me.body.data.organisation.messagesPerSecond).toBe(10);
    await http()
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer invalid')
      .expect(401, {
        error: { code: 'UNAUTHORIZED', message: 'Unauthorized' },
      });
    await http()
      .post('/api/v1/auth/login')
      .send({
        organisationSlug: 'starter',
        email: 'admin@relay.example.test',
        password: randomBytes(16).toString('hex'),
        mode: 'bearer',
      })
      .expect(401);
    await http()
      .post('/api/v1/auth/login')
      .send({
        organisationSlug: 'growth',
        email: 'admin@relay.example.test',
        password,
        mode: null,
      })
      .expect(400);
  });

  it('sets an HttpOnly JWT cookie and rejects unsafe cookie requests from a foreign origin', async () => {
    const agent = request.agent(app.getHttpServer());
    const login = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .send({
        organisationSlug: 'starter',
        email: 'admin@relay.example.test',
        password,
      })
      .expect(200);
    expect(login.body.data).not.toHaveProperty('token');
    const headers: unknown = login.headers['set-cookie'];
    expect(headers).toEqual([
      expect.stringMatching(/relay_access=.*HttpOnly.*Secure.*SameSite=Lax/),
    ]);
    const [cookie] = Array.isArray(headers) ? headers : [];
    if (typeof cookie !== 'string') throw new Error('Cookie not returned');
    await http()
      .post('/api/v1/api-keys')
      .set('Origin', 'https://example.invalid')
      .set('Cookie', cookie.split(';')[0])
      .send({ label: 'deny', scopes: ['contacts:read'] })
      .expect(403);
    await agent.post('/api/v1/auth/logout').set('Origin', origin).expect(204);
  });

  it('enforces role boundaries and reloads the role on each request', async () => {
    const member = await bearer('starter', 'member');
    const operator = await bearer('growth', 'operator');
    await http()
      .get('/api/v1/test-dispatch')
      .set('Authorization', member)
      .expect(403);
    await http()
      .get('/api/v1/test-dispatch/operator')
      .set('Authorization', operator)
      .expect(200);
    await http()
      .get('/api/v1/api-keys')
      .set('Authorization', operator)
      .expect(403);
    await http()
      .post('/api/v1/api-keys')
      .set('Authorization', member)
      .send({ label: 'denied', scopes: ['campaigns:send'] })
      .expect(403);
    const admin = await bearer('growth');
    const account = accounts[2];
    account.role = 'org_member';
    try {
      await http()
        .get('/api/v1/test-dispatch')
        .set('Authorization', admin)
        .expect(403);
    } finally {
      account.role = 'org_admin';
    }
  });

  it('protects scoped keys, hides foreign resources, and revokes immediately', async () => {
    const admin = await bearer('starter');
    const other = await bearer('growth');
    const member = await bearer('starter', 'member');
    await http()
      .post('/api/v1/api-keys')
      .set('Authorization', admin)
      .send({ label: 'invalid scope', scopes: ['operator:all'] })
      .expect(400);
    const created = await http()
      .post('/api/v1/api-keys')
      .set('Authorization', admin)
      .send({ label: 'send fixture', scopes: ['campaigns:send'] })
      .expect(201)
      .expect('cache-control', 'no-store');
    const id: unknown = created.body.data.id;
    const secret: unknown = created.body.data.secret;
    if (typeof id !== 'string' || typeof secret !== 'string')
      throw new Error('Key was not issued');
    expect(keys.at(-1)?.keyDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(keys.at(-1)).not.toHaveProperty('secret');
    const readOnly = await http()
      .post('/api/v1/api-keys')
      .set('Authorization', admin)
      .send({ label: 'read fixture', scopes: ['contacts:read'] })
      .expect(201);
    const readKey: unknown = readOnly.body.data.secret;
    if (typeof readKey !== 'string') throw new Error('Read key was not issued');
    const foreignKey = await http()
      .post('/api/v1/api-keys')
      .set('Authorization', other)
      .send({ label: 'foreign fixture', scopes: ['campaigns:send'] })
      .expect(201);
    const foreignSecret: unknown = foreignKey.body.data.secret;
    if (typeof foreignSecret !== 'string')
      throw new Error('Foreign key was not issued');
    await http()
      .delete(`/api/v1/api-keys/${id}`)
      .set('X-API-Key', foreignSecret)
      .expect(404);
    await http()
      .get('/api/v1/test-dispatch')
      .set('X-API-Key', readKey)
      .expect(403);
    await http()
      .get('/api/v1/test-dispatch')
      .set('X-API-Key', secret)
      .expect(200);
    await http()
      .get('/api/v1/test-dispatch')
      .set('X-API-Key', secret)
      .set('Authorization', admin)
      .expect(401);
    await http()
      .delete(`/api/v1/api-keys/${id}`)
      .set('Authorization', other)
      .expect(404);
    await http()
      .delete(`/api/v1/api-keys/${id}`)
      .set('Authorization', member)
      .expect(403);
    await http()
      .delete(`/api/v1/api-keys/${id}`)
      .set('X-API-Key', secret)
      .expect(403);
    await http()
      .delete(`/api/v1/api-keys/${id}`)
      .set('Authorization', admin)
      .expect(204);
    await http()
      .get('/api/v1/test-dispatch')
      .set('X-API-Key', secret)
      .expect(401);
  });
});

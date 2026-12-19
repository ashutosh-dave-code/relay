import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { ApiModule } from '../src/api.module.js';
import { CampaignStore } from '../src/campaigns/campaign.store.js';
import { DeliveryStore } from '../src/campaigns/delivery.store.js';
import { OperatorMetricsStore } from '../src/campaigns/operator-metrics.store.js';
import { configureHttp } from '../src/http/configure-http.js';
import type { Principal, Role } from '../src/identity/identity.js';
import { IdentityService } from '../src/identity/identity.service.js';
import { InfrastructureConnections } from '../src/infrastructure/connections.js';
import { RuntimeConfig } from '../src/infrastructure/runtime-config.js';

describe('Phase 6 HTTP (isolated in-memory fixtures)', () => {
  const frontendOrigin = 'http://localhost:3000';
  const org = new Types.ObjectId();
  const otherOrg = new Types.ObjectId();
  const userId = new Types.ObjectId();
  const campaign = new Types.ObjectId();
  const events = `/api/v1/campaigns/${campaign.toHexString()}/events`;
  const operator = '/api/v1/operator/organisations';
  const paused = new Map<string, boolean>();
  let keyActive = true;
  let sent = 1;
  let app: INestApplication<App>;
  let root: string;
  const snapshot = () => ({
    campaignId: campaign.toHexString(),
    status: 'Running',
    organisationSendingPaused: false,
    initializing: false,
    targeted: 5,
    queued: 3 - sent,
    sent,
    retrying: 1,
    failed: 0,
    skipped: 1,
    sendRate: sent / 10,
    averageSendRate: null,
    measuredAt: new Date(),
  });

  beforeAll(async () => {
    vi.stubEnv('CORS_ORIGINS', frontendOrigin);
    const roles = new Map<string, Role>([
      ['member', 'org_member'],
      ['foreign', 'org_admin'],
      ['operator', 'platform_operator'],
    ]);
    const testing = await Test.createTestingModule({ imports: [ApiModule] })
      .overrideProvider(RuntimeConfig)
      .useValue({})
      .overrideProvider(InfrastructureConnections)
      .useValue({})
      .overrideProvider(IdentityService)
      .useValue({
        assertTrustedOrigin: (origin: string | undefined) =>
          IdentityService.prototype.assertTrustedOrigin(origin),
        authenticateJwt: (token: string): Principal => {
          const role = roles.get(token);
          if (!role) throw new UnauthorizedException();
          return {
            kind: 'user',
            userId,
            role,
            organisationId: token === 'foreign' ? otherOrg : org,
          };
        },
        authenticateKey: (key: string): Principal => {
          if (!keyActive) throw new UnauthorizedException();
          return {
            kind: 'api_key',
            keyId: userId,
            organisationId: org,
            scopes: key === 'read' ? ['campaigns:read'] : ['campaigns:send'],
          };
        },
      })
      .overrideProvider(CampaignStore)
      .useValue({
        require: (actor: Principal, id: Types.ObjectId) => {
          if (!actor.organisationId.equals(org) || !id.equals(campaign))
            throw new NotFoundException();
          return snapshot();
        },
        progress: async () => snapshot(),
      })
      .overrideProvider(OperatorMetricsStore)
      .useValue({
        list: (limit: number) => ({
          data: [org, otherOrg].slice(0, limit).map((id) => ({
            organisationId: id.toHexString(),
            sendingPaused: paused.get(id.toHexString()) ?? false,
          })),
          page: { nextCursor: null },
        }),
      })
      .overrideProvider(DeliveryStore)
      .useValue({
        setOrganisationPause: (id: Types.ObjectId, value: boolean) => {
          if (!org.equals(id) && !otherOrg.equals(id))
            throw new NotFoundException();
          paused.set(id.toHexString(), value);
          return { organisationId: id.toHexString(), sendingPaused: value };
        },
      })
      .compile();
    app = testing.createNestApplication();
    configureHttp(app, [frontendOrigin]);
    await app.listen(0, '127.0.0.1');
    root = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });
  const http = () => request(app.getHttpServer());

  it('returns standard JSON errors for absent credentials, foreign campaign IDs, and missing scope', async () => {
    await http()
      .get(events)
      .expect(401, {
        error: { code: 'UNAUTHORIZED', message: 'Unauthorized' },
      });
    await http().get(events).set('Authorization', 'Bearer foreign').expect(404);
    await http().get(events).set('X-API-Key', 'send-only').expect(403);
    await http()
      .get(events)
      .set('X-API-Key', 'read')
      .set('Authorization', 'Bearer member')
      .expect(401);
    await http()
      .get(`${events}?token=fake`)
      .set('Authorization', 'Bearer member')
      .expect(400);
  });

  it('rejects untrusted browser origins before opening an authenticated stream', async () => {
    await http()
      .get(events)
      .set('Cookie', 'relay_access=member')
      .set('Origin', 'https://foreign.invalid')
      .expect(403, { error: { code: 'FORBIDDEN', message: 'Forbidden' } });
  });

  async function connect(
    headers: Record<string, string>,
    abort: AbortController,
  ) {
    const result = await fetch(root + events, {
      headers,
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]),
    });
    expect(result.status).toBe(200);
    expect(result.headers.get('content-type')).toContain('text/event-stream');
    expect(result.headers.get('cache-control')).toContain('no-store');
    const reader = result.body?.getReader();
    if (!reader) throw new Error('Missing event stream');
    return reader;
  }

  async function readFrame(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    type: string,
  ) {
    const decoder = new TextDecoder();
    let buffer = '';
    do {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`Stream ended before ${type}`);
      buffer += decoder.decode(chunk.value, { stream: true });
    } while (
      !buffer
        .split('\n\n')
        .slice(0, -1)
        .some((frame) => frame.startsWith(`event: ${type}\n`))
    );
    return buffer;
  }

  it('reconnects with a fresh full snapshot using the HttpOnly-cookie credential path', async () => {
    const first = new AbortController();
    try {
      const frame = await readFrame(
        await connect({ Cookie: 'relay_access=member', Origin: frontendOrigin }, first),
        'progress',
      );
      expect(frame).toContain('retry: 3000');
      expect(frame).toContain('"sent":1');
    } finally {
      first.abort();
    }
    const reconnect = new AbortController();
    try {
      // Wait for the topic's freshness window, regardless of when the previous socket closes.
      sent = 2;
      const reader = await connect(
        { Cookie: 'relay_access=member', 'Last-Event-ID': 'old' },
        reconnect,
      );
      let frame = await readFrame(reader, 'progress');
      if (!frame.includes('"sent":2'))
        frame = await readFrame(reader, 'progress');
      expect(frame).toContain(
        '"targeted":5,"queued":1,"sent":2,"retrying":1,"failed":0,"skipped":1',
      );
    } finally {
      reconnect.abort();
    }
  }, 12_000);

  it('ends a scoped stream before emitting another protected snapshot after key revocation', async () => {
    const abort = new AbortController();
    try {
      const reader = await connect({ 'X-API-Key': 'read' }, abort);
      await readFrame(reader, 'progress');
      keyActive = false;
      const error = await readFrame(reader, 'stream-error');
      expect(error).toContain(
        '{"error":{"code":"UNAUTHORIZED","message":"Unauthorized"}}',
      );
      expect(error).not.toContain('event: progress');
      expect((await reader.read()).done).toBe(true);
      await http().get(events).set('X-API-Key', 'read').expect(401);
    } finally {
      keyActive = true;
      abort.abort();
    }
  }, 12_000);

  it('requires the operator JWT and changes only the named organisation', async () => {
    await http().get(operator).expect(401);
    await http()
      .get(operator)
      .set('Authorization', 'Bearer member')
      .expect(403);
    await http().get(operator).set('X-API-Key', 'read').expect(403);
    const jwt = 'Bearer operator';
    await http()
      .get(`${operator}?limit=101`)
      .set('Authorization', jwt)
      .expect(400);
    const id = org.toHexString();
    await http()
      .post(`${operator}/${id}/pause`)
      .set('Authorization', jwt)
      .expect(200, { data: { organisationId: id, sendingPaused: true } });
    await http()
      .get(operator)
      .set('Authorization', jwt)
      .expect(200, {
        data: [
          { organisationId: id, sendingPaused: true },
          { organisationId: otherOrg.toHexString(), sendingPaused: false },
        ],
        page: { nextCursor: null },
      });
    await http()
      .post(`${operator}/${id}/resume`)
      .set('Authorization', jwt)
      .expect(200, { data: { organisationId: id, sendingPaused: false } });
  });
});

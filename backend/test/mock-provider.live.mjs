// Pipe into node --input-type=module - from /app in a disposable, built API container.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { NestFactory } from '@nestjs/core';
import { Types } from 'mongoose';
import { ApiModule } from './dist/api.module.js';
import { configureHttp } from './dist/http/configure-http.js';
import { InfrastructureConnections } from './dist/infrastructure/connections.js';
import { MockProviderStore } from './dist/mock-provider/mock-provider.store.js';
import { ProviderIngress } from './dist/mock-provider/provider-ingress.js';
import { ProviderOutcomeSource } from './dist/mock-provider/provider-outcome.js';

const token = process.env.MOCK_PROVIDER_TOKEN;
assert.ok(
  token,
  'Use a disposable Compose project with an internal provider token',
);
const apps = [];
const bases = [];
const outcomes = [];
const organisationId = new Types.ObjectId();
const otherOrganisation = new Types.ObjectId();
const campaignId = new Types.ObjectId();
const message = { to: 'test@example.test', body: 'Test message' };

async function fetchProvider(index, path, options = {}) {
  const { key, body, signal, auth = token, extraHeaders } = options;
  const headers = {
    ...(auth && { Authorization: `Bearer ${auth}` }),
    ...(key && { 'Idempotency-Key': key }),
    ...(body && { 'Content-Type': 'application/json' }),
    ...extraHeaders,
  };
  const response = await fetch(`${bases[index]}/mock-provider/${path}`, {
    method: path === 'send' ? 'POST' : 'GET',
    headers,
    body: body && JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(16000),
  });
  return {
    status: response.status,
    body: await response.json(),
    headers: response.headers,
  };
}

const send = (index, key, overrides = {}) =>
  fetchProvider(index, 'send', { key, body: message, ...overrides });
async function stats() {
  const result = await fetchProvider(0, 'stats');
  assert.equal(result.status, 200);
  return result.body.data;
}

try {
  for (let i = 0; i < 2; i++) {
    const app = await NestFactory.create(ApiModule, { logger: false });
    configureHttp(app, []);
    apps.push(app);
    // Override only these test applications' injected sources. The running API
    // retains the normal random source; no runtime override exists over HTTP.
    const source = app.get(ProviderOutcomeSource);
    outcomes.push(source);
    source.pick = () => 'accepted';
    await app.listen(0, '127.0.0.1');
    bases.push(await app.getUrl());
  }
  const store = apps[0].get(MockProviderStore);
  const infra = apps[0].get(InfrastructureConnections);
  const register = async (
    contactId = new Types.ObjectId(),
    org = organisationId,
  ) => {
    const key = randomUUID();
    await store.register({
      ...message,
      idempotencyKey: key,
      organisationId: org,
      campaignId,
      contactId,
    });
    return key;
  };
  const accepted = { data: { accepted: true } };
  assert.deepEqual(await stats(), {
    totalDelivered: 0,
    deliveredPerOrganisation: {},
    duplicateContactCampaigns: 0,
  });

  // The server-only registered context is authoritative regardless of spoofed headers.
  const sharedContact = new Types.ObjectId();
  const firstKey = await register(sharedContact);
  assert.equal(
    (await send(0, firstKey, { auth: 'not-the-provider-token' })).status,
    401,
  );
  assert.equal(
    (await fetchProvider(0, 'stats', { auth: 'not-the-provider-token' }))
      .status,
    401,
  );
  assert.equal(
    (await send(0, undefined)).body.error.code,
    'INVALID_IDEMPOTENCY_KEY',
  );
  assert.equal(
    (
      await send(0, randomUUID(), {
        extraHeaders: { 'X-Organisation-Id': organisationId.toHexString() },
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await send(0, firstKey, {
        body: { ...message, organisationId: otherOrganisation.toHexString() },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await send(0, firstKey, {
        body: { ...message, to: 'different@example.test' },
      })
    ).status,
    409,
  );
  await assert.rejects(
    store.register({
      ...message,
      idempotencyKey: firstKey,
      organisationId: otherOrganisation,
      campaignId,
      contactId: sharedContact,
    }),
    (error) => error.getStatus() === 409,
  );
  const logicalKey = `campaign-${String(campaignId)}-${String(sharedContact)}`;
  const managedKey = `${logicalKey}.${randomUUID()}`;
  await store.register({
    ...message,
    idempotencyKey: managedKey,
    messageKey: logicalKey,
    messageId: new Types.ObjectId(),
    organisationId,
    campaignId,
    contactId: sharedContact,
  });
  const wrongLease = await send(0, managedKey, {
    extraHeaders: { 'X-Relay-Dispatch-Token': randomUUID() },
  });
  assert.equal(wrongLease.status, 409);
  assert.equal(wrongLease.body.error.code, 'DELIVERY_STALE');

  const concurrent = await Promise.all(
    Array.from({ length: 18 }, (_, i) =>
      send(i % 2, firstKey, {
        extraHeaders: { 'X-Organisation-Id': otherOrganisation.toHexString() },
      }),
    ),
  );
  for (const response of concurrent) {
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, accepted);
  }
  assert.deepEqual(await stats(), {
    totalDelivered: 1,
    deliveredPerOrganisation: { [organisationId.toHexString()]: 1 },
    duplicateContactCampaigns: 0,
  });
  console.log(
    '18 concurrent sends across two API instances: one receipt; spoofed metadata rejected or ignored',
  );

  const retryContact = new Types.ObjectId();
  const throttleKey = await register(retryContact, otherOrganisation);
  const failureKey = await register(retryContact, otherOrganisation);
  const acceptanceKey = await register(retryContact, otherOrganisation);
  outcomes[0].pick = () => 'throttled';
  const throttled = await send(0, throttleKey);
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get('Retry-After'), '2');
  assert.equal(throttled.body.error.code, 'PROVIDER_THROTTLED');
  outcomes[0].pick = () => 'failed';
  const failed = await send(0, failureKey);
  assert.equal(failed.status, 500);
  assert.deepEqual(failed.body, {
    error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
  });
  assert.equal((await stats()).totalDelivered, 1);
  outcomes[0].pick = () => 'accepted';
  const throttleReplay = await send(1, throttleKey);
  assert.equal(throttleReplay.status, 429);
  assert.equal(throttleReplay.headers.get('Retry-After'), '2');
  assert.deepEqual(throttleReplay.body, throttled.body);
  const failedReplay = await send(1, failureKey);
  assert.equal(failedReplay.status, 500);
  assert.deepEqual(failedReplay.body, failed.body);
  assert.deepEqual((await send(0, acceptanceKey)).body, accepted);
  assert.equal(
    (await stats()).deliveredPerOrganisation[otherOrganisation.toHexString()],
    1,
  );
  console.log(
    '429 (Retry-After: 2) and 500 replay across API instances; a separate retry key can accept',
  );

  const racedFailureKey = await register();
  outcomes[0].pick = () => 'failed';
  outcomes[1].pick = () => 'throttled';
  const raceStarted = Date.now();
  const raced = await Promise.all(
    Array.from({ length: 8 }, (_, i) => send(i % 2, racedFailureKey)),
  );
  assert.ok(raced[0].status === 429 || raced[0].status === 500);
  for (const result of raced) {
    assert.equal(result.status, raced[0].status);
    assert.deepEqual(result.body, raced[0].body);
  }
  const failureDecision = await infra.mongo.db
    .collection('providerAttempts')
    .findOne({ _id: racedFailureKey });
  const failureWindow = failureDecision.replayUntil.getTime() - 86_400_000;
  assert.ok(failureWindow >= raceStarted && failureWindow <= Date.now());
  assert.equal((await stats()).totalDelivered, 2);
  outcomes[1].pick = () => 'accepted';
  console.log(
    'Concurrent distinct simulations for one key returned one durable failure outcome',
  );

  const slowKey = await register();
  const actualDelayKey = await register();
  outcomes[0].pick = () => 'delayed';
  const abort = new AbortController();
  let settled = false;
  const timed = send(0, slowKey, { signal: abort.signal }).finally(() => {
    settled = true;
  });
  const timedRejected = assert.rejects(timed, { name: 'AbortError' });
  for (let i = 0; i < 50 && (await stats()).totalDelivered < 3; i++)
    await wait(40);
  assert.equal((await stats()).totalDelivered, 3);
  assert.equal(settled, false, 'acceptance must exist while HTTP is delayed');
  abort.abort();
  await timedRejected;
  const replayStart = performance.now();
  assert.deepEqual((await send(1, slowKey)).body, accepted);
  assert.ok(
    performance.now() - replayStart < 4000,
    'replay must not repeat simulated delay',
  );
  assert.equal((await stats()).totalDelivered, 3);
  const delayStart = performance.now();
  assert.deepEqual((await send(0, actualDelayKey)).body, accepted);
  assert.ok(
    performance.now() - delayStart >= 9990,
    'initial delayed response must wait 10 seconds',
  );
  outcomes[0].pick = () => 'accepted';
  console.log(
    'Accepted before timeout; retry replayed the result without a duplicate; initial delay measured at least 10 s',
  );

  const receiptDb = infra.mongo.db.collection('providerReceipts');
  const original = await receiptDb.findOne({ attemptKey: firstKey });
  assert.ok(original);
  const registered = await infra.mongo.db
    .collection('providerAttempts')
    .findOne({ _id: firstKey });
  assert.equal(registered.replayUntil - original.acceptedAt, 86400000);
  // Simulate time passing without changing production clocks or waiting a day.
  await infra.mongo.db
    .collection('providerAttempts')
    .updateOne({ _id: firstKey }, { $set: { replayUntil: new Date(0) } });
  assert.equal((await send(0, firstKey)).status, 200);
  assert.equal(await receiptDb.countDocuments({ attemptKey: firstKey }), 2);
  const otherKey = await register(sharedContact);
  assert.equal((await send(1, otherKey)).status, 200);
  assert.equal((await stats()).duplicateContactCampaigns, 1);
  await infra.mongo.db
    .collection('providerAttempts')
    .updateOne(
      { _id: racedFailureKey },
      { $set: { replayUntil: new Date(0) } },
    );
  assert.equal((await send(0, racedFailureKey)).status, 200);
  assert.equal(
    await receiptDb.countDocuments({ attemptKey: racedFailureKey }),
    1,
  );
  console.log(
    '24-hour window verified; historical receipts retained; duplicate campaign/contact group counted once',
  );

  await wait(1100);
  const ingresses = apps.map((app) => app.get(ProviderIngress));
  const reservations = await Promise.all(
    Array.from({ length: 60 }, (_, i) => ingresses[i % 2].admit()),
  );
  assert.equal(reservations.filter(Boolean).length, 50);
  const limited = await send(0, firstKey);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '2');
  assert.equal(limited.body.error.code, 'PROVIDER_RATE_LIMITED');
  const secondLimited = await send(1, otherKey);
  assert.equal(secondLimited.body.error.code, 'PROVIDER_RATE_LIMITED');
  await wait(1100);
  const beforeBurst = await stats();
  const permitTimes = [];
  const observer = await infra.redis.monitor();
  observer.on('monitor', (_time, [command, key, score], _source, database) => {
    if (
      Number(database) === Number(infra.redis.options.db) &&
      command.toUpperCase() === 'ZADD' &&
      key === 'relay:mock-provider:ingress'
    ) {
      permitTimes.push(Number(score));
    }
  });
  let allowed;
  let peak = 0;
  try {
    const burst = await Promise.all(
      Array.from({ length: 60 }, (_, i) => send(i % 2, firstKey)),
    );
    allowed = burst.filter((response) => response.status === 200).length;
    const denied = burst.filter(
      (response) => response.body.error?.code === 'PROVIDER_RATE_LIMITED',
    ).length;
    assert.equal(allowed + denied, burst.length);
    assert.ok(denied > 0, 'The live HTTP burst must fill the same shared limit');
    for (let i = 0; i < 40 && permitTimes.length < allowed; i++) await wait(50);
    assert.equal(permitTimes.length, allowed);
    // HTTP can span more than one second even if promises were issued together.
    // Assert against Redis' actual permit clock, not the entire HTTP batch size.
    let first = 0;
    for (const [last, timestamp] of permitTimes.entries()) {
      while (permitTimes[first] <= timestamp - 1_000_000) first++;
      peak = Math.max(peak, last - first + 1);
    }
    assert.equal(peak, 50);
  } finally {
    observer.disconnect();
  }
  assert.deepEqual(await stats(), beforeBurst);
  console.log(
    `Real Redis: 50/60 direct admissions; HTTP had ${allowed} successes, ${60 - allowed} global 429s, a rolling peak of ${peak}/s, and no additional receipts`,
  );

  // Exercise the real multi-collection transaction, including a fence miss after
  // the bulk command has attempted the replay marker, message write, and receipt.
  await wait(1100);
  const db = infra.mongo.db;
  const gateOrg = new Types.ObjectId();
  const gateCampaign = new Types.ObjectId();
  const gateContact = new Types.ObjectId();
  const gateMessage = new Types.ObjectId();
  const lease = randomUUID();
  const messageKey = `campaign-${String(gateCampaign)}-${String(gateContact)}`;
  const gateKey = `${messageKey}.${lease}`;
  const orgs = db.collection('organisations');
  const campaigns = db.collection('campaigns');
  const contacts = db.collection('contacts');
  const messages = db.collection('messages');
  const attemptDb = db.collection('providerAttempts');
  await orgs.insertOne({
    _id: gateOrg,
    slug: 'provider-gate-proof',
    plan: 'growth',
  });
  await campaigns.insertOne({
    _id: gateCampaign,
    organisationId: gateOrg,
    status: 'Paused',
    sealedAt: new Date(),
  });
  await contacts.insertOne({
    _id: gateContact,
    organisationId: gateOrg,
    emailNormalized: message.to,
    deletedAt: null,
    optedOutAt: null,
  });
  await messages.insertOne({
    _id: gateMessage,
    organisationId: gateOrg,
    campaignId: gateCampaign,
    contactId: gateContact,
    providerKey: messageKey,
    status: 'queued',
    to: message.to,
    leaseToken: lease,
    leaseUntil: new Date(Date.now() + 60_000),
  });
  const registerGate = (key) =>
    store.register({
      ...message,
      idempotencyKey: key,
      messageKey,
      messageId: gateMessage,
      contactId: gateContact,
      campaignId: gateCampaign,
      organisationId: gateOrg,
    });
  await registerGate(gateKey);
  const sendGate = (key = gateKey, dispatch = lease) =>
    send(0, key, { extraHeaders: { 'X-Relay-Dispatch-Token': dispatch } });
  const verifyClosed = async (code) => {
    const result = await sendGate();
    assert.equal(result.status, 409);
    assert.equal(result.body.error.code, code);
    assert.equal(
      (await messages.findOne({ _id: gateMessage })).status,
      'queued',
    );
    assert.equal((await attemptDb.findOne({ _id: gateKey })).replayUntil, null);
    assert.equal(await receiptDb.countDocuments({ attemptKey: gateKey }), 0);
  };
  await verifyClosed('DELIVERY_PAUSED');
  await campaigns.updateOne(
    { _id: gateCampaign },
    { $set: { status: 'Running' } },
  );
  await orgs.updateOne({ _id: gateOrg }, { $set: { sendingPaused: true } });
  await verifyClosed('DELIVERY_PAUSED');
  await orgs.updateOne({ _id: gateOrg }, { $set: { sendingPaused: false } });
  await contacts.updateOne(
    { _id: gateContact },
    { $set: { optedOutAt: new Date() } },
  );
  await verifyClosed('OPTED_OUT');
  await contacts.updateOne(
    { _id: gateContact },
    { $set: { optedOutAt: null } },
  );
  await campaigns.updateOne(
    { _id: gateCampaign },
    { $set: { status: 'Cancelled' } },
  );
  await verifyClosed('CANCELLED');
  await campaigns.updateOne(
    { _id: gateCampaign },
    { $set: { status: 'Running' } },
  );
  assert.equal((await sendGate()).status, 200);
  assert.equal((await sendGate()).status, 200);
  const laterLease = randomUUID();
  const laterKey = `${messageKey}.${laterLease}`;
  await registerGate(laterKey);
  assert.equal(
    (await sendGate(laterKey, laterLease)).body.error.code,
    'DELIVERY_STALE',
  );
  assert.equal(await receiptDb.countDocuments({ contactId: gateContact }), 1);
  console.log(
    'Managed bulk transaction: pause/cancel and late opt-out roll back all writes; another lease key cannot resend a terminal message',
  );
} finally {
  await Promise.all(apps.map((app) => app.close()));
}

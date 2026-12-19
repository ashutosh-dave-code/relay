// Destructive test actions are limited to workers in an explicitly named disposable Compose project.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';

const root = process.env.RELAY_CAMPAIGN_TEST_URL;
const password = process.env.RELAY_SEED_PASSWORD;
const project = process.env.RELAY_TEST_PROJECT;
const providerToken = process.env.MOCK_PROVIDER_TOKEN;
const docker = process.env.RELAY_TEST_DOCKER_EXE;
assert.ok(
  root &&
    password &&
    project?.startsWith('relay-campaign-') &&
    providerToken &&
    docker,
);
const cmd = promisify(execFile);
const compose = (...args) => cmd(docker, ['compose', '-p', project, ...args]);

async function request(
  path,
  status,
  { token, key, body, method = 'GET' } = {},
) {
  const response = await fetch(`${root}${path}`, {
    method,
    signal: AbortSignal.timeout(15_000),
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(key && { 'X-API-Key': key }),
      ...(body &&
        !(body instanceof FormData) && { 'Content-Type': 'application/json' }),
    },
    body: body instanceof FormData ? body : body && JSON.stringify(body),
  });
  const value = response.status === 204 ? null : await response.json();
  assert.equal(
    response.status,
    status,
    `${method} ${path}: ${JSON.stringify(value?.error ?? {})}`,
  );
  return value?.data;
}

function login(organisationSlug, email) {
  return request('/api/v1/auth/login', 200, {
    method: 'POST',
    body: { organisationSlug, email, password, mode: 'bearer' },
  });
}

const A = (await login('starter-demo', 'admin@starter.example.test')).token;
const B = (await login('growth-demo', 'admin@growth.example.test')).token;
const member = (await login('starter-demo', 'member@starter.example.test'))
  .token;
const operator = (await login('starter-demo', 'operator@relay.example.test'))
  .token;
const orgA = (await request('/api/v1/auth/me', 200, { token: A })).organisation
  .id;
const orgB = (await request('/api/v1/auth/me', 200, { token: B })).organisation
  .id;

async function until(read, check, timeout = 65_000) {
  const end = Date.now() + timeout;
  let result;
  do {
    result = await read();
    if (check(result)) return result;
    await wait(140);
  } while (Date.now() < end);
  throw new Error(`Timed out awaiting condition: ${JSON.stringify(result)}`);
}

function campaignPath(c, suffix = '') {
  return `/api/v1/campaigns/${c.id}${suffix}`;
}
async function draft(token, tag, text = 'fixture:ok') {
  const t = await request('/api/v1/templates', 201, {
    token,
    method: 'POST',
    body: { name: tag, body: text },
  });
  return request('/api/v1/campaigns', 201, {
    token,
    method: 'POST',
    body: { name: tag, templateId: t.id, tags: [tag] },
  });
}
function launch(c, token, body = {}) {
  return request(campaignPath(c, '/launch'), 202, {
    token,
    body,
    method: 'POST',
  });
}
async function progress(c, token) {
  const p = await request(campaignPath(c, '/progress'), 200, { token });
  assert.equal(
    p.targeted,
    p.queued + p.retrying + p.sent + p.failed + p.skipped,
    'counts do not add up',
  );
  return p;
}
function complete(c, token, timeout) {
  return until(
    () => progress(c, token),
    (p) => p.status === 'Completed',
    timeout,
  );
}
async function importContacts(token, tag, count, late = false) {
  const rows = Array.from(
    { length: count },
    (_, i) =>
      `Person ${i},${tag}-${i}@example.test,${tag}${late && i === count - 1 ? ';late' : ''}`,
  );
  const body = new FormData();
  body.append(
    'file',
    new Blob([`name,email,tags\n${rows.join('\n')}`]),
    'contacts.csv',
  );
  const item = await request('/api/v1/contact-imports', 202, {
    token,
    method: 'POST',
    body,
  });
  const done = await until(
    () => request(`/api/v1/contact-imports/${item.id}`, 200, { token }),
    (p) => ['completed', 'failed'].includes(p.status),
    90_000,
  );
  assert.equal(done.status, 'completed');
  assert.equal(done.imported, count);
}
async function contact(token, tag) {
  return request('/api/v1/contacts', 201, {
    token,
    method: 'POST',
    body: { name: tag, email: `${tag}@example.test`, tags: [tag] },
  });
}
async function db(expr) {
  const { stdout } = await compose(
    'exec',
    '-T',
    'mongo',
    'mongosh',
    '--quiet',
    '--eval',
    `const d=db.getSiblingDB('relay'); print(JSON.stringify(${expr}));`,
  );
  return JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
}

const deleted = await draft(member, 'discard');
await request(campaignPath(deleted), 200, {
  token: member,
  method: 'PATCH',
  body: { name: 'Changed draft' },
});
await request(campaignPath(deleted), 204, { token: member, method: 'DELETE' });
await contact(A, 'scheduled');
const scheduled = await draft(
  member,
  'scheduled',
  'Hi {{firstName}}; {{missing}}',
);
await request(campaignPath(scheduled), 404, { token: B });
await request(campaignPath(scheduled, '/launch'), 403, {
  token: member,
  method: 'POST',
  body: {},
});
const writeKey = await request('/api/v1/api-keys', 201, {
  token: A,
  method: 'POST',
  body: { label: 'Editor only', scopes: ['campaigns:write'] },
});
await request(campaignPath(scheduled, '/launch'), 403, {
  key: writeKey.secret,
  method: 'POST',
  body: {},
});
const schedule = new Date(Date.now() + 2300).toISOString();
assert.equal(
  (await launch(scheduled, A, { scheduledAt: schedule })).status,
  'Scheduled',
);
await request(campaignPath(scheduled), 409, {
  token: A,
  method: 'PATCH',
  body: { name: 'Too late' },
});
assert.equal((await progress(scheduled, A)).targeted, 0);
const skipped = await complete(scheduled, A);
assert.equal(skipped.skipped, 1);
assert.equal(
  await db(
    `d.messages.findOne({campaignId:ObjectId('${scheduled.id}')}).reasonCode`,
  ),
  'MISSING_TEMPLATE_VARIABLE',
);
console.log(
  'Draft CRUD, cross-tenant 404, launch 403 for member/key, scheduled activation, and missing-template skip passed',
);

for (const [tag, text, count, expected] of [
  ['retry', 'fixture:retry', 3, 'sent'],
  ['failure', 'fixture:fail', 5, 'failed'],
]) {
  await contact(B, tag);
  const c = await draft(B, tag, text);
  const started = Date.now();
  await launch(c, B);
  assert.equal((await complete(c, B))[expected], 1);
  assert.equal(
    await db(
      `d.messages.findOne({campaignId:ObjectId('${c.id}')}).attemptsUsed`,
    ),
    count,
  );
  assert.ok(
    Date.now() - started >= 2000,
    'Retry-After or exponential delay missing',
  );
}
console.log(
  'Retries passed: 429 → 500 → accepted in three attempts; permanent 500 stopped at five',
);

await Promise.all([
  importContacts(A, 'control', 48, true),
  importContacts(B, 'crash', 80),
]);
const control = await draft(A, 'control', 'fixture:slow');
await launch(control, A);
await until(
  () => progress(control, A),
  (p) => p.sent > 0 && p.queued > 0,
);
await request(campaignPath(control, '/pause'), 200, {
  token: A,
  method: 'POST',
});
const paused = await progress(control, A);
await wait(2200);
assert.equal((await progress(control, A)).sent, paused.sent);
const [late] = await request('/api/v1/contacts?tag=late', 200, { token: A });
await request(`/api/v1/contacts/${late.id}/opt-out`, 200, {
  token: A,
  method: 'POST',
});
await request(`/api/v1/operator/organisations/${orgA}/pause`, 200, {
  token: operator,
  method: 'POST',
});
await request(campaignPath(control, '/resume'), 200, {
  token: A,
  method: 'POST',
});
await wait(2200);
assert.equal((await progress(control, A)).sent, paused.sent);
await request(`/api/v1/operator/organisations/${orgA}/resume`, 200, {
  token: operator,
  method: 'POST',
});
assert.equal((await complete(control, A)).skipped, 1);
assert.equal(
  await db(
    `d.messages.findOne({campaignId:ObjectId('${control.id}'),contactId:ObjectId('${late.id}')}).reasonCode`,
  ),
  'OPTED_OUT',
);
console.log(
  'Campaign/organisation pause stopped new acceptances; resume worked; late opt-out skipped',
);

const crash = await draft(B, 'crash', 'fixture:slow');
await launch(crash, B);
await until(
  () => progress(crash, B),
  (p) => p.sent > 0 && p.sent < 40,
);
const { stdout: workers } = await compose('ps', '-q', 'worker');
const ids = workers.trim().split(/\s+/);
assert.equal(ids.length, 3);
await cmd(docker, ['kill', ids[0]]);
await cmd(docker, ['start', ids[0]]);
assert.equal((await complete(crash, B)).sent, 80);
console.log(
  'Killed and restarted one worker during delayed sends; all 80 completed',
);

await Promise.all([
  importContacts(A, 'big', 20_000),
  importContacts(B, 'small', 100),
]);
const big = await draft(A, 'big');
const small = await draft(B, 'small');
const sendKey = await request('/api/v1/api-keys', 201, {
  token: B,
  method: 'POST',
  body: { label: 'Sender', scopes: ['campaigns:send'] },
});
await launch(big, A);
await until(
  () => progress(big, A),
  (p) => !p.initializing && p.targeted === 20_000 && p.sent > 0,
  90_000,
);
const started = Date.now();
await request(campaignPath(small, '/launch'), 202, {
  key: sendKey.secret,
  method: 'POST',
  body: {},
});
await compose('exec', '-T', 'redis', 'redis-cli', 'DEL', 'relay:delivery:turn');
const finished = await complete(small, B, 45_000);
const elapsed = Date.now() - started;
assert.ok(elapsed < 45_000);
assert.equal(
  finished.sent,
  100,
  JSON.stringify(
    await db(
      `d.messages.find({campaignId:ObjectId('${small.id}'),status:{$ne:'sent'}},{status:1,reasonCode:1,attemptsUsed:1}).limit(10).toArray()`,
    ),
  ),
);
const running = await progress(big, A);
assert.equal(running.status, 'Running');
assert.equal(running.targeted, 20_000);
assert.ok(running.sent > 0 && running.sent < 20_000);
await request(campaignPath(big, '/cancel'), 200, { token: A, method: 'POST' });
const cancelled = await progress(big, A);
await wait(2200);
const settled = await until(
  () => progress(big, A),
  (p) => !p.queued && !p.retrying,
);
assert.equal(settled.status, 'Cancelled');
assert.equal(settled.sent, cancelled.sent);
console.log(
  `Fairness: B completed 100 sends in ${elapsed} ms while A was running with ${running.sent}/20000 sent; Redis cursor removed mid-run; cancel stopped new sends`,
);

const peaks = await db(`d.providerReceipts.aggregate([
  {$match:{admittedAt:{$type:'date'}}},
  {$setWindowFields:{partitionBy:'$organisationId',sortBy:{admittedAt:1},output:{n:{$sum:1,window:{range:[-999,0],unit:'millisecond'}}}}},
  {$group:{_id:'$organisationId',peak:{$max:'$n'}}}
]).toArray()`);
assert.ok(peaks.find((row) => row._id === orgA).peak <= 10);
assert.ok(peaks.find((row) => row._id === orgB).peak <= 30);
const stats = await request('/mock-provider/stats', 200, {
  token: providerToken,
});
assert.equal(stats.duplicateContactCampaigns, 0);
assert.equal(
  stats.totalDelivered,
  await db(`d.messages.countDocuments({status:'sent'})`),
);
console.log(
  `Verified rolling acceptance peaks: Starter ${peaks.find((row) => row._id === orgA).peak}/s, Growth ${peaks.find((row) => row._id === orgB).peak}/s; zero duplicate receipts`,
);

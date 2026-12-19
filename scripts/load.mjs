import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify, stripVTControlCharacters } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { observeRedis } from './load-rates.mjs';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('npm run load -- [--crash-worker] [--short] [--verify-provider]');
  console.log('Optional environment: RELAY_DOCKER_EXE, RELAY_LOAD_TIMEOUT_MINUTES (no default deadline).');
} else if (args.some((arg) => !['--crash-worker', '--short', '--verify-provider'].includes(arg))) {
  console.error('Unknown option. Use npm run load -- --help.');
  process.exitCode = 1;
} else {
  try {
    await run({
      crashWorker: args.includes('--crash-worker'),
      short: args.includes('--short'),
      verifyProvider: args.includes('--verify-provider'),
    });
  } catch (error) {
    console.error(`Load verification failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

async function reservePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function run({ crashWorker, short, verifyProvider }) {
  const timeout = process.env.RELAY_LOAD_TIMEOUT_MINUTES;
  const minutes = timeout === undefined ? Infinity : Number(timeout);
  assert.ok(timeout === undefined || (Number.isFinite(minutes) && minutes > 0), 'Timeout must be a positive number of minutes');
  const id = randomBytes(6).toString('hex');
  const project = `relay-load-${id}`;
  const port = await reservePort();
  const root = `http://127.0.0.1:${port}`;
  const docker = process.env.RELAY_DOCKER_EXE || 'docker';
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const secret = () => randomBytes(32).toString('hex');
  const env = {
    ...process.env,
    // Never inherit a development/production database or an overridden/mock test transport.
    API_PORT: String(port),
    MONGODB_URI: 'mongodb://mongo:27017/relay?replicaSet=rs0',
    REDIS_URL: 'redis://redis:6379/0',
    BULLMQ_PREFIX: 'relay',
    MOCK_PROVIDER_SEND_URL: 'http://api:3000/mock-provider/send',
    JWT_SECRET: secret(),
    API_KEY_PEPPER: secret(),
    MOCK_PROVIDER_TOKEN: secret(),
    RELAY_SEED_PASSWORD: secret(),
  };
  const composeArgs = ['compose', '--env-file', '.env.example', '-f', 'compose.yaml', '-p', project];
  const exec = promisify(execFile);
  const stop = new AbortController();
  const signal = stop.signal;
  const interrupt = () => stop.abort(new Error('Interrupted'));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const options = { cwd, env, windowsHide: true, maxBuffer: 8 * 1024 * 1024 };
  const command = (args, timeout = 120_000) => exec(docker, args, { ...options, timeout, signal });
  const compose = (...args) => command([...composeArgs, ...args]);
  const wait = (ms) => sleep(ms, undefined, { signal });
  let started = false;
  let monitor;

  async function request(path, { method = 'GET', token, payload } = {}) {
    const file = payload instanceof FormData;
    const response = await fetch(root + path, {
      method, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(payload && !file && { 'Content-Type': 'application/json' }),
      },
      body: file ? payload : payload && JSON.stringify(payload),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => ({}));
      throw new Error(`${method} ${path}: HTTP ${response.status} ${failure.error?.code ?? ''}`.trim());
    }
    return (await response.json()).data;
  }

  const scenarios = [
    { label: 'A', slug: 'growth-demo', email: 'admin@growth.example.test', n: short ? 900 : 20_000, limit: 30 },
    { label: 'B', slug: 'starter-demo', email: 'admin@starter.example.test', n: 100, limit: 10 },
  ];
  const post = (path, scenario, payload) => api(scenario, path, { method: 'POST', payload });

  async function api(scenario, path, apiOptions = {}) {
    // Login tokens last 15 minutes; the large campaign can outlive the initial token.
    if (!scenario.token || Date.now() >= scenario.refreshAt) {
      const session = await request('/api/v1/auth/login', {
        method: 'POST',
        payload: { organisationSlug: scenario.slug, email: scenario.email, password: env.RELAY_SEED_PASSWORD, mode: 'bearer' },
      });
      scenario.token = session.token;
      scenario.refreshAt = Date.now() + (session.expiresIn - 90) * 1000;
      scenario.orgId = session.organisation.id;
      assert.equal(session.organisation.messagesPerSecond, scenario.limit);
    }
    return request(path, { ...apiOptions, token: scenario.token });
  }

  async function prepare(scenario) {
    const tag = `load-${id}-${scenario.label.toLowerCase()}`;
    const rows = Array.from({ length: scenario.n }, (_, i) => `Test ${i},${tag}-${i}@example.test,${tag}`);
    const file = new FormData();
    file.append('file', new Blob([`name,email,tags\n${rows.join('\n')}`], { type: 'text/csv' }), 'load.csv');
    const job = await post('/api/v1/contact-imports', scenario, file);
    const deadline = Date.now() + 240_000;
    for (;;) {
      const result = await api(scenario, `/api/v1/contact-imports/${job.id}`);
      if (result.status === 'completed') {
        assert.equal(result.imported, scenario.n, `Organisation ${scenario.label} import count`);
        assert.equal(result.invalid + result.duplicate, 0, 'Synthetic data must import without errors');
        break;
      }
      if (result.status === 'failed' || Date.now() >= deadline) {
        throw new Error(`Organisation ${scenario.label} import did not finish: ${result.error?.code ?? result.status}`);
      }
      await wait(1000);
    }
    const template = await post('/api/v1/templates', scenario, { name: tag, body: 'Load test for {{firstName}}' });
    const campaign = await post('/api/v1/campaigns', scenario, { name: tag, templateId: template.id, tags: [tag] });
    assert.match(campaign.id, /^[a-f0-9]{24}$/);
    scenario.campaignId = campaign.id;
    console.log(`Organisation ${scenario.label}: staged ${scenario.n} contacts for campaign ${campaign.id}`);
  }

  const campaignPath = (s, rest = '') => `/api/v1/campaigns/${s.campaignId}${rest}`;
  const stats = () => request('/mock-provider/stats', { token: env.MOCK_PROVIDER_TOKEN });

  function checkCounts(scenario, progress) {
    assert.equal(progress.targeted, progress.queued + progress.retrying + progress.sent + progress.failed + progress.skipped,
      `Organisation ${scenario.label} violates the message count invariant`);
    assert.ok(progress.targeted <= scenario.n, `Organisation ${scenario.label} exceeded its seeded audience`);
  }

  async function restartWorker() {
    const { stdout } = await compose('ps', '--status', 'running', '-q', 'worker');
    const workers = stdout.trim().split(/\s+/);
    assert.equal(workers.length, 3, 'Crash test requires three running worker replicas');
    assert.match(workers[0], /^[a-f0-9]{12,64}$/);
    console.log(`Injecting SIGKILL into worker ${workers[0].slice(0, 12)} while A has pending deliveries`);
    await command(['kill', '--signal', 'KILL', workers[0]]);
    await command(['start', workers[0]]);
    // Inspect only the existing IDs: another compose up can recreate healthy siblings.
    const deadline = Date.now() + 180_000;
    for (;;) {
      const { stdout: health } = await command([
        'inspect', '--format', '{{.State.Health.Status}}', ...workers,
      ]);
      const states = health.trim().split(/\s+/);
      if (states.length === 3 && states.every((state) => state === 'healthy')) {
        console.log('Worker restarted; all three original replicas healthy');
        return;
      }
      if (Date.now() >= deadline) throw new Error(`Original workers did not recover: ${states.join(', ')}`);
      await wait(2000);
    }
  }

  /** Reuse real databases after the benchmark, not the benchmark's ledger or rate windows. */
  async function runProviderRegression() {
    for (const file of ['mock-provider.live.mjs', 'campaign-rate.live.mjs']) {
      const input = await readFile(new URL(`../backend/test/${file}`, import.meta.url));
      await new Promise((resolve, reject) => {
        const child = execFile(docker, [
          ...composeArgs, 'exec', '-T',
          '-e', 'MONGODB_URI=mongodb://mongo:27017/relay_provider_test?replicaSet=rs0',
          '-e', 'REDIS_URL=redis://redis:6379/1',
          'api', 'node', '--input-type=module', '-',
        ], { ...options, signal, timeout: 120_000 }, (error, stdout, stderr) => {
          if (stdout.trim()) console.log(stdout.trim());
          if (error) reject(new Error(`${file}: ${stderr.trim() || error.message}`));
          else resolve();
        });
        // The exit callback includes the Docker error even if stdin closes during startup.
        child.stdin.on('error', () => undefined);
        child.stdin.end(input);
      });
    }
  }

  try {
    console.log(`Isolated Compose project: ${project}; API ${root}; normal mock-provider outcomes`);
    started = true;
    await command([...composeArgs, 'up', '--build', '-d', '--scale', 'worker=3', '--wait', '--wait-timeout', '150', 'worker'], 420_000);
    const { stdout } = await compose('ps', '--status', 'running', '-q', 'worker');
    assert.equal(stdout.trim().split(/\s+/).length, 3, 'Expected three running worker replicas');
    await compose('exec', '-T', '-e', 'RELAY_SEED_PASSWORD', 'api', 'npm', 'run', 'seed');
    const baseline = await stats();
    assert.equal(baseline.totalDelivered, 0, 'Load run must start with an empty provider ledger');
    await Promise.all(scenarios.map(prepare));
    monitor = await observeRedis(spawn(docker, [...composeArgs, 'exec', '-T', 'redis', 'redis-cli', 'MONITOR'], {
      cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    }), signal);
    const [a, b] = scenarios;
    await post(campaignPath(a, '/launch'), a, {});
    const deadline = Date.now() + minutes * 60_000;
    // Release B under real contention, not while A is still building its audience.
    while ((await api(a, campaignPath(a, '/progress'))).sent === 0) {
      if (Date.now() >= deadline) throw new Error('A did not begin delivery before the deadline');
      await wait(750);
    }
    await post(campaignPath(b, '/launch'), b, {});
    console.log(`${short ? 'SHORT benchmark' : 'FULL workload'}: launched Starter B (100) while Growth A (${a.n}) was sending`);

    let nextLog = 0;
    let crashed = false;
    let aWhenBFinished;
    for (;;) {
      let completedNow = false;
      await Promise.all(scenarios.map(async (s) => {
        if (s.finished) return;
        const p = await api(s, campaignPath(s, '/progress'));
        checkCounts(s, p);
        s.progress = p;
        if (p.status === 'Completed') {
          s.finished = await api(s, campaignPath(s));
          completedNow = true;
        } else {
          assert.equal(p.status, 'Running', `Organisation ${s.label} unexpectedly left Running`);
        }
      }));
      if (b.finished && aWhenBFinished === undefined) {
        aWhenBFinished = a.progress.status;
        console.log(`When B completion was observed, A was ${aWhenBFinished} with ${a.progress.sent} sent / ${a.progress.targeted} targeted`);
      }
      if (completedNow || Date.now() >= nextLog) {
        const provider = await stats();
        console.log(new Date().toISOString());
        for (const s of scenarios) {
          const p = s.progress;
          const rate = s.finished
            ? `${p.averageSendRate?.toFixed(2) ?? 'n/a'} sent/s (final average)`
            : `${p.sendRate.toFixed(1)} sent/s (10s)`;
          console.log(`  ${s.label} ${p.status}: ${p.sent} sent / ${p.targeted} targeted, ${p.queued} queued, ${p.retrying} in retry state, ${p.pendingRetries} waiting to retry, ${p.cumulativeRetries} charged reattempts (net), ${p.failed} failed, ${p.skipped} skipped, ${rate}`);
        }
        console.log(`  Provider: ${provider.totalDelivered} accepted, ${provider.duplicateContactCampaigns} duplicate campaign/contact pairs`);
        nextLog = Date.now() + 30_000;
      }
      if (a.finished && b.finished) break;
      if (crashWorker && !crashed && b.finished && a.progress.sent >= 100 && !a.finished) {
        crashed = true;
        await restartWorker();
      }
      if (Date.now() >= deadline) throw new Error(`Campaigns did not complete within ${minutes} minutes`);
      // Once the fairness result is known, avoid repeatedly scanning A's 20,000 rows while it sends.
      await wait(b.finished ? 12_000 : 2000);
    }

    const provider = await stats();
    for (const s of scenarios) {
      const p = s.progress;
      const time = (Date.parse(s.finished.finishedAt) - Date.parse(s.finished.startedAt)) / 1000;
      console.log(`${s.label}: started ${s.finished.startedAt}, completed ${s.finished.finishedAt}, ${time.toFixed(3)}s, average ${p.averageSendRate?.toFixed(2) ?? 'n/a'} sent/s`);
      assert.equal(p.targeted, s.n);
      assert.equal(p.queued + p.retrying + p.skipped, 0, 'No residual queue or skips expected for synthetic contacts');
      assert.ok(p.sent > 0 && p.maxAttemptsUsed >= 1 && p.maxAttemptsUsed <= 5, 'Campaign must deliver with at most five charged attempts per message');
      assert.equal(provider.deliveredPerOrganisation[s.orgId], p.sent, `Provider receipts must match ${s.label} sent count`);
      console.log(`${s.label}: maximum ${p.maxAttemptsUsed} charged attempts; ${p.cumulativeRetries} reattempts`);
    }
    monitor.verify(scenarios.map((s) => ({ id: s.orgId, label: s.label, limit: s.limit, sent: s.progress.sent })), provider.totalDelivered);
    assert.equal(provider.totalDelivered, a.progress.sent + b.progress.sent);
    assert.equal(provider.duplicateContactCampaigns, 0, 'Provider recorded duplicate deliveries');
    assert.ok(Date.parse(a.finished.finishedAt) > Date.parse(b.finished.finishedAt) && aWhenBFinished === 'Running',
      'A must still be running when B completes');
    const query = `db.providerReceipts.countDocuments({campaignId:ObjectId(${JSON.stringify(a.campaignId)}),acceptedAt:{$gte:new Date(${JSON.stringify(b.finished.startedAt)}),$lte:new Date(${JSON.stringify(b.finished.finishedAt)})}})`;
    const { stdout: overlapping } = await compose('exec', '-T', 'mongo', 'mongosh', '--quiet', 'relay', '--eval', query);
    const overlappingReceipts = Number(overlapping.trim());
    assert.ok(Number.isInteger(overlappingReceipts) && overlappingReceipts > 0, 'A must accept messages during B’s active window');
    console.log(`A accepted ${overlappingReceipts} messages during B’s active window`);
    assert.ok(Date.parse(b.finished.finishedAt) - Date.parse(b.finished.startedAt) <= 45_000,
      'B exceeded the 45-second fairness target');
    assert.ok(!crashWorker || crashed, 'Requested worker crash was not exercised');
    // Check the durable decision ledger independently of the progress counters. Only finalized
    // admissions are compared; a rejected, unadmitted socket request may not have a decision.
    const audit = `
      const counts = {checked:0, throttled:0, failed:0, early:0, samples:0, min:300, max:150,
        minAfter429:null, decisions:{accepted:0, throttled:0, failed:0}};
      let previous;
      const rows = db.providerAttempts.find({result:{$exists:true}, claimedAt:{$type:'date'}, messageId:{$type:'objectId'}},
        {messageId:1,result:1,claimedAt:1,backoffMs:1,replayUntil:1})
        .sort({messageId:1,claimedAt:1}).allowDiskUse().toArray();
      for (const current of rows) {
        counts.decisions[current.result]++;
        if (current.backoffMs >= 150 && current.backoffMs <= 300) {
          counts.samples++;
          counts.min = Math.min(counts.min,current.backoffMs);
          counts.max = Math.max(counts.max,current.backoffMs);
        }
        if (previous && String(previous.messageId) === String(current.messageId) && previous.result !== 'accepted') {
          const throttled = previous.result === 'throttled';
          const minDelay = Math.max(previous.backoffMs,throttled ? 2000 : 0);
          const elapsed = current.claimedAt - (previous.replayUntil - 86400000);
          counts.checked++;
          counts[throttled ? 'throttled' : 'failed']++;
          if (elapsed < minDelay) counts.early++;
          if (throttled) counts.minAfter429 = Math.min(counts.minAfter429 ?? elapsed, elapsed);
        }
        previous = current;
      }
      counts.delayed = db.providerReceipts.countDocuments({delayedResponse:true});
      print(JSON.stringify(counts));
    `;
    const { stdout: retryAudit } = await compose('exec', '-T', 'mongo', 'mongosh', '--quiet', 'relay', '--eval', audit);
    const retries = JSON.parse(retryAudit.trim());
    assert.ok(retries.throttled > 0 && retries.failed > 0, 'Both normal retryable outcomes must be exercised');
    assert.equal(retries.early, 0, 'A retry started before its backoff or Retry-After floor');
    assert.ok(retries.samples > 1 && retries.max > retries.min, 'Initial exponential-backoff bucket must show jitter');
    console.log(`Retry ledger: ${retries.checked} transitions (${retries.throttled} after 429, ${retries.failed} after 500), 0 early; shortest after 429 ${retries.minAfter429} ms; initial jitter ${retries.min}–${retries.max} ms`);
    console.log(`Provider outcomes: ${retries.decisions.accepted - retries.delayed} immediate 200, ${retries.decisions.throttled} simulated 429, ${retries.decisions.failed} simulated 500, ${retries.delayed} delayed 200`);
    const { stdout: logs } = await compose('logs', '--no-color', 'api', 'worker');
    const stages = new Map();
    for (const line of stripVTControlCharacters(logs).split(/\r?\n/)) {
      const match = /\[DeliveryTelemetry\]\s+(\{.+\})/.exec(line);
      if (!match) continue;
      for (const [stage, sample] of Object.entries(JSON.parse(match[1]))) {
        const totals = stages.get(stage) ?? { count: 0, totalMs: 0 };
        totals.count += sample.count;
        totals.totalMs += sample.totalMs;
        stages.set(stage, totals);
      }
    }
    for (const [stage, { count, totalMs }] of [...stages].sort())
      console.log(`Delivery telemetry ${stage}: ${count} observed, mean ${(totalMs / count).toFixed(1)} ms (completed log intervals)`);
    console.log(`PASS: both completed, zero provider duplicates, fairness and distributed limits verified${crashed ? ' after worker kill/restart' : ''}`);
    if (verifyProvider) {
      monitor.close();
      monitor = undefined;
      await runProviderRegression();
    }
  } finally {
    monitor?.close();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    if (started) {
      await exec(docker, [...composeArgs, 'down', '--volumes'], { ...options, timeout: 120_000 });
      const label = `label=com.docker.compose.project=${project}`;
      const remaining = await Promise.all([
        ['ps', '-aq'], ['volume', 'ls', '-q'], ['network', 'ls', '-q'],
      ].map((args) => exec(docker, [...args, '--filter', label], { ...options, timeout: 20_000 })));
      assert.ok(remaining.every(({ stdout }) => !stdout.trim()), `Disposable project ${project} left Docker resources behind`);
      console.log(`Removed disposable project ${project}: 0 containers, 0 volumes, 0 networks remain`);
    }
  }
}

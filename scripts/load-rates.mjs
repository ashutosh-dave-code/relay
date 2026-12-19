import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';

const redisKey = /^relay:(?:mock-provider:ingress|delivery:plan:[a-f0-9]{24})$/;
const admission = /\[\d+ lua\] "ZADD" "([^"]+)" "(\d+)" "/;

/** Observe the exact Redis permit timestamp, including permits that later return 429/500. */
export function trackAdmissions() {
  const windows = new Map();
  return {
    observe(line) {
      const match = admission.exec(line);
      if (!match || !redisKey.test(match[1])) return;
      const [, key, timestamp] = match;
      const now = Number(timestamp);
      const window = windows.get(key) ?? { times: [], peak: 0, total: 0 };
      window.times = window.times.filter((time) => time > now - 1_000_000);
      window.times.push(now);
      window.peak = Math.max(window.peak, window.times.length);
      window.total++;
      windows.set(key, window);
    },
    rate(key) {
      const window = windows.get(key);
      return { peak: window?.peak ?? 0, total: window?.total ?? 0 };
    },
  };
}

/** MONITOR is used only in the disposable benchmark; no Redis commands or payloads are logged. */
export async function observeRedis(child, signal) {
  const rates = trackAdmissions();
  const lines = createInterface({ input: child.stdout });
  child.stderr.resume();
  let ended = false;
  child.once('close', () => { ended = true; });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('Redis MONITOR did not start')), 15_000);
      const abort = () => finish(signal.reason);
      const error = (reason) => finish(reason);
      const close = () => finish(new Error('Redis MONITOR exited before it was ready'));
      const ready = (line) => {
        if (line.trim() === 'OK') finish();
      };
      function finish(reason) {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        child.off('error', error);
        child.off('close', close);
        lines.off('line', ready);
        if (reason) reject(reason);
        else resolve();
      }
      child.once('error', error);
      child.once('close', close);
      lines.on('line', ready);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
  } catch (error) {
    lines.close();
    child.kill();
    throw error;
  }
  lines.on('line', rates.observe);
  return {
    verify(projects, delivered) {
      assert.ok(!ended, 'Redis admission observer disconnected before completion');
      let planTotal = 0;
      for (const { id, label, limit, sent } of projects) {
        const { peak, total } = rates.rate(`relay:delivery:plan:${id}`);
        console.log(`${label} plan permits: ${total}, peak ${peak}/s (limit ${limit}/s)`);
        assert.ok(total >= sent && total > 0, `Missing ${label} admission observations`);
        assert.ok(peak <= limit, `${label} exceeded ${limit} plan permits per second`);
        planTotal += total;
      }
      const { peak, total } = rates.rate('relay:mock-provider:ingress');
      console.log(`Global provider permits: ${total}, peak ${peak}/s (limit 50/s)`);
      assert.ok(total >= planTotal && total >= delivered, 'Missing global admission observations');
      assert.ok(peak <= 50, 'Global provider ingress exceeded 50 requests per second');
    },
    close() {
      lines.close();
      child.kill();
    },
  };
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trackAdmissions } from './load-rates.mjs';

test('measures independent rolling second peaks using Redis scores, not wall-clock log time', () => {
  const rates = trackAdmissions();
  const global = 'relay:mock-provider:ingress';
  const tenant = 'relay:delivery:plan:507f1f77bcf86cd799439016';
  const add = (key, score) => rates.observe(`1700000000.000010 [0 lua] "ZADD" "${key}" "${score}" "reservation"`);
  add(global, 1700000000000000);
  add(global, 1700000000999999);
  add(global, 1700000001000000);
  add(tenant, 1700000001000000);
  add('other-queue', 1700000001000000);
  rates.observe(`1700000001.000001 [0 127.0.0.1:1234] "ZADD" "${tenant}" "1700000001000001" "not a Lua permit"`);
  assert.deepEqual(rates.rate(global), { peak: 2, total: 3 });
  assert.deepEqual(rates.rate(tenant), { peak: 1, total: 1 });
  assert.deepEqual(rates.rate('other-queue'), { peak: 0, total: 0 });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeInventory } from '../server/lib/agent.js';

test('overview shares only category counts and totals', () => {
  const devices = [
    { type: 'phone', ip: '192.0.2.1', hostname: 'private' },
    { type: 'phone', mac: 'private' },
    { type: 'unknown', vendor: 'private' },
    {},
  ];
  assert.deepEqual(summarizeInventory(devices.values()), {
    total: 4, categories: { phone: 2, unknown: 2 },
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { handleApi } from '../src/api.js';

test('v1 health alias reports readiness without leaking database configuration', async () => {
  const response = await handleApi(new Request('https://stayledger.test/api/v1/health'));
  assert.ok([200, 503].includes(response.status));
  const payload = await response.json() as { status: string; database: string; timestamp: string };
  if (response.status === 200) {
    assert.equal(payload.status, 'ok');
    assert.equal(payload.database, 'ok');
  } else {
    assert.equal(payload.status, 'degraded');
    assert.equal(payload.database, 'unavailable');
  }
  assert.equal(Number.isNaN(Date.parse(payload.timestamp)), false);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { validateExternalUrl } from '../src/domain/ssrf.js';

test('rejects local and non-HTTPS feed addresses', async () => {
  await assert.rejects(() => validateExternalUrl('http://example.com/feed.ics'));
  await assert.rejects(() => validateExternalUrl('https://127.0.0.1/feed.ics'));
  await assert.rejects(() => validateExternalUrl('https://localhost/feed.ics'));
  await assert.rejects(() => validateExternalUrl('https://[::1]/feed.ics'));
  await assert.rejects(() => validateExternalUrl('https://[::ffff:7f00:1]/feed.ics'));
  await assert.rejects(() => validateExternalUrl('https://user:pass@example.com/feed.ics'));
});

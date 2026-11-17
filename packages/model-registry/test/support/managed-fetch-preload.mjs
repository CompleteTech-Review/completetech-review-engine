import assert from 'node:assert/strict';
import process from 'node:process';
import { URL } from 'node:url';

// Explicit test-only interception. Production has no configurable provider origin.
const target = new URL(process.env.CTR_REGISTRY_TEST_VENDOR_URL ?? 'invalid:');
assert.equal(target.protocol, 'http:');
assert.equal(target.hostname, '127.0.0.1');
assert.ok(Number(target.port) > 0 && Number(target.port) <= 65_535);
assert.equal(target.pathname, '/');
assert.equal(target.username + target.password + target.search + target.hash, '');
const nativeFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
  // Reject every request except the actual adapter's fixed first-party endpoint.
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(options?.redirect, 'error');
  return nativeFetch(new URL('/v1/messages', target), options);
};

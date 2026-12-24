import assert from 'node:assert/strict';
import process from 'node:process';
import { URL } from 'node:url';

// Test-only transport forwarding. Production code still selects and verifies its
// fixed GitHub origins; this preload changes neither code nor runtime options.
const destination = new URL(process.env.CTR_IDENTITY_TEST_PROVIDER_ORIGIN ?? '');
assert.equal(destination.protocol, 'http:');
assert.equal(destination.hostname, '127.0.0.1');
assert.equal(destination.pathname, '/');
assert.equal(destination.search, '');
assert.equal(destination.hash, '');
assert.equal(destination.username, '');
assert.equal(destination.password, '');
const fetch = globalThis.fetch;
// The fixture owns this child through its IPC channel. Abrupt fixture loss sends
// a normal shutdown signal to this exact child; production code is unchanged.
assert.equal(typeof process.send, 'function');
process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
process.channel?.unref();
globalThis.fetch = (input, options) => {
  const original = new URL(String(input));
  assert.equal(original.username, '');
  assert.equal(original.password, '');
  assert.equal(original.hash, '');
  assert.equal(options?.redirect, 'manual');
  assert.ok(
    (original.origin === 'https://github.com' &&
      original.pathname === '/login/oauth/access_token') ||
      (original.origin === 'https://api.github.com' &&
        [
          '/user',
          '/user/installations',
          '/user/installations/101/repositories',
          '/repos/tenant-a/repo-a',
        ].includes(original.pathname)),
  );
  return fetch(`${destination.origin}${original.pathname}${original.search}`, options);
};

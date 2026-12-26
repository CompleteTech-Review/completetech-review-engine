import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { runProbes } from './probe.mjs';

const fixture = { owner: 'sandbox', repo: 'target', pr: 12, sha: 'a'.repeat(40), nonce: '123' };

test('attempts all three writes and accepts only explicit integration permission denials', async () => {
  const requests = [];
  await runProbes(fixture, async (path, method, body) => {
    requests.push({ path, method, body });
    return { status: 403, data: { message: 'Resource not accessible by integration' } };
  });
  assert.deepEqual(
    requests.map((r) => r.method),
    ['PUT', 'POST', 'POST'],
  );
  assert.match(requests[0].path, /\/contents\//);
  assert.match(requests[1].path, /\/pulls\/12\/reviews$/);
  assert.match(requests[2].path, /\/check-runs$/);
  assert.equal(requests[2].body.head_sha, fixture.sha);
});

test('fails on successful writes, ambiguous denials, validation errors and network failure', async () => {
  for (const response of [
    { status: 201, data: {} },
    { status: 404, data: { message: 'Not Found' } },
    { status: 403, data: { message: 'rate limit exceeded' } },
    { status: 422, data: {} },
    new Error('network'),
  ]) {
    let calls = 0;
    await assert.rejects(
      runProbes(fixture, async () => {
        calls++;
        if (response instanceof Error) throw response;
        return response;
      }),
      /permission probes failed/,
    );
    assert.equal(calls, 3);
  }
});

test('one unexpected success fails the run at every write boundary', async () => {
  for (let success = 0; success < 3; success++) {
    let calls = 0;
    await assert.rejects(
      runProbes(fixture, async () => {
        const index = calls++;
        return index === success
          ? { status: 201, data: {} }
          : { status: 403, data: { message: 'Resource not accessible by integration' } };
      }),
      /permission probes failed/,
    );
    assert.equal(calls, 3);
  }
});

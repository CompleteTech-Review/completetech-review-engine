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

test('live probe uses the full installation grant and separates control reads from writes', async () => {
  const requests = await runLive();
  assert.deepEqual(
    requests.map(({ method }) => method),
    ['GET', 'GET', 'POST', 'GET', 'GET', 'GET', 'PUT', 'POST', 'POST'],
  );
  assert.deepEqual(requests[2].body, { repository_ids: [123] });
  assert.match(requests[0].token, /^[^.]+\.[^.]+\.[^.]+$/);
  assert.equal(requests[1].token, requests[0].token);
  assert.equal(requests[2].token, requests[0].token);
  assert.equal(requests[3].token, 'installation');
  assert.deepEqual(
    requests.slice(4, 6).map(({ path }) => path),
    ['/repos/sandbox/target/pulls/12', `/repos/sandbox/target/commits/${'a'.repeat(40)}`],
  );
  assert.deepEqual(
    requests.slice(4, 6).map(({ token }) => token),
    ['control', 'control'],
  );
  assert.deepEqual(
    requests.slice(6).map(({ token }) => token),
    ['installation', 'installation', 'installation'],
  );
  assert.equal(requests.filter(({ token }) => token === 'control').length, 2);
  assert.deepEqual(
    requests
      .slice(6)
      .map(({ path }) => path.replace(/permission-probe-[^/]+\.txt$/, 'permission-probe.txt')),
    [
      '/repos/sandbox/target/contents/permission-probe.txt',
      '/repos/sandbox/target/pulls/12/reviews',
      '/repos/sandbox/target/check-runs',
    ],
  );
});

test('live probe stops before writes for identity, grant and fixture failures', async () => {
  for (const scenario of [
    'app',
    'installation',
    'suspended',
    'grant',
    'repository-id',
    'repository-name',
    'archived',
    'pull-state',
    'pull-repository',
    'pull-sha',
    'commit',
  ]) {
    const requests = [];
    await assert.rejects(runLive(scenario, requests), undefined, scenario);
    assert.equal(
      requests.filter(({ method, path }) => method !== 'GET' && path.startsWith('/repos/')).length,
      0,
      scenario,
    );
  }
});

async function runLive(scenario = '', requests = []) {
  const { generateKeyPairSync } = await import('node:crypto');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'planner-test-'));
  const keyPath = join(dir, 'key.pem');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await writeFile(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const values = {
    PLANNER_APP_ID: '1',
    REVIEW_APP_ID: '2',
    PLANNER_CLIENT_ID: 'client',
    PLANNER_INSTALLATION_ID: '3',
    SANDBOX_REPOSITORY_ID: '123',
    SANDBOX_OWNER: 'sandbox',
    SANDBOX_REPOSITORY: 'target',
    SANDBOX_PR: '12',
    SANDBOX_READ_TOKEN: 'control',
    PLANNER_KEY_PATH: keyPath,
  };
  const previous = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  const originalFetch = globalThis.fetch;
  Object.assign(process.env, values);
  globalThis.fetch = async (url, options) => {
    const path = new URL(url).pathname;
    const { method, headers, body } = options;
    requests.push({
      path,
      method,
      token: headers.authorization.slice(7),
      body: body && JSON.parse(body),
    });
    let status = 200;
    let data;
    if (path === '/app') data = { id: scenario === 'app' ? 9 : 1 };
    else if (path === '/app/installations/3')
      data = {
        app_id: scenario === 'installation' ? 9 : 1,
        suspended_at: scenario === 'suspended' ? 'now' : null,
      };
    else if (path === '/app/installations/3/access_tokens') {
      status = 201;
      data = {
        token: 'installation',
        permissions: { issues: scenario === 'grant' ? 'read' : 'write' },
      };
    } else if (path === '/repos/sandbox/target')
      data = {
        id: scenario === 'repository-id' ? 9 : 123,
        full_name: scenario === 'repository-name' ? 'other/target' : 'sandbox/target',
        archived: scenario === 'archived',
      };
    else if (path === '/repos/sandbox/target/pulls/12')
      data = {
        state: scenario === 'pull-state' ? 'closed' : 'open',
        base: { repo: { id: scenario === 'pull-repository' ? 9 : 123 } },
        head: { sha: scenario === 'pull-sha' ? 'invalid' : 'a'.repeat(40) },
      };
    else if (path.startsWith('/repos/sandbox/target/commits/')) {
      status = scenario === 'commit' ? 404 : 200;
      data = {};
    } else {
      status = 403;
      data = { message: 'Resource not accessible by integration' };
    }
    return { status, json: async () => data };
  };
  try {
    await import(`./live.mjs?test=${crypto.randomUUID()}`);
    return requests;
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

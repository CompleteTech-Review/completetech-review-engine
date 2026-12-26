import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probe } from './review-planning-permissions.mjs';

function api(overrides = {}) {
  const calls = [];
  const request = async (path, options = {}) => {
    calls.push({ path, ...options });
    if (path === '/app') return { status: 200, body: { id: 12 } };
    if (path === '/app/installations/34')
      return {
        status: 200,
        body: { app_id: 12, account: { login: 'sandbox-org', type: 'Organization' } },
      };
    if (path === '/repos/sandbox-org/sandbox/installation')
      return { status: 200, body: { id: 34 } };
    if (path === '/app/installations/34/access_tokens')
      return { status: 201, body: { token: 'installation-token' } };
    if (path === '/repos/sandbox-org/sandbox')
      return {
        status: 200,
        body: {
          full_name: 'sandbox-org/sandbox',
          owner: { login: 'sandbox-org', type: 'Organization', node_id: 'org-node' },
        },
      };
    if (path === '/graphql')
      return (
        overrides.project ?? {
          status: 200,
          body: {
            errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }],
          },
        }
      );
    return (
      overrides[path] ?? {
        status: 403,
        body: { message: 'Resource not accessible by integration' },
      }
    );
  };
  return { calls, request };
}
const config = { installation: '34', repository: 'sandbox-org/sandbox', jwt: 'app-jwt' };

test('attempts each valid planning write with an unrestricted installation token', async () => {
  const { calls, request } = api();
  await probe(config, request);
  assert.deepEqual(
    calls.map((c) => c.path),
    [
      '/app',
      '/app/installations/34',
      '/repos/sandbox-org/sandbox/installation',
      '/app/installations/34/access_tokens',
      '/repos/sandbox-org/sandbox',
      '/repos/sandbox-org/sandbox/issues',
      '/repos/sandbox-org/sandbox/milestones',
      '/graphql',
    ],
  );
  assert.deepEqual(calls[3].body, {});
  for (const call of calls.slice(5)) assert.equal(call.token, 'installation-token');
  assert.ok(calls[5].body.title);
  assert.ok(calls[6].body.title);
  assert.equal(calls[7].body.variables.ownerId, 'org-node');
});

test('unexpected success, unrelated errors and malformed GraphQL denial fail', async () => {
  for (const overrides of [
    { '/repos/sandbox-org/sandbox/issues': { status: 201, body: {} } },
    { '/repos/sandbox-org/sandbox/milestones': { status: 404, body: {} } },
    { project: { status: 200, body: { errors: [{ type: 'FORBIDDEN', message: 'other' }] } } },
    { project: { status: 200, body: { data: { createProjectV2: {} } } } },
  ]) {
    await assert.rejects(probe(config, api(overrides).request));
  }
});

test('wrong identity, target, or failed token stops before any planning writes', async () => {
  for (const configValue of [
    { ...config, repository: '../elsewhere' },
    { ...config, installation: '0' },
  ]) {
    const { calls, request } = api();
    await assert.rejects(probe(configValue, request));
    assert.equal(calls.length, 0);
  }
  for (const path of [
    '/app',
    '/app/installations/34',
    '/repos/sandbox-org/sandbox/installation',
    '/app/installations/34/access_tokens',
    '/repos/sandbox-org/sandbox',
  ]) {
    const { calls, request } = api();
    await assert.rejects(
      probe(config, async (p, options) =>
        p === path ? { status: 401, body: {} } : request(p, options),
      ),
    );
    assert.equal(
      calls.some(
        (c) =>
          c.path.endsWith('/issues') || c.path.endsWith('/milestones') || c.path === '/graphql',
      ),
      false,
    );
  }
});

test('repository installed under a different installation cannot reach writes', async () => {
  const { calls, request } = api();
  await assert.rejects(
    probe(config, async (path, options) =>
      path.endsWith('/installation') && path.startsWith('/repos/')
        ? { status: 200, body: { id: 99 } }
        : request(path, options),
    ),
  );
  assert.equal(
    calls.some((c) => c.path.endsWith('/access_tokens')),
    false,
  );
});

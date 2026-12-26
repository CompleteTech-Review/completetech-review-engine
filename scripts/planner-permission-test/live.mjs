import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runProbes } from './probe.mjs';

const required = (name, pattern) => {
  const value = process.env[name];
  if (!value || !pattern.test(value)) throw new Error(`Invalid or missing ${name}`);
  return value;
};
const positiveId = /^[1-9][0-9]{0,14}$/;
const appId = required('PLANNER_APP_ID', positiveId);
const reviewId = required('REVIEW_APP_ID', positiveId);
if (appId === reviewId) throw new Error('Planner and review Apps must be distinct');
const clientId = required('PLANNER_CLIENT_ID', /^[A-Za-z0-9_.]{1,128}$/);
const installation = required('PLANNER_INSTALLATION_ID', positiveId);
const repoId = required('SANDBOX_REPOSITORY_ID', positiveId);
const owner = required('SANDBOX_OWNER', /^[A-Za-z0-9-]{1,39}$/);
const repo = required('SANDBOX_REPOSITORY', /^[A-Za-z0-9_.-]{1,100}$/);
const pr = Number(required('SANDBOX_PR', positiveId));
const control = required('SANDBOX_READ_TOKEN', /^\S+$/);
const keyPath = required('PLANNER_KEY_PATH', /^\/.+$/);
const key = createPrivateKey(await readFile(keyPath));
if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
  throw new Error('Invalid signing key');
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: clientId })}`;
const jwt = `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')}`;

async function request(token, path, method = 'GET', body) {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'ctr-planner-permission-test',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let data;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: response.status, data };
}
function expectStatus(response, status, label) {
  if (response.status !== status) throw new Error(`${label} failed (HTTP ${response.status})`);
  return response.data;
}
const app = expectStatus(await request(jwt, '/app'), 200, 'App identity');
if (String(app.id) !== appId) throw new Error('Unexpected App identity');
const install = expectStatus(
  await request(jwt, `/app/installations/${installation}`),
  200,
  'Installation',
);
if (String(install.app_id) !== appId || install.suspended_at)
  throw new Error('Unexpected or suspended installation');
// Deliberately omit permissions: testing a token narrowed to the desired permissions would hide excess grants.
const tokenResult = expectStatus(
  await request(jwt, `/app/installations/${installation}/access_tokens`, 'POST', {
    repository_ids: [Number(repoId)],
  }),
  201,
  'Installation token',
);
if (typeof tokenResult.token !== 'string' || tokenResult.permissions?.issues !== 'write')
  throw new Error('Planner Issues write grant missing');
const base = `/repos/${owner}/${repo}`;
const repository = expectStatus(await request(tokenResult.token, base), 200, 'Sandbox access');
if (
  String(repository.id) !== repoId ||
  repository.full_name?.toLowerCase() !== `${owner}/${repo}`.toLowerCase() ||
  repository.archived
)
  throw new Error('Unexpected sandbox repository');
const pull = expectStatus(
  await request(control, `${base}/pulls/${pr}`),
  200,
  'Sandbox pull request',
);
if (
  pull.state !== 'open' ||
  String(pull.base?.repo?.id) !== repoId ||
  !/^[a-f0-9]{40}$/.test(pull.head?.sha ?? '')
)
  throw new Error('Invalid sandbox pull request');
const sha = pull.head.sha;
expectStatus(await request(control, `${base}/commits/${sha}`), 200, 'Sandbox commit');
await runProbes({ owner, repo, pr, sha, nonce: randomUUID() }, (path, method, body) =>
  request(tokenResult.token, path, method, body),
);
console.log('Planner code, review and check writes were refused by GitHub.');

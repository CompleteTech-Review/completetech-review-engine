import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const denial = 'Resource not accessible by integration';
const validName = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

function requireStatus(result, status, label) {
  if (result.status !== status)
    throw new Error(`${label}: unexpected HTTP status ${result.status}`);
  return result.body;
}

export async function probe({ installation, repository, jwt, expectedAppId }, request) {
  if (
    !/^[1-9][0-9]*$/.test(installation) ||
    !/^[1-9][0-9]*$/.test(expectedAppId ?? '') ||
    !validName.test(repository) ||
    !jwt
  )
    throw new Error('Invalid sandbox configuration');
  const [owner] = repository.split('/');
  const app = requireStatus(await request('/app', { token: jwt }), 200, 'app identity');
  if (!Number.isSafeInteger(app.id) || String(app.id) !== expectedAppId)
    throw new Error('Authenticated app does not match the expected development review app');
  const installed = requireStatus(
    await request(`/app/installations/${installation}`, { token: jwt }),
    200,
    'installation',
  );
  if (
    !app.id ||
    installed.app_id !== app.id ||
    installed.account?.type !== 'Organization' ||
    installed.account?.login?.toLowerCase() !== owner.toLowerCase()
  )
    throw new Error('Installation does not belong to the configured app and sandbox organization');
  const repoInstallation = requireStatus(
    await request(`/repos/${repository}/installation`, { token: jwt }),
    200,
    'repository installation',
  );
  if (String(repoInstallation.id) !== installation)
    throw new Error('Repository is not in the configured installation');
  const minted = requireStatus(
    await request(`/app/installations/${installation}/access_tokens`, {
      method: 'POST',
      token: jwt,
      body: {},
    }),
    201,
    'token mint',
  );
  if (typeof minted.token !== 'string' || !minted.token)
    throw new Error('Missing installation token');
  const token = minted.token;
  const repo = requireStatus(
    await request(`/repos/${repository}`, { token }),
    200,
    'sandbox repository',
  );
  if (
    repo.full_name?.toLowerCase() !== repository.toLowerCase() ||
    repo.owner?.type !== 'Organization' ||
    repo.owner?.login?.toLowerCase() !== owner.toLowerCase() ||
    typeof repo.owner?.node_id !== 'string' ||
    !repo.owner.node_id
  )
    throw new Error('Sandbox repository identity mismatch');
  const title = `CTR permission probe ${randomUUID()}`;
  for (const kind of ['issues', 'milestones']) {
    const result = await request(`/repos/${repository}/${kind}`, {
      method: 'POST',
      token,
      body: { title },
    });
    if (result.status !== 403 || result.body?.message !== denial)
      throw new Error(
        `${kind} write was not explicitly refused for app permissions (HTTP ${result.status}); inspect sandbox for an unexpected object`,
      );
  }
  const project = await request('/graphql', {
    method: 'POST',
    token,
    body: {
      query:
        'mutation($ownerId: ID!, $title: String!) { createProjectV2(input: {ownerId: $ownerId, title: $title}) { projectV2 { id } } }',
      variables: { ownerId: repo.owner.node_id, title },
    },
  });
  if (
    project.status !== 200 ||
    project.body?.data?.createProjectV2 !== null ||
    !Array.isArray(project.body?.errors) ||
    project.body.errors.length !== 1 ||
    project.body.errors[0]?.type !== 'FORBIDDEN' ||
    project.body.errors[0]?.message !== denial ||
    !Array.isArray(project.body.errors[0]?.path) ||
    project.body.errors[0].path.length !== 1 ||
    project.body.errors[0].path[0] !== 'createProjectV2'
  )
    throw new Error(
      `Project write was not explicitly refused for app permissions (HTTP ${project.status}); inspect sandbox organization for an unexpected project`,
    );
}

async function githubRequest(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': 'ctr-review-permission-probe',
      'x-github-api-version': '2022-11-28',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (text.length > 1024 * 1024) throw new Error('GitHub response too large');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Invalid GitHub response');
  }
  return { status: response.status, body: parsed };
}

function appJwt(id, pem) {
  if (!id || !/^[A-Za-z0-9_.]{1,128}$/.test(id) || !pem)
    throw new Error('Missing app signing configuration');
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
    throw new Error('Invalid app signing key');
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const input = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: id })}`;
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const jwt = appJwt(
      process.env.CTR_REVIEW_APP_CLIENT_ID,
      process.env.CTR_REVIEW_APP_PRIVATE_KEY,
    );
    await probe(
      {
        expectedAppId: process.env.CTR_EXPECTED_REVIEW_APP_ID ?? '',
        installation: process.env.CTR_SANDBOX_INSTALLATION_ID ?? '',
        repository: process.env.CTR_SANDBOX_REPOSITORY ?? '',
        jwt,
      },
      githubRequest,
    );
    console.log('Issue, milestone and organization Project writes were refused.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Permission probe failed');
    process.exitCode = 1;
  }
}

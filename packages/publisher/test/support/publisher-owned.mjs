import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';
import { createCheckPublicationStore, openTenantDatabase } from '@ctr/db';
import { startReviewExecutionFixture } from '../../../db/test/support/review-execution-fixture.ts';
import { createCheckClientInternal } from '../../../github-app/src/check-client.ts';
import { createCheckDispatcher } from '../../src/dispatch.ts';

// No product credentials or GitHub writes: only the injected HTTP bridge can reach
// this server, and production's fixed-origin URL is asserted before forwarding.
const clean = [
  { path: 'src/safe.ts', content: 'export const answer = 42;\n' },
  { path: 'src/safe.test.ts', content: 'export const covered = true;\n' },
];
const installations = new Map();
const tokens = new Map();
const serverFailures = [];
let fixture;
let database;
let server;
let signingRoot;
let baseUrl;
let nextCheckId = 1000;
let preparedReceipts = 0;
let scenarios = 0;
let caught;

function send(response, status, body, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    Connection: 'close',
    ...headers,
  });
  response.end(JSON.stringify(body));
}
async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.byteLength;
    assert.ok(size <= 1_048_576, 'fixture request body exceeds its bound');
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
}
function jwt(request, publicKey) {
  assert.ok(request.headers.authorization?.startsWith('Bearer '), 'App JWT is required');
  const parts = request.headers.authorization.slice(7).split('.');
  assert.equal(parts.length, 3, 'App JWT must have three segments');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  assert.equal(header.alg, 'RS256');
  assert.equal(claims.iss, 'publisher-fixture-client');
  assert.ok(claims.iat <= Date.now() / 1000 && claims.exp > Date.now() / 1000);
  assert.ok(
    verify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      publicKey,
      Buffer.from(parts[2], 'base64url'),
    ),
    'App JWT signature must verify against the fixture key',
  );
}
function wireCheck(state, payload, overrides = {}) {
  const id = ++nextCheckId;
  return {
    ...payload,
    id,
    app: { id: 81 },
    html_url: `https://github.com/fixture/repo/runs/${id}`,
    ...overrides,
  };
}

try {
  signingRoot = await mkdtemp(join(tmpdir(), 'ctr-publisher-key-'));
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPath = join(signingRoot, 'app.pem');
  await writeFile(keyPath, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
  });
  const environment = {
    CTR_REVIEW_APP_CLIENT_ID: 'publisher-fixture-client',
    CTR_REVIEW_APP_PRIVATE_KEY_PATH: keyPath,
  };
  server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url, 'http://fixture.invalid');
      const body = await readBody(request);
      if (request.method === 'GET' && url.pathname === '/app') {
        jwt(request, keys.publicKey);
        return send(response, 200, { id: 81 });
      }
      const mint = /^\/app\/installations\/([0-9]+)\/access_tokens$/.exec(url.pathname);
      if (request.method === 'POST' && mint) {
        jwt(request, keys.publicKey);
        const state = installations.get(Number(mint[1]));
        assert.ok(state, 'Only an explicitly provisioned installation can mint a token');
        assert.deepEqual(body, {
          repository_ids: [state.repositoryId],
          permissions: { checks: 'write', pull_requests: 'read' },
        });
        const token = `ghs_${state.installationId}_${'a'.repeat(180)}.${'b'.repeat(180)}.${'c'.repeat(150)}-_`;
        tokens.set(token, state);
        return send(response, 201, {
          token,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { checks: 'write', pull_requests: 'read', metadata: 'read' },
          repositories: [{ id: state.repositoryId }],
        });
      }
      const state = tokens.get(request.headers.authorization?.slice(7));
      assert.ok(state, 'Only a repository-scoped installation token may call the fixture API');
      assert.equal(request.headers['x-github-api-version'], '2026-03-10');
      if (request.method === 'GET' && url.pathname === '/repos/fixture/repo/pulls/1') {
        return send(response, 200, {
          number: 1,
          state: state.openState,
          head: { sha: state.head },
          base: { repo: { id: state.repositoryId } },
        });
      }
      if (
        request.method === 'GET' &&
        /^\/repos\/fixture\/repo\/commits\/[a-f0-9]{40}\/check-runs$/.test(url.pathname)
      ) {
        assert.equal(url.searchParams.get('filter'), 'all');
        assert.equal(url.searchParams.get('per_page'), '100');
        const page = Number(url.searchParams.get('page'));
        assert.ok(Number.isSafeInteger(page) && page >= 1);
        return send(response, 200, {
          total_count: state.checks.length,
          check_runs: state.checks.slice((page - 1) * 100, page * 100),
        });
      }
      if (request.method === 'POST' && url.pathname === '/repos/fixture/repo/check-runs') {
        state.posts++;
        if (state.rejectNext) {
          state.rejectNext = false;
          return send(
            response,
            429,
            { message: 'Fixture throttling' },
            {
              'Retry-After': String(state.retryAfterSeconds),
            },
          );
        }
        assert.equal(body.head_sha, state.expectedHeadSha);
        assert.equal(body.status, 'completed');
        assert.equal(body.name, 'CompleteTech Review');
        const check = wireCheck(state, body);
        state.checks.push(check);
        state.accepted++;
        if (state.pauseCreate) await state.pauseCreate();
        if (state.dropNext) {
          state.dropNext = false;
          request.socket.destroy();
          return;
        }
        return send(response, 201, check);
      }
      const readback = /^\/repos\/fixture\/repo\/check-runs\/([0-9]+)$/.exec(url.pathname);
      if (request.method === 'GET' && readback) {
        const check = state.checks.find((item) => item.id === Number(readback[1]));
        assert.ok(check, 'Readback must address a check already accepted by this installation');
        return send(response, 200, check);
      }
      throw new Error('Unexpected fixture API operation');
    })().catch((error) => {
      serverFailures.push(error);
      if (!response.headersSent)
        send(response, 500, { message: 'Fixture protocol assertion failed' });
      else response.destroy();
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const preloadPath = join(signingRoot, 'loopback-preload.mjs');
  // This owned preload is test-only. The actual command retains its production
  // transport and fixed GitHub origin; no endpoint override enters product code.
  await writeFile(
    preloadPath,
    `
import assert from 'node:assert/strict';
import { URL } from 'node:url';
const originalFetch = globalThis.fetch;
globalThis.fetch = (input,init) => {
  const target = new URL(String(input));
  assert.equal(target.origin,'https://api.github.com');
  assert.equal(init.redirect,'manual');
  return originalFetch(${JSON.stringify(baseUrl)} + target.pathname + target.search, {
    ...init, headers:{...init.headers,Connection:'close'},
  });
};
`,
    { mode: 0o600 },
  );
  const transport = (input, init) => {
    const target = new URL(String(input));
    assert.equal(
      target.origin,
      'https://api.github.com',
      'Production API origin must remain fixed',
    );
    assert.equal(init.redirect, 'manual', 'Credential-bearing redirects must remain disabled');
    return globalThis.fetch(`${baseUrl}${target.pathname}${target.search}`, {
      ...init,
      headers: { ...init.headers, Connection: 'close' },
    });
  };

  fixture = await startReviewExecutionFixture();
  const password = randomUUID();
  await fixture.postgres.admin.query(
    `CREATE ROLE joined_publisher_service LOGIN PASSWORD '${password}'`,
  );
  await fixture.postgres.admin.query(
    `GRANT USAGE ON SCHEMA "${fixture.schema}" TO joined_publisher_service`,
  );
  // PostgreSQL row-locking reads require UPDATE privilege as well as SELECT.
  // Mutation of operator identity and immutable evidence is separately trigger-guarded.
  for (const name of [
    'review_runs',
    'review_execution_evidence',
    'repositories',
    'pull_requests',
    'repository_installation_bindings',
    'installations',
  ]) {
    await fixture.postgres.admin.query(
      `GRANT SELECT,UPDATE ON ${fixture.table(name)} TO joined_publisher_service`,
    );
  }
  for (const name of ['github_publications', 'review_checks', 'check_publication_dispatch']) {
    await fixture.postgres.admin.query(
      `GRANT SELECT,INSERT,UPDATE ON ${fixture.table(name)} TO joined_publisher_service`,
    );
  }
  const connection = new URL(fixture.serviceConnectionString);
  connection.username = 'joined_publisher_service';
  connection.password = password;
  database = openTenantDatabase({
    connectionString: connection.href,
    schema: fixture.schema,
    maxConnections: 2,
  });
  const store = createCheckPublicationStore(database);
  const dispatch = createCheckDispatcher(store, (binding) =>
    createCheckClientInternal(binding, environment, transport),
  );
  const workerDirectory = fileURLToPath(new URL('../../../../apps/worker/', import.meta.url));
  const workerCommand = fileURLToPath(
    new URL('../../../../apps/worker/src/execute-mock.ts', import.meta.url),
  );
  const publisherDirectory = fileURLToPath(new URL('../../', import.meta.url));
  const publisherCommand = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
  async function publisherCli(command, options) {
    const imports = command === 'dispatch' ? ['--import', preloadPath] : [];
    const args = [
      ...imports,
      '--import',
      'tsx',
      publisherCommand,
      command,
      options.tenantId,
      options.runId,
    ];
    const childOptions = {
      cwd: publisherDirectory,
      timeout: 20_000,
      maxBuffer: 16_384,
      env: {
        ...process.env,
        ...environment,
        NODE_ENV: 'test',
        PUBLISHER_TENANT_DATABASE_URL: connection.href,
        PUBLISHER_DATABASE_SCHEMA: fixture.schema,
        PUBLISHER_DASHBOARD_URL: 'https://dashboard.example/',
      },
    };
    try {
      return { ...(await promisify(execFile)(process.execPath, args, childOptions)), code: 0 };
    } catch (error) {
      if (typeof error.code !== 'number' || error.signal || error.killed) throw error;
      return { stdout: error.stdout, stderr: error.stderr, code: error.code };
    }
  }

  async function seedRun() {
    const seed = await fixture.seed(clean);
    const binding = await fixture.postgres.admin.query(
      `SELECT repo.id AS repository_id,repo.organization_id,repo.github_repo_id,i.id AS installation_id,i.github_installation_id
       FROM ${fixture.table('review_runs')} r JOIN ${fixture.table('repositories')} repo ON repo.id=r.repository_id
       JOIN ${fixture.table('installations')} i ON i.id=repo.installation_id WHERE r.id=$1`,
      [seed.runId],
    );
    const row = binding.rows[0];
    await fixture.postgres.admin.query(
      `UPDATE ${fixture.table('installations')} SET app_namespace='review',github_app_id=81 WHERE id=$1`,
      [row.installation_id],
    );
    await fixture.postgres.admin.query(
      `INSERT INTO ${fixture.table('repository_installation_bindings')}(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id)
       VALUES($1,$2,$3,$4,'review',81)`,
      [seed.tenantId, row.repository_id, row.installation_id, row.organization_id],
    );
    const result = await promisify(execFile)(
      process.execPath,
      [
        '--import',
        'tsx',
        workerCommand,
        seed.runId,
        seed.expectedHeadSha,
        seed.expectedRepository,
        String(seed.expectedPullRequestNumber),
        '--mock',
      ],
      {
        cwd: workerDirectory,
        timeout: 20_000,
        maxBuffer: 16_384,
        env: {
          ...process.env,
          NODE_ENV: 'test',
          CTR_REVIEW_EXECUTION_MODE: 'mock',
          CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
          CTR_MOCK_TENANT_ID: seed.tenantId,
          CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
          CTR_MOCK_TIMEOUT_MS: '10000',
        },
      },
    );
    assert.equal(result.stderr, '');
    const execution = JSON.parse(result.stdout);
    assert.equal(
      execution.status,
      'completed',
      'The actual worker command must complete before publication',
    );
    assert.equal(execution.decision, 'non_blocking');
    const receipt = await fixture.postgres.admin.query(
      `SELECT execution_status,outcome FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
      [seed.runId],
    );
    assert.equal(receipt.rows[0].execution_status, 'completed');
    assert.equal(receipt.rows[0].outcome.publication.dryRun, true);
    const state = {
      ...seed,
      installationId: Number(row.github_installation_id),
      repositoryId: Number(row.github_repo_id),
      head: seed.expectedHeadSha,
      openState: 'open',
      checks: [],
      posts: 0,
      accepted: 0,
      dropNext: false,
      rejectNext: false,
      retryAfterSeconds: 2,
    };
    installations.set(state.installationId, state);
    preparedReceipts++;
    return {
      state,
      options: {
        tenantId: seed.tenantId,
        runId: seed.runId,
        detailsUrl: `https://dashboard.example/runs/${seed.runId}`,
      },
      publication: receipt.rows[0].outcome.publication,
    };
  }
  async function expire(publicationId) {
    await fixture.postgres.admin.query(
      `UPDATE ${fixture.table('check_publication_dispatch')} SET lease_until=CASE WHEN lease_owner IS NULL THEN NULL ELSE clock_timestamp()-interval '1 second' END,
       next_attempt_at=clock_timestamp()-interval '1 second' WHERE publication_id=$1`,
      [publicationId],
    );
  }
  async function phase(options, publicationId) {
    return (await store.read({ tenantId: options.tenantId, publicationId })).phase;
  }

  // Actual worker command -> immutable receipt -> first completed check -> replay.
  const normal = await seedRun();
  const cli = await publisherCli('dispatch', normal.options);
  assert.equal(cli.code, 0, 'Actual publisher CLI must report confirmed completion');
  assert.equal(cli.stderr, '');
  const first = JSON.parse(cli.stdout);
  assert.equal(first.state, 'published');
  assert.equal((await dispatch(normal.options)).remoteId, first.remoteId);
  assert.equal(normal.state.posts, 1);
  assert.deepEqual(normal.state.checks[0].output, normal.publication.check.output);
  assert.equal(normal.state.checks[0].conclusion, normal.publication.check.conclusion);
  scenarios++;

  // Remote creation/readback succeeded, then local durable completion fails. The
  // persisted sending lease is recovered by reading the app-owned marker, not POST.
  const crash = await seedRun();
  let injectFailure = true;
  const failingStore = {
    ...store,
    finish: async (claim, result, signal) => {
      if (injectFailure && result.kind === 'published') {
        injectFailure = false;
        throw new Error('Injected crash before local record');
      }
      return store.finish(claim, result, signal);
    },
  };
  const crashDispatch = createCheckDispatcher(failingStore, (binding) =>
    createCheckClientInternal(binding, environment, transport),
  );
  await assert.rejects(crashDispatch(crash.options), /Check dispatch database/);
  const crashIntent = await store.prepare(crash.options);
  assert.equal(await phase(crash.options, crashIntent.publicationId), 'sending');
  await expire(crashIntent.publicationId);
  assert.equal((await dispatch(crash.options)).state, 'published');
  assert.equal(crash.state.posts, 1);
  assert.equal(crash.state.accepted, 1);
  scenarios++;

  const lostResponse = await seedRun();
  lostResponse.state.dropNext = true;
  const lost = await dispatch(lostResponse.options);
  assert.equal(lost.state, 'uncertain');
  assert.equal((await dispatch(lostResponse.options)).state, 'published');
  assert.equal(lostResponse.state.posts, 1);
  scenarios++;

  // An abandoned sending lease can mean a crash before POST or an invisible
  // accepted response. Absence never grants permission for another create.
  const absent = await seedRun();
  const absentIntent = await store.prepare(absent.options);
  const absentClaim = await store.claim({
    tenantId: absent.options.tenantId,
    publicationId: absentIntent.publicationId,
  });
  assert.ok(absentClaim?.permitsCreate);
  await expire(absentIntent.publicationId);
  assert.equal((await dispatch(absent.options)).state, 'uncertain');
  assert.equal(absent.state.posts, 0);
  scenarios++;

  const otherApp = await seedRun();
  const otherIntent = await store.prepare(otherApp.options);
  otherApp.state.checks.push(wireCheck(otherApp.state, otherIntent.payload, { app: { id: 82 } }));
  const otherClaim = await store.claim({
    tenantId: otherApp.options.tenantId,
    publicationId: otherIntent.publicationId,
  });
  await store.finish(otherClaim, { kind: 'uncertain' });
  assert.equal((await dispatch(otherApp.options)).state, 'uncertain');
  assert.equal(otherApp.state.posts, 0);
  assert.equal(otherApp.state.checks[0].app.id, 82);
  scenarios++;

  const wrongHead = await seedRun();
  const wrongIntent = await store.prepare(wrongHead.options);
  wrongHead.state.checks.push(
    wireCheck(wrongHead.state, wrongIntent.payload, { head_sha: 'b'.repeat(40) }),
  );
  const wrongClaim = await store.claim({
    tenantId: wrongHead.options.tenantId,
    publicationId: wrongIntent.publicationId,
  });
  await store.finish(wrongClaim, { kind: 'uncertain' });
  assert.equal((await dispatch(wrongHead.options)).state, 'uncertain');
  assert.equal(wrongHead.state.posts, 0);
  scenarios++;

  const throttled = await seedRun();
  throttled.state.rejectNext = true;
  throttled.state.retryAfterSeconds = 86401;
  const observed = (await fixture.postgres.admin.query('SELECT clock_timestamp() AS observed'))
    .rows[0].observed;
  const delayed = await dispatch(throttled.options);
  assert.equal(delayed.state, 'deferred');
  assert.equal((await dispatch(throttled.options)).state, 'busy');
  const delay = await fixture.postgres.admin.query(
    `SELECT phase,next_attempt_at>clock_timestamp() AS deferred,
      next_attempt_at >= $2::timestamptz + $3::double precision * interval '1 second' AS full_delay
      FROM ${fixture.table('check_publication_dispatch')} WHERE publication_id=$1`,
    [delayed.publicationId, observed, throttled.state.retryAfterSeconds],
  );
  assert.equal(delay.rows[0].phase, 'prepared');
  assert.equal(delay.rows[0].deferred, true);
  assert.equal(
    delay.rows[0].full_delay,
    true,
    'Retry-After must not be shortened to the old one-day cap',
  );
  assert.equal(throttled.state.accepted, 0);
  // Abandon through the actual CLI while the future due time remains untouched.
  // Terminal operator cancellation must not wait a day or reset create eligibility.
  const abandoned = await publisherCli('abandon', throttled.options);
  assert.equal(abandoned.code, 2, 'Cancelled is a nonpassing command disposition');
  assert.equal(abandoned.stderr, '');
  assert.equal(JSON.parse(abandoned.stdout).state, 'cancelled');
  assert.equal(await phase(throttled.options, delayed.publicationId), 'cancelled');
  assert.equal(
    await store.claim({
      tenantId: throttled.options.tenantId,
      publicationId: delayed.publicationId,
    }),
    null,
  );
  assert.equal(throttled.state.posts, 1);
  assert.equal(throttled.state.accepted, 0);
  scenarios++;

  const stale = await seedRun();
  stale.state.head = 'b'.repeat(40);
  assert.equal((await dispatch(stale.options)).state, 'stale');
  assert.equal(stale.state.posts, 0);
  scenarios++;

  // The stored PR remains open and the SHA still matches. The live GitHub state
  // independently prevents publishing a newly closed PR.
  const closed = await seedRun();
  closed.state.openState = 'closed';
  assert.equal((await dispatch(closed.options)).state, 'stale');
  assert.equal(closed.state.posts, 0);
  scenarios++;

  // Hold one actual HTTP request open while the second dispatcher claims the same
  // durable intent; this proves exclusion without relying on scheduler timing.
  const concurrent = await seedRun();
  let entered;
  let release;
  const createEntered = new Promise((resolve) => {
    entered = resolve;
  });
  const createRelease = new Promise((resolve) => {
    release = resolve;
  });
  concurrent.state.pauseCreate = async () => {
    entered();
    await createRelease;
  };
  const firstConcurrent = dispatch(concurrent.options);
  try {
    await Promise.race([
      createEntered,
      firstConcurrent.then(() => {
        throw new Error('First dispatch did not enter create');
      }),
    ]);
    assert.equal((await dispatch(concurrent.options)).state, 'busy');
  } finally {
    release();
  }
  assert.equal((await firstConcurrent).state, 'published');
  assert.equal(concurrent.state.posts, 1);
  assert.equal(concurrent.state.accepted, 1);
  scenarios++;

  assert.equal(serverFailures.length, 0, 'All loopback protocol assertions must pass');
  assert.equal(preparedReceipts, 10);
  assert.equal(scenarios, 10);
  process.stdout.write('publisher joined: 10 actual worker receipts; 10 guarded scenarios\n');
} catch (error) {
  caught = error;
} finally {
  const cleanup = [];
  if (database) cleanup.push(database.close());
  if (server) {
    server.closeAllConnections();
    cleanup.push(
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
    );
  }
  const cleanupResults = await Promise.allSettled(cleanup);
  if (fixture) {
    try {
      await fixture.close();
    } catch (error) {
      caught ??= error;
    }
  }
  if (signingRoot) {
    try {
      await rm(signingRoot, { recursive: true, force: true });
    } catch (error) {
      caught ??= error;
    }
  }
  for (const result of cleanupResults) if (result.status === 'rejected') caught ??= result.reason;
}
if (caught) throw caught;

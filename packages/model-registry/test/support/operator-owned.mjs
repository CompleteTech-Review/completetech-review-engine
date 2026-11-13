import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';
import { runMigrations } from '@ctr/db';
import { startDisposablePostgres } from '../../../db/test/support/disposable-postgres.ts';

const execute = promisify(execFile);
const controller = new globalThis.AbortController();
const cancel = () => controller.abort();
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);

const tenantA = randomUUID();
const tenantB = randomUUID();
const role = `registry_cli_${randomUUID().replaceAll('-', '')}`;
const password = randomUUID();
const connection = {
  id: randomUUID(),
  version: 1,
  providerId: 'mock',
  endpointOrigin: 'mock://local',
  vaultReference: 'vault://integration/credentialless-mock',
};
const model = {
  id: randomUUID(),
  version: 1,
  connectionId: connection.id,
  connectionVersion: connection.version,
  modelAlias: 'persisted-cli-model-alias',
  capabilities: { streaming: true, structuredOutput: true },
  contextWindow: 4096,
  maxOutputTokens: 128,
  promptCompatibility: 'plain-text/v1',
};
const reference = { modelId: model.id, modelVersion: model.version };
const invocation = {
  reference,
  request: {
    messages: [{ role: 'user', content: 'A bounded synthetic registry test.' }],
    promptCompatibility: 'plain-text/v1',
  },
};
const script = fileURLToPath(new URL('../../src/operator.ts', import.meta.url));
let fixture;
let inputRoot;
let sequence = 0;
let connectionString;

/** Child-process errors retain stderr; preserve only bounded failure classification. */
class RegistryHarnessProcessError extends Error {
  constructor(error, cancelled) {
    super(
      cancelled
        ? 'registry fixture cancelled'
        : 'registry operator process did not finish normally',
      {
        cause: Object.freeze({
          code: Number.isInteger(error?.code) ? error.code : 'unknown',
          cancelled,
        }),
      },
    );
    this.name = 'RegistryHarnessProcessError';
  }
}

async function command(name, input, { tenant = tenantA, missingCredentials = false } = {}) {
  if (controller.signal.aborted) throw new Error('registry fixture cancelled');
  const path = join(inputRoot, `command-${sequence++}.json`);
  await writeFile(path, JSON.stringify(input), { mode: 0o600 });
  const env = {
    ...process.env,
    REGISTRY_DATABASE_URL: connectionString,
    REGISTRY_DATABASE_SCHEMA: fixture.schema,
  };
  // Neither legacy DATABASE_URL nor an inherited operator URL can fill this gap.
  if (missingCredentials) delete env.REGISTRY_DATABASE_URL;
  try {
    const result = await execute(
      process.execPath,
      ['--import', 'tsx', script, name, tenant, path],
      {
        timeout: 10_000,
        maxBuffer: 65_536,
        env,
        signal: controller.signal,
      },
    );
    return { code: 0, ...result };
  } catch (error) {
    if (controller.signal.aborted || typeof error.code !== 'number')
      throw new RegistryHarnessProcessError(error, controller.signal.aborted);
    return {
      code: error.code,
      stdout: String(error.stdout ?? ''),
      stderr: String(error.stderr ?? ''),
    };
  }
}

async function success(name, input, options) {
  const result = await command(name, input, options);
  assert.equal(result.code, 0, 'operator command must succeed');
  assert.equal(result.stderr, '', 'successful operator must have no diagnostics');
  return JSON.parse(result.stdout);
}

async function failure(name, input, options) {
  const result = await command(name, input, options);
  assert.equal(result.code, 1, 'unusable selection must fail');
  assert.equal(result.stdout, '', 'failure must not publish a success result');
  assert.equal(result.stderr, 'Registry operator failed; no success is recorded.\n');
  for (const secret of [password, connectionString, connection.vaultReference]) {
    assert.equal(
      result.stderr.includes(secret),
      false,
      'failure diagnostics must omit sensitive configuration',
    );
  }
}

try {
  inputRoot = await mkdtemp(join(tmpdir(), 'ctr-registry-cli-'));
  fixture = await startDisposablePostgres();
  const migrations = fileURLToPath(new URL('../../../db/migrations/', import.meta.url));
  await runMigrations(fixture.worker, { directory: migrations, schema: fixture.schema });
  await fixture.admin.query(
    `INSERT INTO "${fixture.schema}".tenants(id,slug,name) VALUES ($1,'registry-cli-a','A'),($2,'registry-cli-b','B')`,
    [tenantA, tenantB],
  );
  await fixture.admin.query(
    `CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
  );
  await fixture.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO "${role}"`);
  for (const table of [
    'provider_connection_versions',
    'provider_connection_states',
    'model_registry_versions',
    'model_registry_states',
  ]) {
    await fixture.admin.query(
      `GRANT SELECT,INSERT,UPDATE,DELETE ON "${fixture.schema}"."${table}" TO "${role}"`,
    );
  }
  await fixture.admin.query(
    `GRANT SELECT ON "${fixture.schema}".provider_activation_reviews TO "${role}"`,
  );
  const url = new URL('postgresql://localhost/postgres');
  url.username = role;
  url.password = password;
  url.searchParams.set('host', String(fixture.worker.options.host));
  url.searchParams.set('port', String(fixture.worker.options.port));
  connectionString = url.toString();

  const registeredConnection = await success('connection', connection);
  assert.equal(registeredConnection.enabled, false);
  assert.equal(registeredConnection.revoked, false);
  assert.match(registeredConnection.providerFingerprint, /^sha256:[0-9a-f]{64}$/);
  const registeredModel = await success('model', model);
  assert.deepEqual(registeredModel.health, {
    status: 'unknown',
    checkedAt: null,
    validUntil: null,
  });
  assert.equal(registeredModel.enabled, false);
  const firstRead = await success('read', reference);
  assert.equal(firstRead.model.modelAlias, model.modelAlias);
  assert.equal(firstRead.model.connectionId, connection.id);
  assert.equal(firstRead.connection.vaultReference, connection.vaultReference);
  assert.equal(await success('read', reference, { tenant: tenantB }), null);
  await failure('invoke', invocation, { tenant: tenantB });
  await failure('invoke', invocation); // Default-disabled records cannot reach even a mock adapter.
  await success('enable-connection', { id: connection.id, version: 1, enabled: true });
  await success('enable-model', { id: model.id, version: 1, enabled: true });
  await failure('invoke', invocation); // Unknown health is not a passing probe.

  const probe = await success('probe', reference);
  assert.deepEqual(probe, { mode: 'mock', liveProvider: false, health: 'healthy', ...reference });
  const observed = await success('read', reference);
  assert.equal(observed.model.health.status, 'healthy');
  assert.ok(
    Date.parse(observed.model.health.validUntil) > Date.parse(observed.model.health.checkedAt),
  );
  assert.equal(
    Date.parse(observed.model.health.validUntil) - Date.parse(observed.model.health.checkedAt),
    300_000,
  );
  const response = await success('invoke', invocation);
  assert.equal(response.mode, 'mock');
  assert.equal(response.liveProvider, false);
  assert.equal(response.response.provider, 'mock');
  assert.equal(response.response.model, model.modelAlias);
  assert.equal(response.response.text, 'mock registry response; no live inference');
  assert.equal(response.response.usage.outputTokens, 1);
  await failure('invoke', { ...invocation, reference: { ...reference, modelVersion: 2 } });
  await failure('invoke', invocation, { missingCredentials: true });
  await failure('connection', {
    ...connection,
    vaultReference: 'vault://different/immutable-reference',
  });

  await success('enable-connection', { id: connection.id, version: 1, enabled: false });
  await failure('invoke', invocation);
  await success('enable-connection', { id: connection.id, version: 1, enabled: true });

  await success('enable-model', { id: model.id, version: 1, enabled: false });
  await failure('invoke', invocation);
  await success('enable-model', { id: model.id, version: 1, enabled: true });
  // Keep the original observation and shorten only its validity, without sleeping or changing clocks.
  await fixture.admin.query(
    `UPDATE "${fixture.schema}".model_registry_states SET valid_until=checked_at+interval '1 millisecond' WHERE tenant_id=$1 AND id=$2 AND version=1`,
    [tenantA, model.id],
  );
  await failure('invoke', invocation);
  await success('probe', reference);
  await success('revoke', { id: connection.id, version: 1 });
  await failure('invoke', invocation);
  await failure('enable-connection', { id: connection.id, version: 1, enabled: true });
  const replay = await success('connection', connection);
  assert.equal(replay.revoked, true, 'idempotent registration must not reset permanent revocation');
  assert.equal(replay.enabled, false);

  const counts = await fixture.admin.query(
    `SELECT (SELECT count(*)::int FROM "${fixture.schema}".provider_connection_versions) AS connections,
      (SELECT count(*)::int FROM "${fixture.schema}".model_registry_versions) AS models`,
  );
  assert.deepEqual(counts.rows, [{ connections: 1, models: 1 }]);
} finally {
  await fixture?.close();
  if (inputRoot) await rm(inputRoot, { recursive: true, force: true });
  process.off('SIGINT', cancel);
  process.off('SIGTERM', cancel);
}
if (controller.signal.aborted) throw new Error('registry fixture did not complete');
process.stdout.write(
  'registry CLI: persisted exact version, mock invocation, tenant isolation and fail-closed states verified\n',
);

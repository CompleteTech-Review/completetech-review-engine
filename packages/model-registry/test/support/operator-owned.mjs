import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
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
const diagnosticCanaries = [password];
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
const preload = fileURLToPath(new URL('./managed-fetch-preload.mjs', import.meta.url));
let fixture;
let inputRoot;
let sequence = 0;
let connectionString;
let vendorServer;
let managedEnvironment;
const managedEnvironmentNames = [
  'REGISTRY_PROVIDER_MODE',
  'REGISTRY_ANTHROPIC_CONTRACT_VERSION',
  'REGISTRY_ANTHROPIC_CONTRACT_SHA256',
  'REGISTRY_CREDENTIAL_REFERENCE',
  'REGISTRY_CREDENTIAL_FILE',
  'CTR_REGISTRY_TEST_VENDOR_URL',
];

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

async function command(
  name,
  input,
  { tenant = tenantA, missingCredentials = false, managed = false } = {},
) {
  if (controller.signal.aborted) throw new Error('registry fixture cancelled');
  const path = join(inputRoot, `command-${sequence++}.json`);
  await writeFile(path, JSON.stringify(input), { mode: 0o600 });
  const env = {
    ...process.env,
    REGISTRY_DATABASE_URL: connectionString,
    REGISTRY_DATABASE_SCHEMA: fixture.schema,
  };
  for (const key of managedEnvironmentNames) delete env[key];
  if (managed) Object.assign(env, managedEnvironment);
  // Neither legacy DATABASE_URL nor an inherited operator URL can fill this gap.
  if (missingCredentials) delete env.REGISTRY_DATABASE_URL;
  try {
    const result = await execute(
      process.execPath,
      ['--import', 'tsx', ...(managed ? ['--import', preload] : []), script, name, tenant, path],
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
  assert.equal(result.stderr === '', true, 'successful operator must have no diagnostics');
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new RegistryHarnessProcessError(error, false);
  }
}

async function failure(name, input, options) {
  const result = await command(name, input, options);
  assert.equal(result.code, 1, 'unusable selection must fail');
  assert.equal(result.stdout.length, 0, 'failure must not publish a success result');
  assert.equal(
    result.stderr === 'Registry operator failed; no success is recorded.\n',
    true,
    'failure diagnostics must be sanitized',
  );
  for (const secret of diagnosticCanaries) {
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
    'model_probe_receipts',
  ]) {
    await fixture.admin.query(
      `GRANT SELECT,INSERT,UPDATE,DELETE ON "${fixture.schema}"."${table}" TO "${role}"`,
    );
  }
  await fixture.admin.query(
    `GRANT SELECT ON "${fixture.schema}".provider_activation_reviews TO "${role}"`,
  );
  await fixture.admin.query(
    `GRANT EXECUTE ON FUNCTION "${fixture.schema}".subscription_read_configuration(uuid,text), "${fixture.schema}".subscription_read_review(uuid,text), "${fixture.schema}".subscription_enable_connector(uuid,text,bigint,bigint,text), "${fixture.schema}".subscription_connector_effective(uuid,text) TO "${role}"`,
  );
  const url = new URL('postgresql://localhost/postgres');
  url.username = role;
  url.password = password;
  url.searchParams.set('host', String(fixture.worker.options.host));
  url.searchParams.set('port', String(fixture.worker.options.port));
  connectionString = url.toString();
  diagnosticCanaries.push(connectionString, connection.vaultReference);

  // Synthetic subscription authority, provisioned by the fixture owner only.
  const subscriptionId = 'synthetic-subscription';
  const subscriptionInput = { connectorId: subscriptionId, idempotencyKey: 'synthetic-retry-1' };
  await fixture.admin.query(
    `INSERT INTO "${fixture.schema}".subscription_connector_configurations
     (tenant_id, connector_id, provider, terms_version, revision)
     VALUES ($1,$3,'synthetic-provider','synthetic-v1',1),($2,$3,'synthetic-provider','synthetic-v1',1)`,
    [tenantA, tenantB, subscriptionId],
  );
  await fixture.admin.query(
    `INSERT INTO "${fixture.schema}".subscription_operator_authorizations (tenant_id, role_oid, role_name, enabled)
     SELECT $1, oid, rolname, true FROM pg_catalog.pg_roles WHERE rolname=$2`,
    [tenantA, role],
  );
  await failure('enable-subscription', subscriptionInput); // Missing review.
  await fixture.admin.query(
    `INSERT INTO "${fixture.schema}".subscription_terms_reviews
     (tenant_id,connector_id,id,connector_revision,provider,terms_version,decision,reviewed_by,reviewed_at,expires_at,revision)
     VALUES ($1,$3,'synthetic-review',1,'synthetic-provider','synthetic-v1','approved','synthetic-reviewer',now()-interval '1 minute',now()+interval '1 hour',1),
            ($2,$3,'synthetic-review',1,'synthetic-provider','synthetic-v1','approved','synthetic-reviewer',now()-interval '1 minute',now()+interval '1 hour',1)`,
    [tenantA, tenantB, subscriptionId],
  );
  await failure('enable-subscription', subscriptionInput, { tenant: tenantB }); // Login lacks tenant B authorization.
  await fixture.admin.query(
    `INSERT INTO "${fixture.schema}".subscription_connector_configurations (tenant_id,connector_id,provider,terms_version,revision) VALUES ($1,'tenant-a-only','synthetic-provider','synthetic-v1',1)`,
    [tenantA],
  );
  await failure(
    'enable-subscription',
    { ...subscriptionInput, connectorId: 'tenant-a-only' },
    { tenant: tenantB },
  );
  assert.deepEqual(await success('enable-subscription', subscriptionInput), { enabled: true });
  assert.deepEqual(await success('enable-subscription', subscriptionInput), { enabled: true }); // Idempotent retry.
  await fixture.admin.query(
    `UPDATE "${fixture.schema}".subscription_terms_reviews SET decision='revoked',revision=2 WHERE tenant_id=$1 AND connector_id=$2`,
    [tenantA, subscriptionId],
  );
  await failure('enable-subscription', subscriptionInput);
  await fixture.admin.query(
    `UPDATE "${fixture.schema}".subscription_terms_reviews SET decision='approved', reviewed_at=now()-interval '2 hours', expires_at=now()-interval '1 hour', revision=3 WHERE tenant_id=$1 AND connector_id=$2`,
    [tenantA, subscriptionId],
  );
  await failure('enable-subscription', subscriptionInput);
  await fixture.admin.query(
    `UPDATE "${fixture.schema}".subscription_terms_reviews SET reviewed_at=now()-interval '1 minute', expires_at=now()+interval '1 hour', connector_revision=2, revision=4 WHERE tenant_id=$1 AND connector_id=$2`,
    [tenantA, subscriptionId],
  );
  await failure('enable-subscription', subscriptionInput); // Review no longer matches configuration revision.

  // The normal registry pool rejects all security-definer privileges; the
  // subscription operator uses its own dedicated login in deployment.
  await fixture.admin.query(
    `REVOKE EXECUTE ON FUNCTION "${fixture.schema}".subscription_read_configuration(uuid,text), "${fixture.schema}".subscription_read_review(uuid,text), "${fixture.schema}".subscription_enable_connector(uuid,text,bigint,bigint,text), "${fixture.schema}".subscription_connector_effective(uuid,text) FROM "${role}"`,
  );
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

  // Managed production composition, routed only by an explicit test preload to our
  // owned HTTP fixture. This is synthetic protocol evidence, never live approval.
  const managedConnection = {
    ...connection,
    id: randomUUID(),
    providerId: 'anthropic',
    endpointOrigin: 'https://api.anthropic.com',
    vaultReference: 'vault://integration/anthropic-commercial-api',
  };
  const managedModel = {
    ...model,
    id: randomUUID(),
    connectionId: managedConnection.id,
    modelAlias: 'claude-sonnet-4-6',
  };
  const managedReference = { modelId: managedModel.id, modelVersion: 1 };
  const managedInvocation = { ...invocation, reference: managedReference };
  const syntheticKey = 'synthetic-registry-managed-api-key-not-a-commercial-key';
  diagnosticCanaries.push(syntheticKey, managedConnection.vaultReference);
  const credentialFile = join(inputRoot, 'synthetic-managed-credential');
  await writeFile(credentialFile, syntheticKey, { mode: 0o600 });
  const contractVersion = 'synthetic-test-contract/v1';
  const contractSha256 = `sha256:${createHash('sha256').update('synthetic registry terms fixture, not actual approval').digest('hex')}`;
  const received = [];
  const protocolFailures = [];
  let requestCount = 0;
  const message = (text, streamed = false) => ({
    id: 'msg_registry_fixture',
    type: 'message',
    role: 'assistant',
    model: managedModel.modelAlias,
    content: streamed ? [] : [{ type: 'text', text }],
    stop_reason: streamed ? null : 'end_turn',
    usage: { input_tokens: 2, output_tokens: streamed ? 0 : 3 },
  });
  const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  vendorServer = createServer((request, response) => {
    requestCount += 1;
    void (async () => {
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 1_000_000) throw new Error('oversized synthetic request');
      }
      const input = JSON.parse(body);
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/v1/messages');
      assert.equal(
        request.headers['x-api-key'] === syntheticKey,
        true,
        'synthetic credential mismatch',
      );
      assert.equal(request.headers['anthropic-version'], '2026-10-21');
      assert.equal(input.model, managedModel.modelAlias);
      if (input.stream) {
        received.push('stream');
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(
          event('message_start', { message: message('', true) }) +
            event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
            event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } }) +
            event('content_block_stop', { index: 0 }) +
            event('message_delta', {
              delta: { stop_reason: 'end_turn' },
              usage: { output_tokens: 3 },
            }) +
            event('message_stop', {}),
        );
      } else {
        const structured = input.output_config !== undefined;
        received.push(structured ? 'structured' : 'plain');
        if (structured) assert.equal(input.output_config.format.type, 'json_schema');
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify(
            message(structured ? '{"verdict":"ok"}' : 'owned managed adapter response'),
          ),
        );
      }
    })().catch(() => {
      protocolFailures.push('synthetic provider protocol failed');
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise((resolve, reject) => {
    vendorServer.once('error', reject);
    vendorServer.listen(0, '127.0.0.1', resolve);
  });
  const address = vendorServer.address();
  assert.ok(address && typeof address === 'object');
  managedEnvironment = {
    REGISTRY_PROVIDER_MODE: 'anthropic',
    REGISTRY_ANTHROPIC_CONTRACT_VERSION: contractVersion,
    REGISTRY_ANTHROPIC_CONTRACT_SHA256: contractSha256,
    REGISTRY_CREDENTIAL_REFERENCE: managedConnection.vaultReference,
    REGISTRY_CREDENTIAL_FILE: credentialFile,
    CTR_REGISTRY_TEST_VENDOR_URL: `http://127.0.0.1:${address.port}/`,
  };
  const managedOptions = { managed: true };
  const managedSaved = await success('connection', managedConnection, managedOptions);
  await success('model', managedModel, managedOptions);
  await success(
    'enable-connection',
    { id: managedConnection.id, version: 1, enabled: true },
    managedOptions,
  );
  await success('enable-model', { id: managedModel.id, version: 1, enabled: true }, managedOptions);
  const unknown = await success('read', managedReference, managedOptions);
  assert.equal(unknown.model.health.status, 'unknown');
  assert.equal(unknown.activationReview, null);
  await failure('probe', managedReference, managedOptions);
  await failure('invoke', managedInvocation, managedOptions);
  assert.deepEqual(received, [], 'missing review must block every HTTP request');
  assert.equal(requestCount, 0, 'missing review must not reach the owned server');
  assert.equal(
    (await success('read', managedReference, managedOptions)).model.health.status,
    'unknown',
  );

  const reviewId = randomUUID();
  const reviewedAt = new Date(Date.now() - 1000).toISOString();
  await fixture.admin.query(
    `INSERT INTO "${fixture.schema}".provider_activation_reviews
      (tenant_id,id,connection_id,connection_version,provider_fingerprint,contract_version,contract_sha256,
       document_url,reviewed_by,reviewed_at,expires_at,decision)
      VALUES ($1,$2,$3,1,$4,$5,$6,'https://example.invalid/synthetic-terms','synthetic-test-fixture',$7,$8,'approved')`,
    [
      tenantA,
      reviewId,
      managedConnection.id,
      managedSaved.providerFingerprint,
      contractVersion,
      contractSha256,
      reviewedAt,
      new Date(Date.now() + 3_600_000).toISOString(),
    ],
  );
  const managedProbe = await success('probe', managedReference, managedOptions);
  assert.equal(managedProbe.mode, 'managed');
  assert.equal(managedProbe.provider, 'anthropic');
  assert.equal(managedProbe.receipt.profile, 'ctr-provider-text-json/v1');
  assert.equal(managedProbe.receipt.evidence, 'adapter-invocation');
  assert.equal(managedProbe.receipt.model, managedModel.modelAlias);
  assert.deepEqual(managedProbe.receipt.usage, { inputTokens: 4, outputTokens: 6 });
  const storedProbe = await fixture.admin.query(
    `SELECT outcome,evidence,transport_provenance FROM "${fixture.schema}".model_probe_receipts WHERE tenant_id=$1 AND id=$2`,
    [tenantA, managedProbe.receipt.receiptId],
  );
  assert.deepEqual(storedProbe.rows, [
    { outcome: 'passed', evidence: 'adapter-invocation', transport_provenance: 'unattested' },
  ]);
  assert.deepEqual(received, ['structured', 'stream']);
  assert.equal(requestCount, 2, 'capability probe must make exactly two HTTP requests');
  const healthy = await success('read', managedReference, managedOptions);
  assert.equal(healthy.model.health.status, 'healthy');
  assert.equal(healthy.activationReview.id, reviewId);
  const managedResponse = await success('invoke', managedInvocation, managedOptions);
  assert.equal(managedResponse.mode, 'managed');
  assert.equal(managedResponse.provider, 'anthropic');
  assert.equal(managedResponse.response.model, managedModel.modelAlias);
  assert.equal(managedResponse.response.text, 'owned managed adapter response');
  assert.deepEqual(received, ['structured', 'stream', 'plain']);
  assert.equal(requestCount, 3, 'ordinary invocation must add exactly one HTTP request');
  const revokedAt = new Date().toISOString();
  await fixture.admin.query(
    `UPDATE "${fixture.schema}".provider_activation_reviews SET revoked_at=$1 WHERE tenant_id=$2 AND id=$3`,
    [revokedAt, tenantA, reviewId],
  );
  await failure('probe', managedReference, managedOptions);
  await failure('invoke', managedInvocation, managedOptions);
  assert.deepEqual(
    received,
    ['structured', 'stream', 'plain'],
    'review revocation must prevent additional HTTP',
  );
  assert.equal(requestCount, 3, 'revoked review must prevent every additional request');
  const denied = await success('read', managedReference, managedOptions);
  assert.equal(denied.activationReview.revokedAt, revokedAt);
  assert.equal(
    denied.model.health.checkedAt,
    healthy.model.health.checkedAt,
    'denied probe must not create a fresh passing observation',
  );
  assert.deepEqual(protocolFailures, []);
} finally {
  try {
    if (vendorServer?.listening) {
      const closed = new Promise((resolve, reject) =>
        vendorServer.close((error) => (error ? reject(error) : resolve())),
      );
      vendorServer.closeAllConnections();
      await closed;
    }
  } finally {
    try {
      await fixture?.close();
    } finally {
      if (inputRoot) await rm(inputRoot, { recursive: true, force: true });
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
  }
}
if (controller.signal.aborted) throw new Error('registry fixture did not complete');
process.stdout.write(
  'registry CLI: persisted versions, tenant isolation, mock and managed adapter paths, three owned HTTP requests and revoked-review denial verified\n',
);

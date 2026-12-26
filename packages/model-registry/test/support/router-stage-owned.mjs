import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import process from 'node:process';
import { evaluateAdditiveRouter } from '@ctr/core';
import {
  createModelRegistryStore,
  openChangeAreaStore,
  openCommitSnapshotStore,
  openRoutingDecisionStore,
} from '@ctr/db';
import { MockProviderAdapter } from '@ctr/review';
import { startSnapshotAdmissionFixture } from '../../../db/test/support/snapshot-admission-fixture.ts';
import { RegistryRuntime } from '../../src/runtime.ts';
import { executeRouterStage } from '../../src/router-stage.ts';

const hash = (algorithm, value) => createHash(algorithm).update(value).digest('hex');
const headSha = 'a'.repeat(40);
const content = 'export {};';
const filename = 'src/a.ts';
const fixture = await startSnapshotAdmissionFixture();
try {
  for (const table of ['provider_connection_versions', 'model_registry_versions']) {
    await fixture.postgres.admin.query(
      `GRANT SELECT, INSERT ON ${fixture.table(table)} TO snapshot_admission_service`,
    );
  }
  for (const table of ['provider_connection_states', 'model_registry_states']) {
    await fixture.postgres.admin.query(
      `GRANT SELECT, INSERT, UPDATE ON ${fixture.table(table)} TO snapshot_admission_service`,
    );
  }
  await fixture.postgres.admin.query(
    `GRANT SELECT ON ${fixture.table('provider_activation_reviews')} TO snapshot_admission_service`,
  );
  await fixture.postgres.admin.query(
    `GRANT SELECT, INSERT ON ${fixture.table('review_run_routing')} TO snapshot_admission_service`,
  );
  const a = await fixture.seedBinding();
  const b = await fixture.seedBinding();
  const capture = {
    schemaVersion: 1,
    app: a.app,
    installationId: a.githubInstallationId,
    repositoryId: a.githubRepositoryId,
    owner: a.owner,
    repo: a.repo,
    pullNumber: 11,
    headSha,
    baseSha: 'b'.repeat(40),
    mergeBaseSha: 'c'.repeat(40),
    files: [
      {
        filename,
        status: 'modified',
        sha: hash('sha1', `blob ${Buffer.byteLength(content)}\0${content}`),
        additions: 1,
        deletions: 0,
        changes: 1,
        content,
      },
    ],
    diff: 'diff\n',
  };
  const run = await openCommitSnapshotStore(fixture.database).admit(
    {
      tenantId: a.tenantId,
      repositoryId: a.repositoryId,
      app: a.app,
      pullNumber: 11,
      expectedHeadSha: headSha,
    },
    async () => ({
      snapshot: { ...capture, contentHash: hash('sha256', JSON.stringify(capture)) },
      pullRequest: {
        title: 'Fixture',
        authorLogin: 'author',
        baseRef: 'main',
        headRef: 'topic',
        state: 'open',
      },
    }),
  );
  const registry = createModelRegistryStore(fixture.database);
  const connectionId = randomUUID();
  const modelId = randomUUID();
  const reference = { modelId, modelVersion: 1 };
  await registry.registerConnection(a.tenantId, {
    id: connectionId,
    version: 1,
    providerId: 'mock',
    endpointOrigin: 'mock://local',
    vaultReference: 'vault://test/mock',
  });
  await registry.registerModel(a.tenantId, {
    id: modelId,
    version: 1,
    connectionId,
    connectionVersion: 1,
    modelAlias: 'synthetic-router',
    capabilities: { streaming: true, structuredOutput: true },
    contextWindow: 4096,
    maxOutputTokens: 128,
    promptCompatibility: 'ctr-review/v1',
  });
  await registry.setConnectionEnabled(a.tenantId, { id: connectionId, version: 1, enabled: true });
  await registry.setModelEnabled(a.tenantId, { id: modelId, version: 1, enabled: true });
  const now = Date.now();
  await registry.recordHealth(a.tenantId, {
    ...reference,
    status: 'healthy',
    checkedAt: new Date(now - 1000).toISOString(),
    validUntil: new Date(now + 60_000).toISOString(),
  });
  assert.equal(await registry.getSelection(b.tenantId, reference), undefined);
  let calls = 0;
  const adapter = new MockProviderAdapter({
    respond: () => {
      calls++;
      return {
        outcome: 'success',
        text: JSON.stringify({
          additionalAgents: ['extra-agent'],
          depth: 4,
          justification: '  Synthetic review reason.  ',
        }),
        usage: { inputTokens: 50, outputTokens: 20 },
      };
    },
  });
  const runtime = new RegistryRuntime({
    store: registry,
    providers: [
      {
        providerId: 'mock',
        endpointOrigin: 'mock://local',
        requiresCredential: false,
        createAdapter: async () => adapter,
      },
    ],
    resolveCredential: async () => {
      throw new Error('unexpected credential');
    },
  });
  const store = openRoutingDecisionStore(fixture.database);
  const { classification } = await openChangeAreaStore(fixture.database).record({
    tenantId: a.tenantId,
    runId: run.runId,
    expectedHeadSha: headSha,
  });
  const binding = {
    tenantId: a.tenantId,
    runId: run.runId,
    snapshotId: run.snapshotId,
    repositoryId: String(a.githubRepositoryId),
    pullNumber: 11,
    headSha,
    floor: {
      classification,
      context: { risk: 'low' },
      conditions: {},
      policy: { mandatoryAgents: ['required-agent'] },
    },
    floorDepth: 2,
    maxDepth: 5,
    eligibleAgentKeys: ['extra-agent'],
    reference,
    maxInputTokens: 100,
    maxOutputTokens: 100,
    timeoutMs: 5000,
  };
  const deps = { runtime, store, preflightInputTokens: async () => 60 };
  const mandatory = evaluateAdditiveRouter({
    floor: binding.floor,
    floorDepth: binding.floorDepth,
    eligibleAgentKeys: binding.eligibleAgentKeys,
  }).mandatoryAgents;
  const first = await executeRouterStage(binding, deps);
  assert.equal(first.status, 'completed');
  assert.equal(first.replayed, false);
  assert.ok(mandatory.length > 0);
  for (const agent of mandatory) assert.ok(first.decision.selectedAgents.includes(agent));
  assert.ok(first.decision.selectedAgents.includes('extra-agent'));
  assert.equal(first.decision.depth, 4);
  assert.equal(first.decision.justification, 'Synthetic review reason.');
  assert.equal(calls, 1);
  // Digest uses the same recursively sorted JSON representation as the stage binding.
  const canonical = JSON.stringify(binding, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value,
  );
  const key = {
    tenantId: a.tenantId,
    runId: run.runId,
    snapshotId: run.snapshotId,
    headSha,
    inputDigest: hash('sha256', canonical),
  };
  assert.deepEqual(await store.read(key), {
    floorDepth: 2,
    modelId,
    modelVersion: 1,
    decision: first.decision,
  });
  assert.equal(await store.read({ ...key, tenantId: b.tenantId }), null);
  assert.deepEqual(await executeRouterStage(binding, deps), { ...first, replayed: true });
  assert.deepEqual(await executeRouterStage({ ...binding, maxInputTokens: 101 }, deps), {
    status: 'failed',
    decision: 'incomplete',
  });
  assert.equal(calls, 1);
  await assert.rejects(store.read({ ...key, inputDigest: 'e'.repeat(64) }), { reason: 'conflict' });
} finally {
  await fixture.close();
}
process.stdout.write(
  'router stage: owned snapshot, registry, routing receipt, replay and conflict verified\n',
);

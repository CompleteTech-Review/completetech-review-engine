import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ValidatedAgentManifestRecord } from '@ctr/db';
import type { consumeSharedPrContext, SharedPrContextArtifactRepository } from '@ctr/review';
import {
  executeSpecialistStage,
  type SpecialistStageDependencies,
  type TrustedSpecialistStageBinding,
} from '../src/specialist-stage.js';

type RequirementsLoader = NonNullable<Parameters<typeof consumeSharedPrContext>[4]>;

const id = '00000000-0000-0000-0000-000000000001';
const headSha = 'a'.repeat(40);
const contextBinding = {
  tenantId: id,
  runId: id,
  snapshotId: id,
  repositoryId: id,
  pullNumber: 1,
  headSha,
  app: 'review' as const,
  installationId: id,
  githubAppId: 1,
  githubInstallationId: 2,
  githubRepositoryId: 3,
  owner: 'owner',
  repo: 'repo',
};
const document = JSON.stringify({
  schemaVersion: 1,
  app: 'review',
  installationId: 2,
  repositoryId: 3,
  owner: 'owner',
  repo: 'repo',
  pullNumber: 1,
  headSha,
  baseSha: headSha,
  mergeBaseSha: headSha,
  files: [],
  diff: '',
});
const {
  githubInstallationId: _i,
  githubRepositoryId: _r,
  owner: _o,
  repo: _p,
  ...captureBinding
} = contextBinding;
const capture = {
  ...captureBinding,
  document,
  contentHash: createHash('sha256').update(document).digest('hex'),
};

const sourceId = 'fixture-linked-requirements-v1';
const requirementItems = [
  { id: 'REQ-1', text: 'Validate tenant binding before artifact creation.' },
  { id: 'REQ-2', text: 'Preserve unknown status when no loader is configured.' },
];
const sourceDigest = createHash('sha256').update(JSON.stringify(requirementItems)).digest('hex');
const sectionBinding = {
  formatVersion: 1 as const,
  tenantId: contextBinding.tenantId,
  runId: contextBinding.runId,
  snapshotId: contextBinding.snapshotId,
  headSha: contextBinding.headSha,
};

function completeSection(overrides: Record<string, unknown> = {}) {
  return {
    ...sectionBinding,
    status: 'complete' as const,
    sourceId,
    sourceDigest,
    items: requirementItems,
    ...overrides,
  };
}

function makeManifest(key: string, scope: string): ValidatedAgentManifestRecord {
  const manifestDocument: ValidatedAgentManifestRecord['document'] = {
    schemaVersion: 1,
    key,
    name: `Synthetic ${key}`,
    version: '1.0.0',
    scope,
    disciplines: ['security'],
    applicability: { paths: ['**'], languages: [], changeSignals: [] },
    evidenceByTier: { '0': [], '1': [], '2': [] },
    rubricRef: { key: `${key}-rubric`, version: '1.0.0' },
    interviewRubricRef: null,
    severityMap: {},
    budgetWeight: 1,
    budget: { maxTurns: 1, maxInputTokens: 1000, maxOutputTokens: 1000, timeoutMs: 10000 },
    fusion: { eligible: false, attribution: 'per-agent' },
    defaultPreset: { key: 'test-preset', version: '1.0.0' },
    workflowRef: { key: 'test-workflow', version: '1.0.0' },
    outputs: ['findings'],
  };
  return {
    id,
    key: manifestDocument.key,
    version: manifestDocument.version,
    name: manifestDocument.name,
    checksum: 'trusted',
    document: manifestDocument,
  };
}

const firstManifest = makeManifest('alpha-agent', 'Alpha scope');
const secondManifest = makeManifest('beta-agent', 'Beta scope');

function makeBinding(manifest: ValidatedAgentManifestRecord): TrustedSpecialistStageBinding {
  return {
    tenantId: id,
    runId: id,
    runAgentId: id,
    headSha,
    stage: 'review',
    manifest,
    contextPolicy: 'shared-prefix-only/v1',
    reference: { modelId: id, modelVersion: 1 },
    maxInputTokens: 100,
    maxOutputTokens: 50,
    timeoutMs: 1000,
    contextBudgetBytes: 100_000,
  };
}

const request = { tenantId: id, runId: id, runAgentId: id, headSha, stage: 'review' };

function makeSharedRepository() {
  type Stored = Awaited<ReturnType<SharedPrContextArtifactRepository['getOrCreate']>>;
  let stored: Stored | undefined;
  const repository: SharedPrContextArtifactRepository = {
    getOrCreate: vi.fn(async (_key, create) => (stored ??= await create())),
  };
  return {
    repository,
    isCommitted: () => stored !== undefined,
    getStored: () => stored,
  };
}

function makeHarness(requirementsLoader?: RequirementsLoader) {
  const reader = { read: vi.fn(async () => ({ binding: contextBinding, capture })) };
  const repo = makeSharedRepository();
  const preflightInputTokens = vi.fn<SpecialistStageDependencies['preflightInputTokens']>(
    async () => 80,
  );
  const invoke = vi.fn(
    async (
      _tenantId: string,
      _reference: TrustedSpecialistStageBinding['reference'],
      _input: { messages: ReadonlyArray<{ role: string; content: string }> },
    ) => ({
      provider: 'mock',
      model: 'mock',
      text: '',
      output: { findings: [] },
      finishReason: 'stop' as const,
      usage: { inputTokens: 75, outputTokens: 20 },
    }),
  );
  const deps: SpecialistStageDependencies = {
    reader,
    repository: repo.repository,
    preflightInputTokens,
    runtime: { invoke } as unknown as SpecialistStageDependencies['runtime'],
    ...(requirementsLoader ? { requirementsLoader } : {}),
  };
  return { deps, reader, repo, preflightInputTokens, invoke };
}

describe('specialist stage linked-requirements prefix forwarding', () => {
  it('shares identical committed prefix bytes with linked requirements across two specialists without reloading', async () => {
    const loader: RequirementsLoader = {
      load: vi.fn(async (receivedBinding) => {
        expect(Object.isFrozen(receivedBinding)).toBe(true);
        expect(receivedBinding).toEqual({
          tenantId: contextBinding.tenantId,
          runId: contextBinding.runId,
          snapshotId: contextBinding.snapshotId,
          headSha: contextBinding.headSha,
        });
        return completeSection();
      }),
    };
    const h = makeHarness(loader);

    const first = await executeSpecialistStage(makeBinding(firstManifest), request, h.deps);
    const second = await executeSpecialistStage(makeBinding(secondManifest), request, h.deps);

    expect(first).toEqual({
      status: 'completed',
      findings: [],
      usage: { inputTokens: 75, outputTokens: 20 },
    });
    expect(second).toEqual({
      status: 'completed',
      findings: [],
      usage: { inputTokens: 75, outputTokens: 20 },
    });
    expect(h.reader.read).toHaveBeenCalledTimes(2);
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(h.repo.isCommitted()).toBe(true);

    const stored = h.repo.getStored()!;
    const firstPreflight = h.preflightInputTokens.mock.calls[0]![0];
    const secondPreflight = h.preflightInputTokens.mock.calls[1]![0];
    const firstInvoke = h.invoke.mock.calls[0]![2];
    const secondInvoke = h.invoke.mock.calls[1]![2];

    const firstPrefix = firstInvoke.messages.slice(0, 2);
    const secondPrefix = secondInvoke.messages.slice(0, 2);
    expect(firstPreflight.invocation.messages.slice(0, 2)).toEqual(firstPrefix);
    expect(secondPreflight.invocation.messages.slice(0, 2)).toEqual(secondPrefix);
    expect(Buffer.from(firstPrefix[1]!.content, 'utf8')).toEqual(
      Buffer.from(stored.encodedContext, 'utf8'),
    );
    expect(Buffer.from(secondPrefix[1]!.content, 'utf8')).toEqual(
      Buffer.from(stored.encodedContext, 'utf8'),
    );
    expect(firstPrefix).toEqual(secondPrefix);
    expect(firstInvoke.messages[2]!.content).toBe(
      `Agent:${firstManifest.key};Head:${headSha};Scope:${firstManifest.document.scope}`,
    );
    expect(secondInvoke.messages[2]!.content).toBe(
      `Agent:${secondManifest.key};Head:${headSha};Scope:${secondManifest.document.scope}`,
    );

    const payload = JSON.parse(firstPrefix[1]!.content.slice('ctr-shared-pr-context-v1\n'.length));
    expect(payload.auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId,
      sourceDigest,
      items: requirementItems,
    });
    expect(createHash('sha256').update(firstPrefix[1]!.content, 'utf8').digest('hex')).toBe(
      stored.contextHash,
    );
    expect(Buffer.byteLength(firstPrefix[1]!.content, 'utf8')).toBe(stored.byteLength);

    // Revoking capture authority on a subsequent stage call blocks preflight and invocation without reloading.
    const denied = new Error('capture access denied');
    h.reader.read.mockRejectedValueOnce(denied);
    const revoked = await executeSpecialistStage(makeBinding(secondManifest), request, h.deps);
    expect(revoked).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(h.reader.read).toHaveBeenCalledTimes(3);
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(h.preflightInputTokens).toHaveBeenCalledTimes(2);
    expect(h.invoke).toHaveBeenCalledTimes(2);
  });

  it('retains unknown requirements when no requirements loader is configured', async () => {
    const h = makeHarness();

    const result = await executeSpecialistStage(makeBinding(firstManifest), request, h.deps);

    expect(result).toEqual({
      status: 'completed',
      findings: [],
      usage: { inputTokens: 75, outputTokens: 20 },
    });
    const preflightPrefix = h.preflightInputTokens.mock.calls[0]![0].invocation.messages.slice(
      0,
      2,
    );
    const invokePrefix = h.invoke.mock.calls[0]![2].messages.slice(0, 2);
    expect(preflightPrefix).toEqual(invokePrefix);

    const payload = JSON.parse(invokePrefix[1]!.content.slice('ctr-shared-pr-context-v1\n'.length));
    expect(payload.auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'unknown',
    });
    expect(payload.auxiliary.requirements).not.toHaveProperty('items');
    expect(payload.auxiliary.requirements).not.toHaveProperty('sourceId');
    expect(payload.auxiliary.requirements).not.toHaveProperty('sourceDigest');
  });

  it.each([
    ['tenantId', { tenantId: '00000000-0000-0000-0000-000000000002' }],
    ['runId', { runId: '00000000-0000-0000-0000-000000000002' }],
    ['snapshotId', { snapshotId: '00000000-0000-0000-0000-000000000002' }],
    ['headSha', { headSha: 'b'.repeat(40) }],
    ['formatVersion', { formatVersion: 2 }],
  ] as const)(
    'causes no invocation or commit when loader returns a stale %s binding',
    async (_field, override) => {
      const staleLoader: RequirementsLoader = {
        load: vi.fn(async () => completeSection(override)),
      };
      const h = makeHarness(staleLoader);

      const failed = await executeSpecialistStage(makeBinding(firstManifest), request, h.deps);

      expect(failed).toEqual({ status: 'failed', decision: 'incomplete' });
      expect(staleLoader.load).toHaveBeenCalledTimes(1);
      expect(h.repo.isCommitted()).toBe(false);
      expect(h.preflightInputTokens).not.toHaveBeenCalled();
      expect(h.invoke).not.toHaveBeenCalled();

      // The uncommitted repository still accepts a valid attempt later.
      const validLoader: RequirementsLoader = {
        load: vi.fn(async () => completeSection()),
      };
      const recovered = await executeSpecialistStage(makeBinding(firstManifest), request, {
        ...h.deps,
        requirementsLoader: validLoader,
      });
      expect(recovered).toMatchObject({ status: 'completed' });
      expect(h.repo.isCommitted()).toBe(true);
    },
  );

  it('causes no invocation or commit when requirements loading is cancelled', async () => {
    const controller = new AbortController();
    const loader: RequirementsLoader = {
      load: vi.fn(async (_binding, signal) => {
        expect(signal?.aborted).toBe(false);
        controller.abort(new Error('cancelled requirements'));
        return completeSection();
      }),
    };
    const h = makeHarness(loader);

    const cancelled = await executeSpecialistStage(
      makeBinding(firstManifest),
      request,
      h.deps,
      controller.signal,
    );

    expect(cancelled).toEqual({ status: 'cancelled', decision: 'incomplete' });
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(h.repo.isCommitted()).toBe(false);
    expect(h.preflightInputTokens).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it('never invokes the loader when capture authorization returns a stale binding', async () => {
    const loader: RequirementsLoader = {
      load: vi.fn(async () => completeSection()),
    };
    const h = makeHarness(loader);
    h.reader.read.mockResolvedValueOnce({
      binding: { ...contextBinding, headSha: 'b'.repeat(40) },
      capture,
    });

    const failed = await executeSpecialistStage(makeBinding(firstManifest), request, h.deps);

    expect(failed).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(loader.load).not.toHaveBeenCalled();
    expect(h.repo.isCommitted()).toBe(false);
    expect(h.preflightInputTokens).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
  });
});

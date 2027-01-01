import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ProviderRequest } from '@ctr/core';
import type { ModelRegistryStore, RegistrySelection, ValidatedAgentManifestRecord } from '@ctr/db';
import { MockProviderAdapter } from '@ctr/review';
import { RegistryRuntime } from '../src/runtime.js';
import {
  executeSpecialistStage,
  type SpecialistStageDependencies,
  type TrustedSpecialistStageBinding,
} from '../src/specialist-stage.js';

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

const manifestDocument: ValidatedAgentManifestRecord['document'] = {
  schemaVersion: 1,
  key: 'budget-agent',
  name: 'Budget agent',
  version: '1.0.0',
  scope: 'Synthetic budget review',
  disciplines: ['security'],
  applicability: { paths: ['**'], languages: [], changeSignals: [] },
  evidenceByTier: { '0': [], '1': [], '2': [] },
  rubricRef: { key: 'budget-rubric', version: '1.0.0' },
  interviewRubricRef: null,
  severityMap: {},
  budgetWeight: 1,
  budget: { maxTurns: 1, maxInputTokens: 1000, maxOutputTokens: 1000, timeoutMs: 10000 },
  fusion: { eligible: false, attribution: 'per-agent' },
  defaultPreset: { key: 'test-preset', version: '1.0.0' },
  workflowRef: { key: 'test-workflow', version: '1.0.0' },
  outputs: ['findings'],
};
const manifest: ValidatedAgentManifestRecord = {
  id,
  key: manifestDocument.key,
  version: manifestDocument.version,
  name: manifestDocument.name,
  checksum: 'synthetic',
  document: manifestDocument,
};
const binding: TrustedSpecialistStageBinding = {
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
const request = { tenantId: id, runId: id, runAgentId: id, headSha, stage: 'review' };
const finding = {
  id: 'budget-1',
  fingerprint: 'budget-fingerprint',
  agentId: manifest.key,
  title: 'Synthetic finding',
  body: 'Returned only when usage is within all limits.',
  severity: 'low' as const,
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/example.ts',
  status: 'open',
  headSha,
};

function makeRuntime(response: { inputTokens: number; outputTokens: number }) {
  const selection: RegistrySelection = {
    activationReview: null,
    connection: {
      id,
      version: 1,
      providerId: 'mock',
      endpointOrigin: 'mock://local',
      vaultReference: 'vault://unused',
      providerFingerprint: `sha256:${createHash('sha256').update('ctr-independent-provider/v1:mock').digest('hex')}`,
      enabled: true,
      revoked: false,
    },
    model: {
      id,
      version: 1,
      connectionId: id,
      connectionVersion: 1,
      modelAlias: 'synthetic-model',
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 1024,
      maxOutputTokens: 100,
      promptCompatibility: 'ctr-review/v1',
      enabled: true,
      health: {
        status: 'healthy',
        checkedAt: new Date(Date.now() - 1000).toISOString(),
        validUntil: new Date(Date.now() + 60_000).toISOString(),
      },
    },
  };
  const unused = async (): Promise<never> => {
    throw new Error('unexpected store operation');
  };
  const store: ModelRegistryStore = {
    getSelection: async () => structuredClone(selection),
    registerConnection: unused,
    registerModel: unused,
    setConnectionEnabled: unused,
    revokeConnection: unused,
    setModelEnabled: unused,
    recordHealth: unused,
    recordProbe: unused,
    listProbes: unused,
  };
  const respond = vi.fn((_request: ProviderRequest<unknown>) => ({
    outcome: 'success' as const,
    text: JSON.stringify({ findings: [finding] }),
    usage: response,
  }));
  const runtime = new RegistryRuntime({
    store,
    providers: [
      {
        providerId: 'mock',
        endpointOrigin: 'mock://local',
        requiresCredential: false,
        createAdapter: async () => new MockProviderAdapter({ respond }),
      },
    ],
    resolveCredential: unused,
  });
  return { runtime, respond };
}

function makeHarness(usage: { inputTokens: number; outputTokens: number }, preflight = 80) {
  const reader = { read: vi.fn(async () => ({ binding: contextBinding, capture })) };
  const repository: SpecialistStageDependencies['repository'] = {
    getOrCreate: async (_key, create) => create(),
  };
  const preflightInputTokens = vi.fn<SpecialistStageDependencies['preflightInputTokens']>(
    async () => preflight,
  );
  const { runtime, respond } = makeRuntime(usage);
  return {
    reader,
    preflightInputTokens,
    respond,
    deps: { reader, repository, preflightInputTokens, runtime },
  };
}

describe('specialist stage budget boundaries through RegistryRuntime', () => {
  it('allows exact preflight, stage input, stage output and manifest headroom boundaries', async () => {
    const h = makeHarness({ inputTokens: 80, outputTokens: 50 }, 80);
    const result = await executeSpecialistStage(binding, request, h.deps);

    expect(result).toMatchObject({
      status: 'completed',
      findings: [finding],
      usage: { inputTokens: 80, outputTokens: 50 },
    });
    expect(h.respond).toHaveBeenCalledOnce();
    const preflightRequest = h.preflightInputTokens.mock.calls[0]![0];
    const providerRequest = h.respond.mock.calls[0]![0];
    expect(preflightRequest.invocation.messages[1]!.content).toMatch(/^ctr-shared-pr-context-v1\n/);
    expect(providerRequest.messages[1]!.content).toBe(
      preflightRequest.invocation.messages[1]!.content,
    );
    expect(preflightRequest.invocation.maxOutputTokens).toBe(binding.maxOutputTokens);
  });

  it('rejects input usage one token above the smaller preflight bound even below the stage limit', async () => {
    const h = makeHarness({ inputTokens: 81, outputTokens: 20 }, 80);
    expect(await executeSpecialistStage(binding, request, h.deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
    expect(h.respond).toHaveBeenCalledOnce();
  });

  it('allows input usage exactly at the committed stage ceiling when preflight returns that ceiling', async () => {
    const h = makeHarness({ inputTokens: 100, outputTokens: 20 }, 100);
    expect(await executeSpecialistStage(binding, request, h.deps)).toMatchObject({
      status: 'completed',
      usage: { inputTokens: 100, outputTokens: 20 },
    });
  });

  it.each([
    ['input', { maxInputTokens: 1001 }, 80, { inputTokens: 80, outputTokens: 20 }],
    ['output', { maxOutputTokens: 1001 }, 80, { inputTokens: 80, outputTokens: 20 }],
  ] as const)(
    'rejects a committed %s limit above the manifest before context work',
    async (_name, limits, preflight, usage) => {
      const h = makeHarness(usage, preflight);
      const result = await executeSpecialistStage({ ...binding, ...limits }, request, h.deps);
      expect(result).toEqual({ status: 'failed', decision: 'incomplete' });
      expect(h.reader.read).not.toHaveBeenCalled();
      expect(h.preflightInputTokens).not.toHaveBeenCalled();
      expect(h.respond).not.toHaveBeenCalled();
    },
  );

  it('rejects a preflight bound one token above the stage input ceiling before invocation', async () => {
    const h = makeHarness({ inputTokens: 80, outputTokens: 20 }, 101);
    const result = await executeSpecialistStage(binding, request, h.deps);
    expect(result).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(h.reader.read).toHaveBeenCalledOnce();
    expect(h.preflightInputTokens).toHaveBeenCalledOnce();
    expect(h.respond).not.toHaveBeenCalled();
  });

  it.each([
    ['input', { inputTokens: 101, outputTokens: 20 }, 100],
    ['output', { inputTokens: 80, outputTokens: 51 }, 80],
  ] as const)(
    'does not return a finding when %s usage exceeds the stage ceiling by one',
    async (_name, usage, preflight) => {
      const h = makeHarness(usage, preflight);
      const result = await executeSpecialistStage(binding, request, h.deps);
      expect(result).toEqual({ status: 'failed', decision: 'incomplete' });
      expect(h.respond).toHaveBeenCalledOnce();
      expect(JSON.stringify(result)).not.toContain(finding.id);
    },
  );

  it.each([
    ['input', 'maxInputTokens', 60, { inputTokens: 60, outputTokens: 20 }],
    ['output', 'maxOutputTokens', 40, { inputTokens: 60, outputTokens: 40 }],
  ] as const)(
    'accepts manifest %s equality and denies a committed limit one token above it',
    async (_name, dimension, ceiling, usage) => {
      const boundedManifest: ValidatedAgentManifestRecord = {
        ...manifest,
        document: {
          ...manifestDocument,
          budget: { ...manifestDocument.budget, [dimension]: ceiling },
        },
      };
      const h = makeHarness(usage, 60);
      const accepted = await executeSpecialistStage(
        {
          ...binding,
          manifest: boundedManifest,
          maxInputTokens: 60,
          maxOutputTokens: 40,
        },
        request,
        h.deps,
      );
      expect(accepted.status).toBe('completed');

      const invalidManifest: ValidatedAgentManifestRecord = {
        ...boundedManifest,
        document: {
          ...boundedManifest.document,
          budget: { ...boundedManifest.document.budget, [dimension]: ceiling - 1 },
        },
      };
      const denied = makeHarness(usage, 60);
      expect(
        await executeSpecialistStage(
          {
            ...binding,
            manifest: invalidManifest,
            [dimension]: ceiling,
          },
          request,
          denied.deps,
        ),
      ).toEqual({ status: 'failed', decision: 'incomplete' });
      expect(denied.reader.read).not.toHaveBeenCalled();
    },
  );
});

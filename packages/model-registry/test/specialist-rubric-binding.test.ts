import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSharedSpecialistPrefix, checkProviderRequest, testPilotPrompt } from '@ctr/core';
import type { ModelRegistryStore, RegistrySelection, ValidatedAgentManifestRecord } from '@ctr/db';
import { MockProviderAdapter } from '@ctr/review';
import { RegistryRuntime } from '../src/runtime.js';
import {
  executeSpecialistStage,
  type SpecialistStageDependencies,
  type TrustedSpecialistRubricBinding,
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
  diff: 'diff --git a/src/a.ts b/src/a.ts\n+export const x = 1;\n',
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

const rubricRef = { key: 'test-pilot-rubric', version: '1.0.0' } as const;
const testPilotManifestDocument: ValidatedAgentManifestRecord['document'] = {
  schemaVersion: 1,
  key: 'test-pilot',
  name: 'TestPilot',
  version: '1.0.0',
  scope: 'Testing and quality assurance',
  disciplines: ['testing'],
  applicability: { paths: ['**'], languages: [], changeSignals: [] },
  evidenceByTier: { '0': [], '1': [], '2': [] },
  rubricRef: { ...rubricRef },
  interviewRubricRef: null,
  severityMap: {},
  budgetWeight: 1,
  budget: { maxTurns: 1, maxInputTokens: 1000, maxOutputTokens: 1000, timeoutMs: 10000 },
  fusion: { eligible: false, attribution: 'per-agent' },
  defaultPreset: { key: 'test-preset', version: '1.0.0' },
  workflowRef: { key: 'test-workflow', version: '1.0.0' },
  outputs: ['findings'],
};
const testPilotManifest: ValidatedAgentManifestRecord = {
  id,
  key: testPilotManifestDocument.key,
  version: testPilotManifestDocument.version,
  name: testPilotManifestDocument.name,
  checksum: 'trusted',
  document: testPilotManifestDocument,
};
const rubricBinding: TrustedSpecialistRubricBinding = {
  key: 'test-pilot',
  rubricRef: { ...rubricRef },
};
const baseBinding: TrustedSpecialistStageBinding = {
  tenantId: id,
  runId: id,
  runAgentId: id,
  headSha,
  stage: 'review',
  manifest: testPilotManifest,
  contextPolicy: 'shared-prefix-only/v1',
  reference: { modelId: id, modelVersion: 1 },
  maxInputTokens: 200,
  maxOutputTokens: 100,
  timeoutMs: 1000,
  contextBudgetBytes: 100000,
  rubric: rubricBinding,
};
const request = { tenantId: id, runId: id, runAgentId: id, headSha, stage: 'review' };

const makeTestPilotFinding = (overrides: Record<string, unknown> = {}) => ({
  id: 'tp-1',
  fingerprint: 'fp-tp-1',
  agentId: 'test-pilot',
  title: 'Missing boundary test',
  body: 'The changed branch has no unit test for the empty input case.',
  severity: 'medium' as const,
  evidenceLevel: 'model_inferred',
  confidence: 0.75,
  file: 'src/a.ts',
  line: 1,
  status: 'open',
  headSha,
  kind: 'missing-test-scenario',
  scenario: 'Calling the helper with an empty string.',
  recommendation: 'Add a unit test asserting the empty-input return value.',
  ...overrides,
});

function harness() {
  const reader = { read: vi.fn(async () => ({ binding: contextBinding, capture })) };
  const getOrCreate = vi.fn(async (_key: unknown, create: () => Promise<unknown>) => create());
  const repository = { getOrCreate } as unknown as SpecialistStageDependencies['repository'];
  const preflightInputTokens = vi.fn(async () => 120);
  const invoke = vi.fn(async (_tenant: string, _reference: unknown, input: unknown) => {
    checkProviderRequest(
      'mock',
      { streaming: true, structuredOutput: true },
      { ...(input as Record<string, unknown>), model: 'mock' } as never,
      'invoke',
    );
    return {
      provider: 'mock',
      model: 'mock',
      text: '',
      output: { findings: [makeTestPilotFinding()] } as unknown,
      finishReason: 'stop' as const,
      usage: { inputTokens: 100, outputTokens: 40 },
    };
  });
  const deps = {
    reader,
    repository,
    preflightInputTokens,
    runtime: { invoke },
  } as unknown as SpecialistStageDependencies;
  return { deps, reader, getOrCreate, preflightInputTokens, invoke };
}

function mockRuntime(
  respond: () => {
    outcome: 'success';
    text: string;
    usage: { inputTokens: number; outputTokens: number };
  },
) {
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
      modelAlias: 'test-model',
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 1024,
      maxOutputTokens: 200,
      promptCompatibility: 'ctr-review/v1',
      enabled: true,
      health: {
        status: 'healthy',
        checkedAt: new Date(Date.now() - 1000).toISOString(),
        validUntil: new Date(Date.now() + 60000).toISOString(),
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
  return new RegistryRuntime({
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
}

afterEach(() => vi.restoreAllMocks());

describe('specialist rubric binding (TestPilot)', () => {
  it('uses testPilotPrompt preserving shared prefix bytes once and returns validated findings', async () => {
    const h = harness();
    const expected = [
      makeTestPilotFinding({ id: 'tp-1', kind: 'missing-test-scenario' }),
      makeTestPilotFinding({ id: 'tp-2', kind: 'weak-assertion' }),
      makeTestPilotFinding({ id: 'tp-3', kind: 'coverage-gap' }),
      makeTestPilotFinding({ id: 'tp-4', kind: 'flaky-test-risk' }),
    ];
    h.invoke.mockImplementationOnce(async (_tenant, _reference, input) => {
      checkProviderRequest(
        'mock',
        { streaming: true, structuredOutput: true },
        { ...(input as Record<string, unknown>), model: 'mock' } as never,
        'invoke',
      );
      return {
        provider: 'mock',
        model: 'mock',
        text: '',
        output: { findings: expected },
        finishReason: 'stop',
        usage: { inputTokens: 110, outputTokens: 80 },
      };
    });

    const result = await executeSpecialistStage(baseBinding, request, h.deps);
    expect(result).toEqual({
      status: 'completed',
      findings: expected,
      usage: { inputTokens: 110, outputTokens: 80 },
    });

    const invocation = h.invoke.mock.calls[0]![2] as {
      messages: Array<{ role: string; content: string }>;
      structuredOutput: { name: string };
    };
    const encodedContext = invocation.messages[1]!.content;
    expect(invocation.structuredOutput.name).toBe('test_pilot_findings_v1');
    expect(encodedContext.startsWith('ctr-shared-pr-context-v1\n')).toBe(true);
    expect(invocation.messages).toEqual(testPilotPrompt(encodedContext));
    expect(invocation.messages.slice(0, 2)).toEqual(buildSharedSpecialistPrefix(encodedContext));
    expect(
      invocation.messages.filter((message) => message.content === encodedContext),
    ).toHaveLength(1);
    expect(
      invocation.messages.filter((message) =>
        message.content.includes('ctr-shared-pr-context-v1\n'),
      ),
    ).toHaveLength(1);
  });

  it('rejects wrong rubric pins before reading context, preflighting, or invoking runtime', async () => {
    const otherManifest: ValidatedAgentManifestRecord = {
      ...testPilotManifest,
      key: 'other-agent',
      document: { ...testPilotManifestDocument, key: 'other-agent' },
    };
    const cases: Array<[string, TrustedSpecialistStageBinding]> = [
      [
        'wrong rubric key',
        {
          ...baseBinding,
          rubric: { key: 'other-agent', rubricRef: { ...rubricRef } } as never,
        },
      ],
      [
        'manifest key is not test-pilot',
        {
          ...baseBinding,
          manifest: otherManifest,
        },
      ],
      [
        'wrong rubricRef key',
        {
          ...baseBinding,
          rubric: { key: 'test-pilot', rubricRef: { key: 'other-rubric', version: '1.0.0' } },
        },
      ],
      [
        'wrong rubricRef version',
        {
          ...baseBinding,
          rubric: { key: 'test-pilot', rubricRef: { key: rubricRef.key, version: '2.0.0' } },
        },
      ],
      [
        'extra field on rubric binding',
        {
          ...baseBinding,
          rubric: { ...rubricBinding, extra: true } as never,
        },
      ],
      [
        'extra field on rubricRef',
        {
          ...baseBinding,
          rubric: {
            key: 'test-pilot',
            rubricRef: { ...rubricRef, extra: 'nope' },
          } as never,
        },
      ],
      ['null rubric binding', { ...baseBinding, rubric: null as never }],
    ];

    for (const [label, badBinding] of cases) {
      const h = harness();
      const result = await executeSpecialistStage(badBinding, request, h.deps);
      expect(result, label).toEqual({ status: 'failed', decision: 'incomplete' });
      expect(h.reader.read, label).not.toHaveBeenCalled();
      expect(h.getOrCreate, label).not.toHaveBeenCalled();
      expect(h.preflightInputTokens, label).not.toHaveBeenCalled();
      expect(h.invoke, label).not.toHaveBeenCalled();
    }
  });

  it('rejects malformed, extra-key, and mixed TestPilot outputs atomically', async () => {
    const invalidOutputs: Array<[string, unknown]> = [
      ['invalid kind', { findings: [makeTestPilotFinding({ kind: 'style-nit' })] }],
      ['blank scenario', { findings: [makeTestPilotFinding({ scenario: '   ' })] }],
      ['blank recommendation', { findings: [makeTestPilotFinding({ recommendation: '' })] }],
      [
        'missing extension field',
        {
          findings: [
            (() => {
              const { recommendation: _r, ...rest } = makeTestPilotFinding();
              return rest;
            })(),
          ],
        },
      ],
      [
        'extra verdict field on finding',
        { findings: [makeTestPilotFinding({ verdict: 'approve' })] },
      ],
      ['extra top-level verdict field', { findings: [makeTestPilotFinding()], verdict: 'approve' }],
      [
        'mixed valid and invalid findings',
        {
          findings: [
            makeTestPilotFinding({ id: 'tp-1' }),
            makeTestPilotFinding({ id: 'tp-2', kind: 'unknown-kind' }),
          ],
        },
      ],
      ['wrong agentId', { findings: [makeTestPilotFinding({ agentId: 'other-agent' })] }],
      ['wrong headSha', { findings: [makeTestPilotFinding({ headSha: 'b'.repeat(40) })] }],
      [
        'wrong evidenceLevel',
        { findings: [makeTestPilotFinding({ evidenceLevel: 'static_tool' })] },
      ],
      ['wrong status', { findings: [makeTestPilotFinding({ status: 'resolved' })] }],
      [
        'duplicate id',
        {
          findings: [
            makeTestPilotFinding({ id: 'tp-1' }),
            makeTestPilotFinding({ id: 'tp-1', fingerprint: 'fp-tp-2' }),
          ],
        },
      ],
    ];

    for (const [label, output] of invalidOutputs) {
      const h = harness();
      h.invoke.mockResolvedValueOnce({
        provider: 'mock',
        model: 'mock',
        text: '',
        output: output as never,
        finishReason: 'stop',
        usage: { inputTokens: 100, outputTokens: 40 },
      });
      const result = await executeSpecialistStage(baseBinding, request, h.deps);
      expect(result, label).toEqual({ status: 'failed', decision: 'incomplete' });
    }
  });

  it('runs end to end through the mock RegistryRuntime and rejects bad JSON', async () => {
    const h = harness();
    const validFinding = makeTestPilotFinding();
    const respond = vi.fn(() => ({
      outcome: 'success' as const,
      text: JSON.stringify({ findings: [validFinding] }),
      usage: { inputTokens: 100, outputTokens: 40 },
    }));
    const runtime = mockRuntime(respond);

    expect(await executeSpecialistStage(baseBinding, request, { ...h.deps, runtime })).toEqual({
      status: 'completed',
      findings: [validFinding],
      usage: { inputTokens: 100, outputTokens: 40 },
    });
    expect(respond).toHaveBeenCalledOnce();

    const rawBad = '{"findings": [not-json]}';
    respond.mockImplementationOnce(() => ({
      outcome: 'success',
      text: rawBad,
      usage: { inputTokens: 100, outputTokens: 40 },
    }));
    const failed = await executeSpecialistStage(baseBinding, request, { ...h.deps, runtime });
    expect(failed).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(JSON.stringify(failed)).not.toContain(rawBad);
  });

  it('enforces token preflight, reported usage budgets, and cancellation', async () => {
    const overPreflight = harness();
    overPreflight.preflightInputTokens.mockResolvedValueOnce(201);
    expect(await executeSpecialistStage(baseBinding, request, overPreflight.deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });
    expect(overPreflight.invoke).not.toHaveBeenCalled();

    const overInputUsage = harness();
    overInputUsage.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'mock',
      text: '',
      output: { findings: [makeTestPilotFinding()] },
      finishReason: 'stop',
      usage: { inputTokens: 121, outputTokens: 40 },
    });
    expect(await executeSpecialistStage(baseBinding, request, overInputUsage.deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });

    const overOutputUsage = harness();
    overOutputUsage.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'mock',
      text: '',
      output: { findings: [makeTestPilotFinding()] },
      finishReason: 'stop',
      usage: { inputTokens: 100, outputTokens: 101 },
    });
    expect(await executeSpecialistStage(baseBinding, request, overOutputUsage.deps)).toEqual({
      status: 'failed',
      decision: 'incomplete',
    });

    const preAborted = new AbortController();
    preAborted.abort();
    const cancelledBefore = harness();
    expect(
      await executeSpecialistStage(baseBinding, request, cancelledBefore.deps, preAborted.signal),
    ).toEqual({ status: 'cancelled', decision: 'incomplete' });
    expect(cancelledBefore.reader.read).not.toHaveBeenCalled();
    expect(cancelledBefore.invoke).not.toHaveBeenCalled();

    const midFlight = new AbortController();
    const cancelledDuring = harness();
    cancelledDuring.invoke.mockImplementationOnce(async (_t, _r, _i) => {
      midFlight.abort();
      return {
        provider: 'mock',
        model: 'mock',
        text: '',
        output: { findings: [makeTestPilotFinding()] },
        finishReason: 'stop',
        usage: { inputTokens: 100, outputTokens: 40 },
      };
    });
    expect(
      await executeSpecialistStage(baseBinding, request, cancelledDuring.deps, midFlight.signal),
    ).toEqual({ status: 'cancelled', decision: 'incomplete' });
  });

  it('preserves generic callers when rubric is omitted', async () => {
    const h = harness();
    const genericFinding = {
      id: 'g-1',
      fingerprint: 'fp-g-1',
      agentId: 'test-pilot',
      title: 'Generic issue',
      body: 'Description',
      severity: 'low' as const,
      evidenceLevel: 'model_inferred',
      confidence: 0.8,
      file: 'src/a.ts',
      status: 'open',
      headSha,
    };
    h.invoke.mockImplementationOnce(async (_tenant, _reference, input) => {
      checkProviderRequest(
        'mock',
        { streaming: true, structuredOutput: true },
        { ...(input as Record<string, unknown>), model: 'mock' } as never,
        'invoke',
      );
      return {
        provider: 'mock',
        model: 'mock',
        text: '',
        output: { findings: [genericFinding] },
        finishReason: 'stop',
        usage: { inputTokens: 100, outputTokens: 40 },
      };
    });
    const { rubric: _omit, ...genericBinding } = baseBinding;
    const result = await executeSpecialistStage(genericBinding, request, h.deps);
    expect(result).toEqual({
      status: 'completed',
      findings: [genericFinding],
      usage: { inputTokens: 100, outputTokens: 40 },
    });
    const invocation = h.invoke.mock.calls[0]![2] as {
      messages: Array<{ role: string; content: string }>;
      structuredOutput: { name: string };
    };
    expect(invocation.structuredOutput.name).toBe('specialist_findings_v1');
    expect(invocation.messages[2]).toEqual({
      role: 'user',
      content: `Agent:${testPilotManifest.key};Head:${headSha};Scope:${testPilotManifestDocument.scope}`,
    });
  });
});

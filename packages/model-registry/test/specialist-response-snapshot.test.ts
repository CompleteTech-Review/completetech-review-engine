import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkProviderRequest } from '@ctr/core';
import type { ValidatedAgentManifestRecord } from '@ctr/db';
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
  key: 'test-agent',
  name: 'Test agent',
  version: '1.0.0',
  scope: 'Synthetic review',
  disciplines: ['security'],
  applicability: { paths: ['**'], languages: [], changeSignals: [] },
  evidenceByTier: { '0': [], '1': [], '2': [] },
  rubricRef: { key: 'test-rubric', version: '1.0.0' },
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
  checksum: 'trusted',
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
  contextBudgetBytes: 100000,
};
const request = { tenantId: id, runId: id, runAgentId: id, headSha, stage: 'review' };
const makeFinding = (index: number, overrides: Record<string, unknown> = {}) => ({
  id: String(index),
  fingerprint: `fp-${index}`,
  agentId: manifest.key,
  title: `Issue ${index}`,
  body: `Description ${index}`,
  severity: 'low' as const,
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'file.ts',
  status: 'open',
  headSha,
  ...overrides,
});
function harness() {
  const reader = { read: vi.fn(async () => ({ binding: contextBinding, capture })) };
  const repository: SpecialistStageDependencies['repository'] = {
    getOrCreate: async (_key, create) => create(),
  };
  const preflightInputTokens = vi.fn(async () => 80);
  const invoke = vi.fn(async (_tenant, _reference, input) => {
    checkProviderRequest(
      'mock',
      { streaming: true, structuredOutput: true },
      { ...input, model: 'mock' },
      'invoke',
    );
    return {
      provider: 'mock',
      model: 'mock',
      text: '',
      output: { findings: [makeFinding(1)] },
      finishReason: 'stop' as 'stop' | 'length',
      usage: { inputTokens: 75, outputTokens: 20 },
    };
  });
  const deps = {
    reader,
    repository,
    preflightInputTokens,
    runtime: { invoke },
  } as unknown as SpecialistStageDependencies;
  return { deps, reader, invoke, preflightInputTokens };
}

afterEach(() => vi.restoreAllMocks());

describe('specialist stage validated response snapshot', () => {
  it('completes ordinary valid responses with matching findings and usage', async () => {
    const h = harness();
    const finding = makeFinding(1);
    h.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'mock',
      text: 'provider-ignored-text',
      output: { findings: [finding] },
      finishReason: 'stop',
      usage: { inputTokens: 75, outputTokens: 20 },
    });

    const result = await executeSpecialistStage(binding, request, h.deps);
    expect(result).toEqual({
      status: 'completed',
      findings: [finding],
      usage: { inputTokens: 75, outputTokens: 20 },
    });
  });

  it('reads usage once so a later getter read cannot substitute over-budget token counts', async () => {
    const h = harness();
    const finding = makeFinding(1);
    let usageReads = 0;
    let inputReads = 0;
    let outputReads = 0;

    const usage = {
      get inputTokens() {
        inputReads += 1;
        return inputReads === 1 ? 75 : 999;
      },
      get outputTokens() {
        outputReads += 1;
        return outputReads === 1 ? 20 : 999;
      },
    };
    const response = {
      provider: 'mock',
      model: 'mock',
      text: 'secret-provider-text',
      finishReason: 'stop',
      output: { findings: [finding] },
      get usage() {
        usageReads += 1;
        return usageReads === 1 ? usage : { inputTokens: 999, outputTokens: 999 };
      },
    };
    h.invoke.mockResolvedValueOnce(response as never);

    const result = await executeSpecialistStage(binding, request, h.deps);
    expect(result).toEqual({
      status: 'completed',
      findings: [finding],
      usage: { inputTokens: 75, outputTokens: 20 },
    });
    expect(usageReads).toBe(1);
    expect(inputReads).toBe(1);
    expect(outputReads).toBe(1);
    expect(JSON.stringify(result)).not.toContain('secret-provider-text');
  });

  it('reads output and findings once so a later getter read cannot substitute a different envelope', async () => {
    const h = harness();
    const initialFinding = makeFinding(1);
    const swappedFinding = makeFinding(2, {
      agentId: 'forged-agent',
      evidenceLevel: 'verified',
      title: 'secret-swapped-text',
    });
    let outputReads = 0;
    let findingsReads = 0;

    const output = {
      get findings() {
        findingsReads += 1;
        return findingsReads === 1 ? [initialFinding] : [swappedFinding];
      },
    };
    const response = {
      provider: 'mock',
      model: 'mock',
      text: 'secret-provider-text',
      finishReason: 'stop',
      get output() {
        outputReads += 1;
        return outputReads === 1 ? output : { findings: [swappedFinding] };
      },
      usage: { inputTokens: 75, outputTokens: 20 },
    };
    h.invoke.mockResolvedValueOnce(response as never);

    const result = await executeSpecialistStage(binding, request, h.deps);
    expect(result).toEqual({
      status: 'completed',
      findings: [initialFinding],
      usage: { inputTokens: 75, outputTokens: 20 },
    });
    expect(outputReads).toBe(1);
    expect(findingsReads).toBe(1);
    expect(JSON.stringify(result)).not.toContain('secret-swapped-text');
    expect(JSON.stringify(result)).not.toContain('secret-provider-text');
  });

  it('reads findings length once and rejects responses exceeding the 1000-finding cap', async () => {
    const h = harness();
    const overCap = Array.from({ length: 1001 }, (_, index) => makeFinding(index + 1));
    h.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'mock',
      text: 'secret-over-cap-text',
      finishReason: 'stop',
      output: { findings: overCap },
      usage: { inputTokens: 75, outputTokens: 20 },
    });

    const overCapResult = await executeSpecialistStage(binding, request, h.deps);
    expect(overCapResult).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(JSON.stringify(overCapResult)).not.toContain('secret-over-cap-text');

    let lengthReads = 0;
    const changingLengthFindings = new Proxy([makeFinding(1)], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          lengthReads += 1;
          return lengthReads === 1 ? 1 : 1001;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    h.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'mock',
      text: 'secret-length-getter-text',
      finishReason: 'stop',
      output: { findings: changingLengthFindings },
      usage: { inputTokens: 75, outputTokens: 20 },
    });

    const result = await executeSpecialistStage(binding, request, h.deps);
    expect(result).toEqual({
      status: 'completed',
      findings: [makeFinding(1)],
      usage: { inputTokens: 75, outputTokens: 20 },
    });
    expect(lengthReads).toBe(1);
  });

  it('preserves preflight ceiling, evidence restrictions, and sanitized failure results', async () => {
    const h = harness();
    h.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'mock',
      text: 'secret-preflight-text',
      finishReason: 'stop',
      output: { findings: [makeFinding(1)] },
      usage: { inputTokens: 81, outputTokens: 20 },
    });
    const overPreflight = await executeSpecialistStage(binding, request, h.deps);
    expect(overPreflight).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(JSON.stringify(overPreflight)).not.toContain('secret-preflight-text');

    h.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'mock',
      text: 'secret-evidence-text',
      finishReason: 'stop',
      output: { findings: [makeFinding(1, { evidenceLevel: 'tool_verified' })] },
      usage: { inputTokens: 75, outputTokens: 20 },
    });
    const badEvidence = await executeSpecialistStage(binding, request, h.deps);
    expect(badEvidence).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(JSON.stringify(badEvidence)).not.toContain('secret-evidence-text');

    h.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'mock',
      text: 'secret-throwing-getter-text',
      finishReason: 'stop',
      get output(): never {
        throw new Error('provider boom: secret-throwing-getter-text');
      },
      usage: { inputTokens: 75, outputTokens: 20 },
    } as never);
    const getterError = await executeSpecialistStage(binding, request, h.deps);
    expect(getterError).toEqual({ status: 'failed', decision: 'incomplete' });
    expect(JSON.stringify(getterError)).not.toContain('secret-throwing-getter-text');
    expect(JSON.stringify(getterError)).not.toContain('provider boom');
  });
});

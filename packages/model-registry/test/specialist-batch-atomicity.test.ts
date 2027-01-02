import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FindingSchema,
  type Finding,
  type ProviderAdapter,
  type ProviderRequest,
  type ProviderResponse,
} from '@ctr/core';
import type { ModelRegistryStore, RegistrySelection, ValidatedAgentManifestRecord } from '@ctr/db';
import { RegistryRuntime } from '../src/runtime.js';
import {
  executeSpecialistStage,
  type SpecialistStageDependencies,
  type TrustedSpecialistStageBinding,
} from '../src/specialist-stage.js';

const BASE_NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const id = '00000000-0000-0000-0000-000000000001';
const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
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

function makeFinding(index: number, overrides: Partial<Finding> = {}): Finding {
  return {
    id: `finding-${index}`,
    fingerprint: `fp-${index}`,
    agentId: manifest.key,
    title: `Valid finding ${index}`,
    body: `Description for finding ${index}`,
    severity: 'low',
    evidenceLevel: 'model_inferred',
    confidence: 0.8,
    file: `src/file-${index}.ts`,
    status: 'open',
    headSha,
    ...overrides,
  };
}

function makeSelection(): RegistrySelection {
  return {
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
      maxOutputTokens: 100,
      promptCompatibility: 'ctr-review/v1',
      enabled: true,
      health: {
        status: 'healthy',
        checkedAt: new Date(BASE_NOW - 1000).toISOString(),
        validUntil: new Date(BASE_NOW + 60000).toISOString(),
      },
    },
  };
}

function unused(): Promise<never> {
  return Promise.reject(new Error('unexpected store or credential operation'));
}

interface QueuedResponse {
  readonly text: string;
  readonly output?: unknown;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
  readonly finishReason?: 'stop' | 'length';
  /** Optional raw payload checked against the admitted structuredOutput transport envelope. */
  readonly expectEnvelopePass?: unknown;
}

function createHarness() {
  const queue: QueuedResponse[] = [];
  const adapterInvocations: Array<ProviderRequest<unknown>> = [];
  const envelopeChecks: boolean[] = [];

  const adapter: ProviderAdapter = {
    provider: 'mock',
    capabilities: { streaming: true, structuredOutput: true },
    async invoke<T>(admitted: ProviderRequest<T>): Promise<ProviderResponse<T>> {
      adapterInvocations.push(admitted as ProviderRequest<unknown>);
      const next = queue.shift();
      if (!next) {
        throw new Error('no queued synthetic provider response');
      }
      if (next.expectEnvelopePass !== undefined) {
        if (!admitted.structuredOutput) {
          throw new Error('expected structuredOutput schema on specialist invocation');
        }
        const parsed = admitted.structuredOutput.schema.safeParse(next.expectEnvelopePass);
        envelopeChecks.push(parsed.success);
      }
      return {
        provider: 'mock',
        model: admitted.model,
        text: next.text,
        finishReason: next.finishReason ?? 'stop',
        usage: next.usage,
        output: next.output as T | undefined,
      };
    },
    stream() {
      throw new Error('unexpected stream call');
    },
  };

  const store: ModelRegistryStore = {
    getSelection: vi.fn(async () => makeSelection()),
    registerConnection: unused,
    registerModel: unused,
    setConnectionEnabled: unused,
    revokeConnection: unused,
    setModelEnabled: unused,
    recordHealth: unused,
    recordProbe: unused,
    listProbes: unused,
  };

  const runtime = new RegistryRuntime({
    store,
    providers: [
      {
        providerId: 'mock',
        endpointOrigin: 'mock://local',
        requiresCredential: false,
        createAdapter: async () => adapter,
      },
    ],
    resolveCredential: unused,
    timeoutMs: 5000,
  });

  const makeDeps = (): SpecialistStageDependencies => ({
    reader: { read: vi.fn(async () => ({ binding: contextBinding, capture })) },
    repository: { getOrCreate: async (_key, create) => create() },
    preflightInputTokens: vi.fn(async () => 80),
    runtime,
  });

  return {
    enqueue(response: QueuedResponse) {
      queue.push(response);
    },
    adapterInvocations,
    envelopeChecks,
    makeDeps,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('specialist stage batch atomicity through real RegistryRuntime', () => {
  const violationCases = [
    {
      name: 'mismatched headSha',
      override: { headSha: otherHeadSha },
    },
    {
      name: 'mismatched agentId',
      override: { agentId: 'other-agent' },
    },
    {
      name: 'non-model_inferred evidenceLevel',
      override: { evidenceLevel: 'static_tool' as const },
    },
    {
      name: 'non-open status',
      override: { status: 'resolved' as const },
    },
    {
      name: 'duplicate finding id',
      override: { id: 'finding-1' },
    },
  ] as const;

  it.each(violationCases)(
    'rejects the entire batch when the second finding passes the transport envelope but violates $name, then completes a valid sibling',
    async ({ name, override }) => {
      vi.useFakeTimers({ now: BASE_NOW });
      const h = createHarness();
      const firstSentinel = `valid-first-sentinel-${name}`;
      const secondSentinel = `invalid-second-sentinel-${name}`;
      const firstFinding = makeFinding(1, { title: firstSentinel });
      const violatingFinding = makeFinding(2, {
        title: secondSentinel,
        body: `Violates ${name}`,
        ...override,
      });

      // Confirm each individual finding is valid under FindingSchema so only the stage contract fails.
      expect(FindingSchema.safeParse(firstFinding).success).toBe(true);
      expect(FindingSchema.safeParse(violatingFinding).success).toBe(true);

      const batchPayload = { findings: [firstFinding, violatingFinding] };
      h.enqueue({
        text: JSON.stringify(batchPayload),
        usage: { inputTokens: 75, outputTokens: 22 },
        expectEnvelopePass: batchPayload,
      });

      const rejected = await executeSpecialistStage(binding, request, h.makeDeps());
      expect(h.envelopeChecks).toEqual([true]);
      expect(h.adapterInvocations).toHaveLength(1);
      expect(rejected).toEqual({ status: 'failed', decision: 'incomplete' });
      expect('findings' in rejected).toBe(false);
      expect('usage' in rejected).toBe(false);
      const serialized = JSON.stringify(rejected);
      expect(serialized).not.toContain(firstSentinel);
      expect(serialized).not.toContain(secondSentinel);
      expect(serialized).not.toContain(firstFinding.id);
      expect(serialized).not.toContain(violatingFinding.fingerprint);

      // Run a valid sibling on the same context and runtime; exact findings and usage survive.
      const siblingFirst = makeFinding(10, { title: 'Sibling finding 10' });
      const siblingSecond = makeFinding(11, { title: 'Sibling finding 11' });
      const siblingUsage = { inputTokens: 78, outputTokens: 24 };
      h.enqueue({
        text: JSON.stringify({ findings: [siblingFirst, siblingSecond] }),
        usage: siblingUsage,
      });

      const completed = await executeSpecialistStage(binding, request, h.makeDeps());
      expect(h.adapterInvocations).toHaveLength(2);
      expect(h.adapterInvocations[1]?.messages.slice(0, 2)).toEqual(
        h.adapterInvocations[0]?.messages.slice(0, 2),
      );
      expect(completed).toEqual({
        status: 'completed',
        findings: [siblingFirst, siblingSecond],
        usage: siblingUsage,
      });
    },
  );

  it('re-parses serialized text instead of trusting a valid adapter output when text violates the stage contract', async () => {
    vi.useFakeTimers({ now: BASE_NOW });
    const h = createHarness();
    const validFinding = makeFinding(1, { title: 'fabricated-output-sentinel' });
    const violatingFinding = makeFinding(2, {
      title: 'text-only-violation-sentinel',
      evidenceLevel: 'static_tool',
    });
    const textPayload = { findings: [validFinding, violatingFinding] };

    h.enqueue({
      text: JSON.stringify(textPayload),
      // Adapter claims a clean batch in `output`, disagreeing with serialized `text`.
      output: { findings: [validFinding] },
      usage: { inputTokens: 72, outputTokens: 19 },
      expectEnvelopePass: textPayload,
    });

    const rejected = await executeSpecialistStage(binding, request, h.makeDeps());
    expect(h.envelopeChecks).toEqual([true]);
    expect(h.adapterInvocations).toHaveLength(1);
    expect(rejected).toEqual({ status: 'failed', decision: 'incomplete' });
    expect('findings' in rejected).toBe(false);
    expect('usage' in rejected).toBe(false);
    const serialized = JSON.stringify(rejected);
    expect(serialized).not.toContain('fabricated-output-sentinel');
    expect(serialized).not.toContain('text-only-violation-sentinel');

    // A valid sibling on the same runtime and context succeeds cleanly.
    const sibling = makeFinding(20, { title: 'Sibling after disagreement' });
    const siblingUsage = { inputTokens: 70, outputTokens: 18 };
    h.enqueue({
      text: JSON.stringify({ findings: [sibling] }),
      usage: siblingUsage,
    });

    const completed = await executeSpecialistStage(binding, request, h.makeDeps());
    expect(h.adapterInvocations).toHaveLength(2);
    expect(completed).toEqual({
      status: 'completed',
      findings: [sibling],
      usage: siblingUsage,
    });
  });

  it('ignores a violating adapter output when serialized text contains a valid batch', async () => {
    vi.useFakeTimers({ now: BASE_NOW });
    const h = createHarness();
    const validFirst = makeFinding(1, { title: 'Trusted text finding 1' });
    const validSecond = makeFinding(2, { title: 'Trusted text finding 2' });
    const poisonedOutput = makeFinding(3, {
      title: 'poisoned-output-sentinel',
      agentId: 'other-agent',
      headSha: otherHeadSha,
      evidenceLevel: 'static_tool',
      status: 'resolved',
    });
    const usage = { inputTokens: 74, outputTokens: 21 };

    h.enqueue({
      text: JSON.stringify({ findings: [validFirst, validSecond] }),
      output: { findings: [poisonedOutput] },
      usage,
    });

    const completed = await executeSpecialistStage(binding, request, h.makeDeps());
    expect(h.adapterInvocations).toHaveLength(1);
    expect(completed).toEqual({
      status: 'completed',
      findings: [validFirst, validSecond],
      usage,
    });
    expect(JSON.stringify(completed)).not.toContain('poisoned-output-sentinel');
  });
});

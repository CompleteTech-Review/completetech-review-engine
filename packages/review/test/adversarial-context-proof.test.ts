import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  runAdversarialWorkflowSmoke,
  type ChallengerAssessment,
  type PrimaryAssessment,
  type SmokeFixture,
  type SmokeHandlers,
} from '../src/adversarial-workflow-smoke.js';
import type { OfflineArbitrationInput } from '../src/offline-arbitration.js';
import { createSnapshotRetrieval } from '../src/snapshot-retrieval.js';
import { buildWorkflowTurnContext } from '../src/workflow-turn-context.js';
import type { ReviewFile } from '../src/types.js';

const BASE_DOMAIN = 'ctr-shared-pr-context-v1\n';
const TURN_DOMAIN = 'ctr-workflow-turn-context-v1\n';
const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-adversarial-v1.json', import.meta.url),
  ).toString(),
);
const digest = createHash('sha256').update(JSON.stringify(document)).digest('hex');
const pin = { key: 'fixture-adversarial', version: 1, contentDigest: digest };
const expectedTrace = ['start', 'primary', 'challenger', 'arbiter', 'end'];
const companionPath = 'tests/rounding.spec.ts';
const changedPath = 'src/rounding.ts';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface ModelSpec {
  provider: string;
  model: string;
  modelRevision: string;
}

interface RunConfig {
  tag: string;
  tenantId: string;
  runId: string;
  headSha: string;
  change: string;
  findingId: string;
  primaryAgentId: string;
  primaryVendor: string;
  challengerAgentId: string;
  primaryModel: ModelSpec;
  challengerModel: ModelSpec;
  primaryPrivateMarker: string;
  challengerPrivateMarker: string;
  files: readonly ReviewFile[];
  counterevidenceNeedle: string;
  presentVote: 'agree' | 'disagree';
  verifier?: OfflineArbitrationInput['verifier'];
  readThrows?: boolean;
  primaryBudgetBytes?: number;
  challengerBudgetBytes?: number;
  challengerFindingIdOverride?: string;
}

interface RecordedBytes {
  primaryFixture: Buffer;
  primaryContext: Buffer;
  challengerFixture: Buffer;
  challengerFindingsContext: Buffer;
  challengerHistoryContext: Buffer;
  arbiterFixture?: Buffer;
  arbiterPrimary?: Buffer;
  arbiterChallenger?: Buffer;
  observedPaths: string[];
  counterevidenceOutcome: 'found' | 'missing' | 'read_error';
  primaryContextByteLength: number;
  challengerFindingsByteLength: number;
  challengerHistoryByteLength: number;
}

function makeSharedBase(config: RunConfig) {
  const payload = {
    formatVersion: 1 as const,
    binding: {
      tenantId: config.tenantId,
      runId: config.runId,
      snapshotId: `snapshot-${config.tag}`,
      repositoryId: `repo-${config.tag}`,
      pullNumber: 42,
      headSha: config.headSha,
      app: 'review' as const,
      installationId: `install-${config.tag}`,
      githubAppId: 1001,
      githubInstallationId: 2002,
      githubRepositoryId: 3003,
      owner: 'CompleteTech-Review',
      repo: 'synthetic-fixture',
    },
    captureContentHash: sha256(config.change),
    diff: config.change,
    headFiles: config.files.map((file) => ({ path: file.path })),
    auxiliary: {
      symbols: [],
      requirements: [],
      evidence: { tag: config.tag, paths: config.files.map((file) => file.path) },
    },
  };
  const encodedContext = `${BASE_DOMAIN}${JSON.stringify(payload)}`;
  return {
    formatVersion: 1 as const,
    encodedContext,
    contextHash: sha256(encodedContext),
    byteLength: Buffer.byteLength(encodedContext, 'utf8'),
  };
}

function decodeTurnContext(encoded: string): Record<string, unknown> {
  expect(encoded.startsWith(TURN_DOMAIN)).toBe(true);
  return JSON.parse(encoded.slice(TURN_DOMAIN.length)) as Record<string, unknown>;
}

function makeConfig(overrides: Partial<RunConfig> & { tag: string; headChar: string }): RunConfig {
  const { tag, headChar, ...rest } = overrides;
  const headSha = headChar.repeat(40);
  const findingId = rest.findingId ?? 'rounding';
  const primaryAgentId = rest.primaryAgentId ?? `${tag}-primary`;
  const primaryVendor = rest.primaryVendor ?? `${tag}-primary-vendor`;
  const challengerAgentId = rest.challengerAgentId ?? `${tag}-challenger`;
  return {
    tag,
    tenantId: `tenant-${tag}`,
    runId: `run-${tag}`,
    headSha,
    change: `synthetic rounding calculation change (${tag})`,
    findingId,
    primaryAgentId,
    primaryVendor,
    challengerAgentId,
    primaryModel: {
      provider: 'fixture',
      model: 'primary',
      modelRevision: `rev-primary-${tag}-1`,
    },
    challengerModel: {
      provider: 'fixture',
      model: 'challenger',
      modelRevision: `rev-challenger-${tag}-2`,
    },
    primaryPrivateMarker: `PRIMARY_PRIVATE_TRANSCRIPT_${tag.toUpperCase()}`,
    challengerPrivateMarker: `CHALLENGER_HISTORY_${tag.toUpperCase()}`,
    files: [
      { path: changedPath, content: `return total / count; // ${tag}` },
      {
        path: companionPath,
        content: `Expected behavior for ${tag}: rounds to the nearest integer.`,
      },
    ],
    counterevidenceNeedle: `Expected behavior for ${tag}: rounds to the nearest integer.`,
    presentVote: 'disagree',
    verifier: {
      findingId,
      headSha,
      agentId: `${tag}-verifier`,
      vendor: `${tag}-verifier-vendor`,
      tier: 'verifier',
      verdict: 'confirmed',
      evidenceLevel: 'test_reproduced',
      evidenceRef: `fixture:${tag}:${findingId}`,
    },
    ...rest,
  };
}

function createContextProofHandlers(
  config: RunConfig,
  gates?: {
    primaryStarted: Deferred<void>;
    primaryRelease: Deferred<void>;
    challengerStarted: Deferred<void>;
    challengerRelease: Deferred<void>;
    arbiterStarted: Deferred<void>;
    arbiterRelease: Deferred<void>;
  },
) {
  const binding = {
    tenantId: config.tenantId,
    runId: config.runId,
    headSha: config.headSha,
  };
  const sharedBase = makeSharedBase(config);
  const rawRetrieval = createSnapshotRetrieval(config.files);
  const retrieval = {
    list: rawRetrieval.list,
    read: (path: string) => {
      if (config.readThrows && path === companionPath) {
        throw new Error(`synthetic counterevidence read failure (${config.tag})`);
      }
      return rawRetrieval.read(path);
    },
  };

  const recorded: Partial<RecordedBytes> & { observedPaths: string[] } = {
    observedPaths: [],
  };

  const primaryFindingRecord = {
    id: config.findingId,
    fingerprint: `fp-${config.tag}-${config.findingId}`,
    agentId: config.primaryAgentId,
    title: `Rounding defect (${config.tag})`,
    body: `Observed rounding divergence on head ${config.headSha}.`,
    severity: 'blocker' as const,
    evidenceLevel: 'test_reproduced' as const,
    confidence: 0.9,
    file: changedPath,
    headSha: config.headSha,
    status: 'open' as const,
  };

  let primaryCalled = false;
  let challengerCalled = false;
  let arbiterCalled = false;
  let arbiterInput:
    | {
        fixture: SmokeFixture;
        primary: PrimaryAssessment;
        challenger: ChallengerAssessment;
      }
    | undefined;

  const handlers: SmokeHandlers = {
    primary: async (fixture) => {
      primaryCalled = true;
      recorded.primaryFixture = Buffer.from(JSON.stringify(fixture), 'utf8');
      if (gates) {
        gates.primaryStarted.resolve();
        await gates.primaryRelease.promise;
      }

      const context = buildWorkflowTurnContext({
        mode: 'continued',
        binding: { ...binding, headSha: fixture.headSha },
        base: sharedBase,
        turn: {
          id: 'primary',
          dependsOn: ['primary-seed'],
          model: config.primaryModel,
        },
        prior: {
          binding: { ...binding, headSha: fixture.headSha },
          turnId: 'primary-seed',
          model: config.primaryModel,
          transcript: [
            {
              role: 'assistant',
              content: `${config.primaryPrivateMarker} modelRevision=${config.primaryModel.modelRevision}`,
            },
          ],
        },
        budgetBytes: config.primaryBudgetBytes ?? 100_000,
      });

      recorded.primaryContext = Buffer.from(context.encodedContext, 'utf8');
      recorded.primaryContextByteLength = context.byteLength;

      const parsed = decodeTurnContext(context.encodedContext);
      const baseText = String(parsed['base']);
      if (!baseText.includes(fixture.change)) {
        throw new Error('primary context missing shared base change');
      }

      return {
        agentId: config.primaryAgentId,
        vendor: config.primaryVendor,
        finding: {
          id: config.findingId,
          headSha: fixture.headSha,
          agentId: config.primaryAgentId,
          severity: 'blocker',
          evidenceLevel: 'test_reproduced',
          status: 'open',
        },
      };
    },
    challenger: async (fixture) => {
      challengerCalled = true;
      recorded.challengerFixture = Buffer.from(JSON.stringify(fixture), 'utf8');
      if (gates) {
        gates.challengerStarted.resolve();
        await gates.challengerRelease.promise;
      }

      const findingsContext = buildWorkflowTurnContext({
        mode: 'findings-only',
        binding: { ...binding, headSha: fixture.headSha },
        base: sharedBase,
        turn: {
          id: 'challenger',
          dependsOn: ['primary'],
          model: config.challengerModel,
        },
        findings: {
          binding: { ...binding, headSha: fixture.headSha },
          records: [primaryFindingRecord],
        },
        budgetBytes: config.challengerBudgetBytes ?? 100_000,
      });

      const historyContext = buildWorkflowTurnContext({
        mode: 'continued',
        binding: { ...binding, headSha: fixture.headSha },
        base: sharedBase,
        turn: {
          id: 'challenger',
          dependsOn: ['challenger-seed'],
          model: config.challengerModel,
        },
        prior: {
          binding: { ...binding, headSha: fixture.headSha },
          turnId: 'challenger-seed',
          model: config.challengerModel,
          transcript: [
            {
              role: 'assistant',
              content: `${config.challengerPrivateMarker} modelRevision=${config.challengerModel.modelRevision}`,
            },
          ],
        },
        budgetBytes: config.challengerBudgetBytes ?? 100_000,
      });

      recorded.challengerFindingsContext = Buffer.from(findingsContext.encodedContext, 'utf8');
      recorded.challengerFindingsByteLength = findingsContext.byteLength;
      recorded.challengerHistoryContext = Buffer.from(historyContext.encodedContext, 'utf8');
      recorded.challengerHistoryByteLength = historyContext.byteLength;

      recorded.observedPaths.push(companionPath);
      let vote: ChallengerAssessment['vote'];
      try {
        const evidence = retrieval.read(companionPath);
        if (evidence === undefined) {
          recorded.counterevidenceOutcome = 'missing';
          vote = 'abstain';
        } else if (evidence.includes(config.counterevidenceNeedle)) {
          recorded.counterevidenceOutcome = 'found';
          vote = config.presentVote;
        } else {
          recorded.counterevidenceOutcome = 'missing';
          vote = 'abstain';
        }
      } catch {
        recorded.counterevidenceOutcome = 'read_error';
        vote = 'abstain';
      }

      return {
        agentId: config.challengerAgentId,
        findingId: config.challengerFindingIdOverride ?? config.findingId,
        vote,
      };
    },
    arbiter: async (fixture, primary, challenger) => {
      arbiterCalled = true;
      recorded.arbiterFixture = Buffer.from(JSON.stringify(fixture), 'utf8');
      recorded.arbiterPrimary = Buffer.from(JSON.stringify(primary), 'utf8');
      recorded.arbiterChallenger = Buffer.from(JSON.stringify(challenger), 'utf8');
      arbiterInput = {
        fixture: structuredClone(fixture),
        primary: structuredClone(primary),
        challenger: structuredClone(challenger),
      };
      if (gates) {
        gates.arbiterStarted.resolve();
        await gates.arbiterRelease.promise;
      }
      return config.verifier === undefined ? undefined : structuredClone(config.verifier);
    },
  };

  return {
    fixture: { headSha: config.headSha, change: config.change },
    handlers,
    recorded,
    wasPrimaryCalled: () => primaryCalled,
    wasChallengerCalled: () => challengerCalled,
    wasArbiterCalled: () => arbiterCalled,
    getArbiterInput: () => arbiterInput,
  };
}

describe('adversarial context proof', () => {
  it('builds isolated turn contexts with explicit model revisions, records received bytes, and hands intended assessments to arbitration', async () => {
    const config = makeConfig({ tag: 'alpha', headChar: 'a' });
    const harness = createContextProofHandlers(config);

    const result = await runAdversarialWorkflowSmoke(
      { document, pin, fixture: harness.fixture },
      harness.handlers,
    );

    expect(result.status).toBe('complete');
    expect(result.trace.map((entry) => entry.nodeId)).toEqual(expectedTrace);
    expect(result.outcome).toMatchObject({
      outcome: 'veto',
      reason: 'reproduced_blocker',
      dissentingAgentIds: [config.challengerAgentId],
    });
    expect(result).not.toHaveProperty('publication');

    const { recorded } = harness;
    expect(recorded.primaryFixture?.toString('utf8')).toBe(JSON.stringify(harness.fixture));
    expect(recorded.challengerFixture?.toString('utf8')).toBe(JSON.stringify(harness.fixture));
    expect(recorded.arbiterFixture?.toString('utf8')).toBe(JSON.stringify(harness.fixture));
    expect(recorded.primaryContextByteLength).toBe(recorded.primaryContext?.byteLength);
    expect(recorded.challengerFindingsByteLength).toBe(
      recorded.challengerFindingsContext?.byteLength,
    );
    expect(recorded.challengerHistoryByteLength).toBe(
      recorded.challengerHistoryContext?.byteLength,
    );

    const primaryText = recorded.primaryContext!.toString('utf8');
    const challengerFindingsText = recorded.challengerFindingsContext!.toString('utf8');
    const challengerHistoryText = recorded.challengerHistoryContext!.toString('utf8');

    expect(primaryText).toContain(config.primaryPrivateMarker);
    expect(primaryText).toContain(config.primaryModel.modelRevision);
    expect(primaryText).not.toContain(config.challengerPrivateMarker);

    expect(challengerFindingsText).toContain(config.findingId);
    expect(challengerFindingsText).toContain(config.headSha);
    expect(challengerFindingsText).not.toContain(config.primaryPrivateMarker);
    expect(challengerFindingsText).not.toContain('transcript');

    expect(challengerHistoryText).toContain(config.challengerPrivateMarker);
    expect(challengerHistoryText).toContain(config.challengerModel.modelRevision);
    expect(challengerHistoryText).not.toContain(config.primaryPrivateMarker);

    expect(recorded.observedPaths).toEqual([companionPath]);
    expect(recorded.counterevidenceOutcome).toBe('found');

    expect(harness.getArbiterInput()).toEqual({
      fixture: harness.fixture,
      primary: {
        agentId: config.primaryAgentId,
        vendor: config.primaryVendor,
        finding: {
          id: config.findingId,
          headSha: config.headSha,
          agentId: config.primaryAgentId,
          severity: 'blocker',
          evidenceLevel: 'test_reproduced',
          status: 'open',
        },
      },
      challenger: {
        agentId: config.challengerAgentId,
        findingId: config.findingId,
        vote: 'disagree',
      },
    });
    expect(JSON.parse(recorded.arbiterPrimary!.toString('utf8'))).toEqual(
      harness.getArbiterInput()!.primary,
    );
    expect(JSON.parse(recorded.arbiterChallenger!.toString('utf8'))).toEqual(
      harness.getArbiterInput()!.challenger,
    );
  });

  it('retains a human_review outcome when the challenger dissents without verifier evidence', async () => {
    const config = makeConfig({ tag: 'unverified', headChar: 'c', verifier: undefined });
    const harness = createContextProofHandlers(config);

    const result = await runAdversarialWorkflowSmoke(
      { document, pin, fixture: harness.fixture },
      harness.handlers,
    );

    expect(result.status).toBe('complete');
    expect(result.trace.map((entry) => entry.nodeId)).toEqual(expectedTrace);
    expect(result.outcome).toMatchObject({
      outcome: 'human_review',
      reason: 'verifier_evidence_missing',
      dissentingAgentIds: [config.challengerAgentId],
    });
    expect(harness.recorded.challengerFindingsContext?.toString('utf8')).not.toContain(
      config.primaryPrivateMarker,
    );
  });

  it('interleaves two runs over similar changes with different head bindings without crossing evidence', async () => {
    const alphaConfig = makeConfig({
      tag: 'alpha',
      headChar: 'a',
      presentVote: 'disagree',
    });
    const betaConfig = makeConfig({
      tag: 'beta',
      headChar: 'b',
      presentVote: 'agree',
      verifier: undefined,
    });

    const alphaGates = {
      primaryStarted: deferred<void>(),
      primaryRelease: deferred<void>(),
      challengerStarted: deferred<void>(),
      challengerRelease: deferred<void>(),
      arbiterStarted: deferred<void>(),
      arbiterRelease: deferred<void>(),
    };
    const betaGates = {
      primaryStarted: deferred<void>(),
      primaryRelease: deferred<void>(),
      challengerStarted: deferred<void>(),
      challengerRelease: deferred<void>(),
      arbiterStarted: deferred<void>(),
      arbiterRelease: deferred<void>(),
    };

    const alpha = createContextProofHandlers(alphaConfig, alphaGates);
    const beta = createContextProofHandlers(betaConfig, betaGates);

    const alphaPromise = runAdversarialWorkflowSmoke(
      { document, pin, fixture: alpha.fixture },
      alpha.handlers,
    );
    const betaPromise = runAdversarialWorkflowSmoke(
      { document, pin, fixture: beta.fixture },
      beta.handlers,
    );

    await Promise.all([alphaGates.primaryStarted.promise, betaGates.primaryStarted.promise]);
    betaGates.primaryRelease.resolve();
    await betaGates.challengerStarted.promise;
    alphaGates.primaryRelease.resolve();
    await alphaGates.challengerStarted.promise;

    alphaGates.challengerRelease.resolve();
    await alphaGates.arbiterStarted.promise;
    betaGates.challengerRelease.resolve();
    await betaGates.arbiterStarted.promise;

    betaGates.arbiterRelease.resolve();
    alphaGates.arbiterRelease.resolve();

    const [alphaResult, betaResult] = await Promise.all([alphaPromise, betaPromise]);

    expect(alphaResult).toMatchObject({
      status: 'complete',
      challenger: {
        agentId: alphaConfig.challengerAgentId,
        findingId: 'rounding',
        vote: 'disagree',
      },
      outcome: { outcome: 'veto', dissentingAgentIds: [alphaConfig.challengerAgentId] },
    });
    expect(betaResult).toMatchObject({
      status: 'complete',
      challenger: { agentId: betaConfig.challengerAgentId, findingId: 'rounding', vote: 'agree' },
      outcome: { outcome: 'not_disputed', reason: 'no_dissent', dissentingAgentIds: [] },
    });

    const alphaBytes = [
      alpha.recorded.primaryFixture!,
      alpha.recorded.primaryContext!,
      alpha.recorded.challengerFixture!,
      alpha.recorded.challengerFindingsContext!,
      alpha.recorded.challengerHistoryContext!,
      alpha.recorded.arbiterFixture!,
      alpha.recorded.arbiterPrimary!,
      alpha.recorded.arbiterChallenger!,
    ]
      .map((buf) => buf.toString('utf8'))
      .join('\n');

    const betaBytes = [
      beta.recorded.primaryFixture!,
      beta.recorded.primaryContext!,
      beta.recorded.challengerFixture!,
      beta.recorded.challengerFindingsContext!,
      beta.recorded.challengerHistoryContext!,
      beta.recorded.arbiterFixture!,
      beta.recorded.arbiterPrimary!,
      beta.recorded.arbiterChallenger!,
    ]
      .map((buf) => buf.toString('utf8'))
      .join('\n');

    for (const forbiddenInAlpha of [
      betaConfig.headSha,
      betaConfig.runId,
      betaConfig.primaryPrivateMarker,
      betaConfig.challengerPrivateMarker,
      betaConfig.primaryModel.modelRevision,
      betaConfig.challengerModel.modelRevision,
      betaConfig.counterevidenceNeedle,
    ]) {
      expect(alphaBytes).not.toContain(forbiddenInAlpha);
    }

    for (const forbiddenInBeta of [
      alphaConfig.headSha,
      alphaConfig.runId,
      alphaConfig.primaryPrivateMarker,
      alphaConfig.challengerPrivateMarker,
      alphaConfig.primaryModel.modelRevision,
      alphaConfig.challengerModel.modelRevision,
      alphaConfig.counterevidenceNeedle,
    ]) {
      expect(betaBytes).not.toContain(forbiddenInBeta);
    }

    expect(alpha.recorded.challengerFindingsContext!.toString('utf8')).not.toContain(
      alphaConfig.primaryPrivateMarker,
    );
    expect(beta.recorded.challengerFindingsContext!.toString('utf8')).not.toContain(
      betaConfig.primaryPrivateMarker,
    );
  });

  it('maps unavailable counterevidence (missing file and read error) to abstention and not_disputed', async () => {
    const missingConfig = makeConfig({
      tag: 'missing-ev',
      headChar: 'd',
      files: [{ path: changedPath, content: 'return total / count;' }],
      verifier: undefined,
    });
    const missing = createContextProofHandlers(missingConfig);
    const missingResult = await runAdversarialWorkflowSmoke(
      { document, pin, fixture: missing.fixture },
      missing.handlers,
    );

    expect(missing.recorded.counterevidenceOutcome).toBe('missing');
    expect(missingResult).toMatchObject({
      status: 'complete',
      challenger: { findingId: 'rounding', vote: 'abstain' },
      outcome: { outcome: 'not_disputed', reason: 'no_dissent', dissentingAgentIds: [] },
    });

    const readErrorConfig = makeConfig({
      tag: 'read-err',
      headChar: 'e',
      readThrows: true,
      verifier: undefined,
    });
    const readError = createContextProofHandlers(readErrorConfig);
    const readErrorResult = await runAdversarialWorkflowSmoke(
      { document, pin, fixture: readError.fixture },
      readError.handlers,
    );

    expect(readError.recorded.counterevidenceOutcome).toBe('read_error');
    expect(readErrorResult).toMatchObject({
      status: 'complete',
      challenger: { findingId: 'rounding', vote: 'abstain' },
      outcome: { outcome: 'not_disputed', reason: 'no_dissent', dissentingAgentIds: [] },
    });
  });

  it('stops at the failing node when buildWorkflowTurnContext fails on budget overflow', async () => {
    const primaryFailConfig = makeConfig({
      tag: 'primary-budget',
      headChar: '1',
      primaryBudgetBytes: 10,
    });
    const primaryFail = createContextProofHandlers(primaryFailConfig);
    const primaryFailResult = await runAdversarialWorkflowSmoke(
      { document, pin, fixture: primaryFail.fixture },
      primaryFail.handlers,
    );

    expect(primaryFailResult).toMatchObject({
      status: 'incomplete',
      failedNode: 'primary',
      trace: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'primary', status: 'failed' },
      ],
      graph: { prevented: ['arbiter', 'challenger', 'end'] },
    });
    expect(primaryFailResult).not.toHaveProperty('primary');
    expect(primaryFailResult).not.toHaveProperty('challenger');
    expect(primaryFail.wasChallengerCalled()).toBe(false);
    expect(primaryFail.wasArbiterCalled()).toBe(false);

    const challengerFailConfig = makeConfig({
      tag: 'challenger-budget',
      headChar: '2',
      challengerBudgetBytes: 10,
    });
    const challengerFail = createContextProofHandlers(challengerFailConfig);
    const challengerFailResult = await runAdversarialWorkflowSmoke(
      { document, pin, fixture: challengerFail.fixture },
      challengerFail.handlers,
    );

    expect(challengerFailResult).toMatchObject({
      status: 'incomplete',
      failedNode: 'challenger',
      trace: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'primary', status: 'succeeded' },
        { nodeId: 'challenger', status: 'failed' },
      ],
      graph: { prevented: ['arbiter', 'end'] },
      primary: { agentId: challengerFailConfig.primaryAgentId },
    });
    expect(challengerFailResult).not.toHaveProperty('challenger');
    expect(challengerFail.wasArbiterCalled()).toBe(false);
  });

  it('rejects a conflicting challenger finding ID before arbitration using the existing incomplete outcome', async () => {
    const config = makeConfig({
      tag: 'conflict',
      headChar: '3',
      challengerFindingIdOverride: 'different-finding-id',
    });
    const harness = createContextProofHandlers(config);

    const result = await runAdversarialWorkflowSmoke(
      { document, pin, fixture: harness.fixture },
      harness.handlers,
    );

    expect(result).toMatchObject({
      status: 'incomplete',
      failedNode: 'challenger',
      trace: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'primary', status: 'succeeded' },
        { nodeId: 'challenger', status: 'failed' },
      ],
      graph: { prevented: ['arbiter', 'end'] },
      primary: {
        agentId: config.primaryAgentId,
        finding: { id: config.findingId },
      },
    });
    expect(result).not.toHaveProperty('challenger');
    expect(harness.wasArbiterCalled()).toBe(false);
    expect(harness.recorded.challengerFindingsContext!.toString('utf8')).not.toContain(
      config.primaryPrivateMarker,
    );
  });
});

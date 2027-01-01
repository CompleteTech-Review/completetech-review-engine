import { createHash } from 'node:crypto';
import type * as Database from '@ctr/db';
import type {
  ReviewExecutionOutcome,
  ReviewExecutionReceipt,
  ReviewExecutionRequest,
  ReviewExecutionSnapshot,
  TenantDatabase,
} from '@ctr/db';
import type * as Review from '@ctr/review';
import type {
  MockStageResult,
  ReviewInput,
  SharedPrContextArtifactRepository,
  TrustedSharedContextReader,
} from '@ctr/review';

type SharedPrContextArtifact = Awaited<ReturnType<typeof Review.consumeSharedPrContext>>;
type TrustedSharedContextRequirementsLoader = NonNullable<
  Parameters<typeof Review.consumeSharedPrContext>[4]
>;
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareReview } from '../src/activities.js';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../src/mock-execution.js';
import { LOCAL_SHARED_CONTEXT_MAX_BYTES } from '../src/shared-context.js';

interface RecordedStageCall {
  readonly stage: 'base' | 'observed';
  readonly input: ReviewInput;
  readonly result: MockStageResult;
}

const seam = vi.hoisted(() => ({
  storeRun:
    vi.fn<
      (
        request: ReviewExecutionRequest,
        operation: (snapshot: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
      ) => Promise<ReviewExecutionReceipt>
    >(),
  stageCalls: [] as RecordedStageCall[],
}));

vi.mock('@ctr/db', async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  openReviewExecutionStore: () => ({
    run: (
      request: ReviewExecutionRequest,
      operation: (snapshot: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
    ) => seam.storeRun(request, operation),
  }),
}));

vi.mock('@ctr/review', async (importOriginal) => {
  const original = await importOriginal<typeof Review>();
  return {
    ...original,
    executeMockStage: vi.fn(async (input: ReviewInput): Promise<MockStageResult> => {
      const result = await original.runMockReview(input);
      const composed = original.composeConsolidatedReview(result);
      const publication = {
        ...composed,
        review: { ...composed.review, body: `${composed.review.body}\n[stage-1-marker]` },
      };
      const stageResult: MockStageResult = {
        executionStatus: 'completed',
        decision: result.decision.outcome,
        headSha: input.headSha,
        evidence: {
          model: 'ctr-mock/heuristic-v1',
          result,
          publication,
        },
      };
      seam.stageCalls.push({
        stage: 'base',
        input: structuredClone(input),
        result: stageResult,
      });
      return stageResult;
    }),
    executeObservedMockStage: vi.fn(async (input: ReviewInput): Promise<MockStageResult> => {
      const { result, observations } = await original.runObservedMockReview(input, {
        now: () => new Date('2027-01-01T00:00:00.000Z'),
      });
      const composed = original.composeConsolidatedReview(result);
      const publication = {
        ...composed,
        review: { ...composed.review, body: `${composed.review.body}\n[stage-2-marker]` },
      };
      const stageResult: MockStageResult = {
        executionStatus: 'completed',
        decision: result.decision.outcome,
        headSha: input.headSha,
        evidence: {
          model: 'ctr-mock/heuristic-v1',
          result,
          publication,
          observations,
        },
      };
      seam.stageCalls.push({
        stage: 'observed',
        input: structuredClone(input),
        result: stageResult,
      });
      return stageResult;
    }),
  };
});

const { consumeSharedPrContext } = await import('@ctr/review');

const tenantId = '00000000-0000-4000-8000-000000000001';
const runId = '00000000-0000-4000-8000-000000000002';
const snapshotId = '00000000-0000-4000-8000-000000000003';
const repositoryId = '00000000-0000-4000-8000-000000000004';
const installationId = '00000000-0000-4000-8000-000000000005';
const headSha = 'a'.repeat(40);
const owner = 'CompleteTech-Review';
const repo = 'sandbox';
const repository = `${owner}/${repo}`;
const pullRequestNumber = 7;

const environment: NodeJS.ProcessEnv = {
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_DATABASE_URL: 'postgres://tenant:secret-canary@127.0.0.1/database',
  CTR_MOCK_TENANT_ID: tenantId,
};

const runBinding = {
  tenantId,
  repository,
  pullRequestNumber,
  headSha,
  persistedRunId: runId,
};

const sharedContextBinding = {
  tenantId,
  runId,
  snapshotId,
  repositoryId,
  pullNumber: pullRequestNumber,
  headSha,
  app: 'review' as const,
  installationId,
  githubAppId: 1,
  githubInstallationId: 2,
  githubRepositoryId: 3,
  owner,
  repo,
};

const admittedFiles = [
  { filename: 'notes.txt', status: 'added', content: 'admitted context note\n' },
  { filename: 'src/app.ts', status: 'added', content: 'export const run = () => eval("1");\n' },
];

function gitBlobSha(content: string): string {
  return createHash('sha1')
    .update(`blob ${Buffer.byteLength(content, 'utf8')}\0`)
    .update(content, 'utf8')
    .digest('hex');
}

function buildCapture(files = admittedFiles) {
  const document = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: sharedContextBinding.githubInstallationId,
    repositoryId: sharedContextBinding.githubRepositoryId,
    owner,
    repo,
    pullNumber: pullRequestNumber,
    headSha,
    baseSha: headSha,
    mergeBaseSha: headSha,
    files: files.map((file) => ({
      filename: file.filename,
      status: file.status,
      sha: gitBlobSha(file.content),
      additions: 1,
      deletions: 0,
      changes: 1,
      content: file.content,
    })),
    diff: '',
  });
  return {
    tenantId,
    runId,
    snapshotId,
    repositoryId,
    pullNumber: pullRequestNumber,
    headSha,
    app: 'review' as const,
    installationId,
    githubAppId: sharedContextBinding.githubAppId,
    document,
    contentHash: createHash('sha256').update(document, 'utf8').digest('hex'),
  };
}

function createInMemoryArtifactRepository() {
  const stored = new Map<string, SharedPrContextArtifact>();
  let createCalls = 0;
  let getOrCreateCalls = 0;
  const repositoryImpl: SharedPrContextArtifactRepository = {
    async getOrCreate(key, create) {
      getOrCreateCalls += 1;
      const cacheKey = `${key.tenantId}:${key.runId}`;
      const existing = stored.get(cacheKey);
      if (existing) return existing;
      createCalls += 1;
      const artifact = await create();
      const frozen = Object.freeze({ ...artifact });
      stored.set(cacheKey, frozen);
      return frozen;
    },
  };
  return {
    repository: repositoryImpl,
    artifactFor(targetTenantId: string, targetRunId: string) {
      return stored.get(`${targetTenantId}:${targetRunId}`);
    },
    counts: () => ({ getOrCreateCalls, createCalls }),
  };
}

function createControlledExecutionStore(initialSnapshot: ReviewExecutionSnapshot) {
  let snapshot = initialSnapshot;
  let receipt: ReviewExecutionReceipt | undefined;
  let committedOutcome: ReviewExecutionOutcome | undefined;
  let configurationSeen: ReviewExecutionRequest['configuration'] | undefined;
  let runCalls = 0;
  let operationCalls = 0;

  seam.storeRun.mockImplementation(async (request, operation) => {
    runCalls += 1;
    configurationSeen = request.configuration;
    if (request.signal?.aborted) {
      throw request.signal.reason ?? new Error('aborted');
    }
    if (
      receipt &&
      request.tenantId === snapshot.tenantId &&
      request.runId === receipt.runId &&
      request.expectedHeadSha === receipt.headSha &&
      request.expectedRepository === snapshot.repository &&
      request.expectedPullRequestNumber === snapshot.pullRequestNumber
    ) {
      return { ...receipt, replayed: true };
    }
    operationCalls += 1;
    const outcome = await operation(snapshot);
    committedOutcome = outcome;
    const evidenceDigest = createHash('sha256').update(JSON.stringify(outcome)).digest('hex');
    receipt = {
      runId: request.runId,
      headSha: request.expectedHeadSha,
      inputDigest: '1'.repeat(64),
      configurationDigest: '2'.repeat(64),
      evidenceDigest,
      outcome,
      replayed: false,
    };
    return receipt;
  });

  return {
    setSnapshot(next: ReviewExecutionSnapshot) {
      snapshot = next;
    },
    state: () => ({
      runCalls,
      operationCalls,
      receipt,
      committedOutcome,
      configurationSeen,
    }),
  };
}

function buildRequirementsSection(items: Array<{ id: string; text: string }>, sourceId: string) {
  return {
    formatVersion: 1 as const,
    status: 'complete' as const,
    tenantId,
    runId,
    snapshotId,
    headSha,
    sourceId,
    sourceDigest: createHash('sha256').update(JSON.stringify(items), 'utf8').digest('hex'),
    items,
  };
}

function buildSnapshot(files = admittedFiles): ReviewExecutionSnapshot {
  return {
    tenantId,
    repository,
    pullRequestNumber,
    headSha,
    files: files.map((file) => ({ path: file.filename, content: file.content })),
    sourceFiles: [],
  };
}

const database = {} as TenantDatabase;

afterEach(() => {
  seam.storeRun.mockReset();
  seam.stageCalls.length = 0;
});

describe('observed mock executor with shared context and replay', () => {
  it('runs both observed stages on committed context files, replays without extra stage work, and rejects revoked or mismatched runs', async () => {
    const capture = buildCapture();
    const reader: TrustedSharedContextReader = {
      read: vi.fn(async () => ({ binding: sharedContextBinding, capture })),
    };
    const artifactRepo = createInMemoryArtifactRepository();
    const pinnedRequirements = [
      { id: 'REQ-009', text: 'Bind review context to immutable snapshot.' },
      { id: 'REQ-044', text: 'Preserve provenance for linked requirements.' },
    ];
    let currentRequirements = buildRequirementsSection(
      pinnedRequirements,
      'fixture-linked-requirements-v1',
    );
    const requirementsLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => currentRequirements),
    };
    const loadedArtifacts: SharedPrContextArtifact[] = [];
    const sharedContext = {
      async load(
        targetTenantId: string,
        targetRunId: string,
        expectedHeadSha: string,
        signal?: AbortSignal,
      ) {
        const artifact = await consumeSharedPrContext(
          reader,
          artifactRepo.repository,
          {
            tenantId: targetTenantId,
            runId: targetRunId,
            expectedHeadSha,
            budgetBytes: LOCAL_SHARED_CONTEXT_MAX_BYTES,
          },
          signal,
          requirementsLoader,
        );
        loadedArtifacts.push(artifact);
        return artifact;
      },
    };
    const store = createControlledExecutionStore(buildSnapshot());
    const observedBinding = { bind: vi.fn(), verify: vi.fn() };
    const executor = createMockReviewExecutor(
      readMockWorkerConfiguration(environment)!,
      database,
      sharedContext,
      observedBinding as never,
    );
    const prepared = await prepareReview(runBinding);

    // 1. Initial run composes shared context and observed two-stage execution.
    const first = await executor.execute(prepared);
    expect(first).toMatchObject({
      reviewId: prepared.reviewId,
      headSha,
      status: 'completed',
      decision: 'blocking',
      persistedRunId: runId,
      replayed: false,
    });
    expect(store.state().configurationSeen?.configurationVersion).toBe('mock-observed-v1');
    expect(seam.stageCalls).toHaveLength(2);
    expect(seam.stageCalls.map((call) => call.stage)).toEqual(['base', 'observed']);

    const expectedFiles = admittedFiles.map((file) => ({
      path: file.filename,
      content: file.content,
    }));
    const [stage1, stage2] = seam.stageCalls as [RecordedStageCall, RecordedStageCall];
    expect(stage1.input.files).toEqual(expectedFiles);
    expect(stage2.input.files).toEqual(expectedFiles);

    const committed = store.state().committedOutcome!;
    const finalObservations = stage2.result.evidence.observations!;
    expect(finalObservations.length).toBeGreaterThan(0);
    expect(committed.observations).toBe(finalObservations);
    expect(
      finalObservations.every(
        (observation) =>
          observation.finding.headSha === headSha &&
          expectedFiles.some((file) => file.path === observation.finding.file),
      ),
    ).toBe(true);
    const stage2Findings = stage2.result.evidence.result!.findings.map((finding) => finding.id);
    expect(finalObservations.map((observation) => observation.finding.id)).toEqual(stage2Findings);

    // Only the final stage publication reaches the store commit.
    expect(committed.publication).toBe(stage2.result.evidence.publication);
    expect(committed.publication).not.toBe(stage1.result.evidence.publication);
    expect((committed.publication as { review: { body: string } }).review.body).toContain(
      '[stage-2-marker]',
    );
    expect((committed.publication as { review: { body: string } }).review.body).not.toContain(
      '[stage-1-marker]',
    );

    const firstArtifact = artifactRepo.artifactFor(tenantId, runId)!;
    const firstBody = JSON.parse(
      firstArtifact.encodedContext.slice('ctr-shared-pr-context-v1\n'.length),
    ) as { auxiliary: { requirements: typeof currentRequirements } };
    expect(firstBody.auxiliary.requirements).toMatchObject({
      status: 'complete',
      sourceId: 'fixture-linked-requirements-v1',
      items: pinnedRequirements,
    });
    expect(reader.read).toHaveBeenCalledTimes(1);
    expect(requirementsLoader.load).toHaveBeenCalledTimes(1);
    expect(artifactRepo.counts()).toEqual({ getOrCreateCalls: 1, createCalls: 1 });

    // 2. Replay after changing the loader fixture: fresh admission, unchanged context bytes, no extra stage work.
    currentRequirements = buildRequirementsSection(
      [{ id: 'REQ-999', text: 'Changed fixture that must not replace committed bytes.' }],
      'fixture-linked-requirements-v2',
    );
    const replayed = await executor.execute(prepared);
    expect(replayed).toMatchObject({
      reviewId: prepared.reviewId,
      headSha,
      status: 'completed',
      decision: 'blocking',
      persistedRunId: runId,
      evidenceDigest: first.evidenceDigest,
      replayed: true,
    });
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(requirementsLoader.load).toHaveBeenCalledTimes(1);
    expect(artifactRepo.counts()).toEqual({ getOrCreateCalls: 2, createCalls: 1 });
    expect(loadedArtifacts[1]).toEqual(firstArtifact);
    expect(loadedArtifacts[1]!.encodedContext).toBe(firstArtifact.encodedContext);
    expect(loadedArtifacts[1]!.contextHash).toBe(firstArtifact.contextHash);
    expect(seam.stageCalls).toHaveLength(2);
    expect(store.state().operationCalls).toBe(1);

    // 3. Revoked replay cannot succeed and performs no artifact or stage work.
    const denied = new Error('capture access revoked');
    vi.mocked(reader.read).mockRejectedValueOnce(denied);
    await expect(executor.execute(prepared)).rejects.toBe(denied);
    expect(reader.read).toHaveBeenCalledTimes(3);
    expect(artifactRepo.counts()).toEqual({ getOrCreateCalls: 2, createCalls: 1 });
    expect(store.state().runCalls).toBe(2);
    expect(seam.stageCalls).toHaveLength(2);
  }, 30000);

  it('rejects a store snapshot differing in one file before invoking either stage', async () => {
    const capture = buildCapture();
    const reader: TrustedSharedContextReader = {
      read: vi.fn(async () => ({ binding: sharedContextBinding, capture })),
    };
    const artifactRepo = createInMemoryArtifactRepository();
    const requirementsLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () =>
        buildRequirementsSection(
          [{ id: 'REQ-049', text: 'Reject mismatched snapshot files.' }],
          'fixture-linked-requirements-v1',
        ),
      ),
    };
    const sharedContext = {
      load: (
        targetTenantId: string,
        targetRunId: string,
        expectedHeadSha: string,
        signal?: AbortSignal,
      ) =>
        consumeSharedPrContext(
          reader,
          artifactRepo.repository,
          {
            tenantId: targetTenantId,
            runId: targetRunId,
            expectedHeadSha,
            budgetBytes: LOCAL_SHARED_CONTEXT_MAX_BYTES,
          },
          signal,
          requirementsLoader,
        ),
    };
    const driftedFiles = [
      { ...admittedFiles[0]!, content: 'store snapshot drifted\n' },
      admittedFiles[1]!,
    ];
    const store = createControlledExecutionStore(buildSnapshot(driftedFiles));
    const observedBinding = { bind: vi.fn(), verify: vi.fn() };
    const executor = createMockReviewExecutor(
      readMockWorkerConfiguration(environment)!,
      database,
      sharedContext,
      observedBinding as never,
    );

    await expect(executor.execute(await prepareReview(runBinding))).rejects.toThrow(
      'Mock review shared context capture mismatch',
    );
    expect(seam.stageCalls).toHaveLength(0);
    expect(store.state().receipt).toBeUndefined();
    expect(store.state().committedOutcome).toBeUndefined();
  }, 30000);
});

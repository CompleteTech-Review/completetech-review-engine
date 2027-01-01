import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PIPELINE_RETRY_CONCLUSION_EDGES_MAX_RECORDS_PER_SIDE,
  PIPELINE_RETRY_CONCLUSION_EDGES_MAX_TOTAL_RECORDS,
  PIPELINE_RETRY_CONCLUSION_EDGES_MAX_WORKFLOWS,
  PIPELINE_RETRY_CONCLUSION_EDGES_VERSION,
  comparePipelineRetryConclusionEdges,
  extractDeterminateChangedRetryEdgeWitnesses,
  projectPipelineRetryConclusionEdges,
  type PipelineChangedRetryEdgeWitness,
  type PipelineRetryConclusionEdgeSideInput,
  type PipelineRetryConclusionEdgeWitness,
  type PipelineRetryEdgeUnknownReason,
} from '../src/pipeline-retry-conclusion-edges.js';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';

const REPOSITORY_ID = 42;
const BASELINE_HEAD = 'a'.repeat(40);
const CURRENT_HEAD = 'b'.repeat(40);
const OTHER_HEAD = 'c'.repeat(40);

const BASELINE_SCOPE: PipelineRunScope = {
  repositoryId: REPOSITORY_ID,
  headSha: BASELINE_HEAD,
};

const CURRENT_SCOPE: PipelineRunScope = {
  repositoryId: REPOSITORY_ID,
  headSha: CURRENT_HEAD,
};

const CI_WORKFLOW = '.github/workflows/ci.yml';
const DEPLOY_WORKFLOW = '.github/workflows/deploy.yml';
const LINT_WORKFLOW = '.github/workflows/lint.yml';
const RELEASE_WORKFLOW = '.github/workflows/release.yml';

function makeRecord(
  scope: PipelineRunScope,
  overrides: Partial<PipelineRunHistoryRecord> = {},
): PipelineRunHistoryRecord {
  return {
    repositoryId: scope.repositoryId,
    headSha: scope.headSha,
    workflowId: CI_WORKFLOW,
    runId: 1001,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

interface FixtureRecord extends Omit<PipelineRunHistoryRecord, keyof PipelineRunScope> {
  readonly headSha?: string;
  readonly repositoryId?: number;
}

interface FixtureSide {
  readonly truncated?: boolean;
  readonly records: readonly FixtureRecord[];
}

interface ExpectedUnknownWorkflow {
  readonly workflowId: string;
  readonly reasons: readonly PipelineRetryEdgeUnknownReason[];
  readonly currentPendingLossCount: number;
  readonly currentMissingOrdinalLossCount: number;
  readonly currentObservedEdgeWitnesses: readonly PipelineRetryConclusionEdgeWitness[];
}

interface CorpusCase {
  readonly id: string;
  readonly labelKind: 'defect' | 'clean' | 'unknown';
  readonly description: string;
  readonly workflowIds: readonly string[];
  readonly baseline: FixtureSide;
  readonly current: FixtureSide;
  readonly expectedCounts?: {
    readonly currentDeduplicated?: number;
    readonly currentIgnoredOtherHead?: number;
    readonly currentIgnoredUnrelatedWorkflow?: number;
  };
  readonly expectedFinalTotalsEqualByWorkflow?: Readonly<Record<string, boolean>>;
  readonly expectedChangedWitnesses: readonly PipelineChangedRetryEdgeWitness[];
  readonly expectedUnknownWorkflows: readonly ExpectedUnknownWorkflow[];
}

interface Corpus {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly moduleVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly isProductionFloor: boolean;
  readonly scope: string;
  readonly replayCommand: string;
  readonly repositoryId: number;
  readonly baselineHeadSha: string;
  readonly currentHeadSha: string;
  readonly otherHeadSha: string;
  readonly cases: readonly CorpusCase[];
}

interface ScopedWitness extends PipelineChangedRetryEdgeWitness {
  readonly caseId: string;
}

interface WitnessScore {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const CORPUS_PATH = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/pipeline-retry-conclusion-edges-v1/corpus.json',
    import.meta.url,
  ),
);

const EXPECTED_REPLAY_COMMAND =
  'pnpm --filter @ctr/evidence exec vitest run test/pipeline-retry-conclusion-edges.test.ts --maxWorkers=1';

function witnessKey(witness: ScopedWitness): string {
  return JSON.stringify([
    witness.caseId,
    witness.workflowId,
    witness.side,
    witness.change,
    witness.fromConclusion,
    witness.toConclusion,
    witness.runId,
    witness.fromAttempt,
    witness.toAttempt,
  ]);
}

function scoreOneToOne(
  expected: readonly ScopedWitness[],
  actual: readonly ScopedWitness[],
): WitnessScore {
  const remaining = expected.map(witnessKey);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(witnessKey(item));
    if (index < 0) {
      continue;
    }
    truePositives += 1;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function hydrateSide(
  repositoryId: number,
  headSha: string,
  side: FixtureSide,
): PipelineRetryConclusionEdgeSideInput {
  return {
    scope: { repositoryId, headSha },
    records: side.records.map((record) => ({
      repositoryId: record.repositoryId ?? repositoryId,
      headSha: record.headSha ?? headSha,
      workflowId: record.workflowId,
      runId: record.runId,
      attempt: record.attempt,
      status: record.status,
      conclusion: record.conclusion,
    })),
    ...(side.truncated !== undefined ? { truncated: side.truncated } : {}),
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(CORPUS_PATH, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('pipeline-retry-conclusion-edges-v1');
  expect(corpus.moduleVersion).toBe(PIPELINE_RETRY_CONCLUSION_EDGES_VERSION);
  expect(corpus.evidenceLevel).toBe('static_tool');
  expect(corpus.isProductionFloor).toBe(false);
  expect(corpus.replayCommand).toBe(EXPECTED_REPLAY_COMMAND);
  expect(corpus.scope).toMatch(/synthetic/i);
  expect(corpus.scope).toMatch(/no network/i);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('projectPipelineRetryConclusionEdges and comparePipelineRetryConclusionEdges', () => {
  it('distinguishes two histories with identical final counts and different transitions', () => {
    const comparison = comparePipelineRetryConclusionEdges({
      workflowIds: [CI_WORKFLOW, LINT_WORKFLOW],
      baseline: {
        scope: BASELINE_SCOPE,
        records: [
          makeRecord(BASELINE_SCOPE, { runId: 10, attempt: 1, conclusion: 'failure' }),
          makeRecord(BASELINE_SCOPE, { runId: 10, attempt: 2, conclusion: 'success' }),
          makeRecord(BASELINE_SCOPE, { runId: 11, attempt: 1, conclusion: 'cancelled' }),
          makeRecord(BASELINE_SCOPE, { runId: 11, attempt: 2, conclusion: 'failure' }),
          makeRecord(BASELINE_SCOPE, {
            workflowId: LINT_WORKFLOW,
            runId: 12,
            attempt: 1,
            conclusion: 'success',
          }),
        ],
      },
      current: {
        scope: CURRENT_SCOPE,
        records: [
          makeRecord(CURRENT_SCOPE, { runId: 20, attempt: 1, conclusion: 'timed_out' }),
          makeRecord(CURRENT_SCOPE, { runId: 20, attempt: 2, conclusion: 'success' }),
          makeRecord(CURRENT_SCOPE, { runId: 21, attempt: 1, conclusion: 'success' }),
          makeRecord(CURRENT_SCOPE, { runId: 21, attempt: 2, conclusion: 'failure' }),
          makeRecord(CURRENT_SCOPE, {
            workflowId: LINT_WORKFLOW,
            runId: 22,
            attempt: 1,
            conclusion: 'success',
          }),
        ],
      },
    });

    expect(comparison.provenance).toEqual({
      moduleVersion: PIPELINE_RETRY_CONCLUSION_EDGES_VERSION,
      evidenceLevel: 'static_tool',
      evidenceCeiling: 'static_tool',
      source: 'supplied_run_history',
      executesActions: false,
      infersCauses: false,
    });
    expect(comparison.bounds).toEqual({
      maxWorkflows: PIPELINE_RETRY_CONCLUSION_EDGES_MAX_WORKFLOWS,
      maxRecordsPerSide: PIPELINE_RETRY_CONCLUSION_EDGES_MAX_RECORDS_PER_SIDE,
      maxTotalRecords: PIPELINE_RETRY_CONCLUSION_EDGES_MAX_TOTAL_RECORDS,
    });
    expect(comparison.determinateWorkflowIds).toEqual([CI_WORKFLOW, LINT_WORKFLOW]);
    expect(comparison.unknownWorkflowIds).toEqual([]);

    const ci = comparison.workflows.find((w) => w.workflowId === CI_WORKFLOW)!;
    const lint = comparison.workflows.find((w) => w.workflowId === LINT_WORKFLOW)!;

    expect(ci.comparability).toBe('complete');
    expect(ci.unknownReasons).toEqual([]);
    expect(ci.finalConclusionTotalsEqual).toBe(true);
    expect(ci.baseline.finalConclusionCounts).toEqual({ failure: 1, success: 1 });
    expect(ci.current.finalConclusionCounts).toEqual({ failure: 1, success: 1 });
    expect(ci.retryPathChanged).toBe(true);
    expect(
      ci.changedEdges.map((edge) => [edge.fromConclusion, edge.toConclusion, edge.change]),
    ).toEqual([
      ['cancelled', 'failure', 'removed'],
      ['failure', 'success', 'removed'],
      ['success', 'failure', 'added'],
      ['timed_out', 'success', 'added'],
    ]);

    expect(lint.finalConclusionTotalsEqual).toBe(true);
    expect(lint.retryPathChanged).toBe(false);
    expect(lint.changedEdges).toEqual([]);

    expect(Object.isFrozen(comparison)).toBe(true);
    expect(Object.isFrozen(comparison.workflows)).toBe(true);
    expect(Object.isFrozen(ci.changedEdges)).toBe(true);
    expect(Object.isFrozen(ci.changedEdges[0])).toBe(true);
  });

  it('retains repeated identical outcomes with exact per-attempt witnesses', () => {
    const projection = projectPipelineRetryConclusionEdges({
      scope: CURRENT_SCOPE,
      workflowIds: [DEPLOY_WORKFLOW],
      records: [
        makeRecord(CURRENT_SCOPE, {
          workflowId: DEPLOY_WORKFLOW,
          runId: 300,
          attempt: 3,
          conclusion: 'failure',
        }),
        makeRecord(CURRENT_SCOPE, {
          workflowId: DEPLOY_WORKFLOW,
          runId: 300,
          attempt: 1,
          conclusion: 'failure',
        }),
        makeRecord(CURRENT_SCOPE, {
          workflowId: DEPLOY_WORKFLOW,
          runId: 300,
          attempt: 2,
          conclusion: 'failure',
        }),
        makeRecord(CURRENT_SCOPE, {
          workflowId: DEPLOY_WORKFLOW,
          runId: 301,
          attempt: 1,
          conclusion: 'success',
        }),
        makeRecord(CURRENT_SCOPE, {
          workflowId: DEPLOY_WORKFLOW,
          runId: 301,
          attempt: 2,
          conclusion: 'success',
        }),
      ],
    });

    expect(projection.edgeGroups).toEqual([
      {
        workflowId: DEPLOY_WORKFLOW,
        fromConclusion: 'failure',
        toConclusion: 'failure',
        count: 2,
        witnesses: [
          {
            workflowId: DEPLOY_WORKFLOW,
            runId: 300,
            fromAttempt: 1,
            toAttempt: 2,
            fromConclusion: 'failure',
            toConclusion: 'failure',
          },
          {
            workflowId: DEPLOY_WORKFLOW,
            runId: 300,
            fromAttempt: 2,
            toAttempt: 3,
            fromConclusion: 'failure',
            toConclusion: 'failure',
          },
        ],
      },
      {
        workflowId: DEPLOY_WORKFLOW,
        fromConclusion: 'success',
        toConclusion: 'success',
        count: 1,
        witnesses: [
          {
            workflowId: DEPLOY_WORKFLOW,
            runId: 301,
            fromAttempt: 1,
            toAttempt: 2,
            fromConclusion: 'success',
            toConclusion: 'success',
          },
        ],
      },
    ]);
    expect(projection.pendingAdjacencyLosses).toEqual([]);
    expect(projection.missingOrdinalAdjacencyLosses).toEqual([]);
  });

  it('handles sparse high ordinals near MAX_SAFE_INTEGER without bridging gaps or looping', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const projection = projectPipelineRetryConclusionEdges({
      scope: CURRENT_SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord(CURRENT_SCOPE, { runId: 400, attempt: maxSafe - 3, conclusion: 'timed_out' }),
        makeRecord(CURRENT_SCOPE, { runId: 400, attempt: maxSafe - 1, conclusion: 'failure' }),
        makeRecord(CURRENT_SCOPE, { runId: 400, attempt: maxSafe, conclusion: 'success' }),
      ],
    });

    expect(projection.hasAttemptGaps).toBe(true);
    expect(projection.hasMissingOrdinalAdjacencyLoss).toBe(true);
    expect(projection.hasPendingAdjacencyLoss).toBe(false);
    expect(projection.edgeGroups).toEqual([
      {
        workflowId: CI_WORKFLOW,
        fromConclusion: 'failure',
        toConclusion: 'success',
        count: 1,
        witnesses: [
          {
            workflowId: CI_WORKFLOW,
            runId: 400,
            fromAttempt: maxSafe - 1,
            toAttempt: maxSafe,
            fromConclusion: 'failure',
            toConclusion: 'success',
          },
        ],
      },
    ]);
    expect(projection.missingOrdinalAdjacencyLosses).toEqual([
      {
        kind: 'missing_ordinals',
        gapKind: 'prefix',
        workflowId: CI_WORKFLOW,
        runId: 400,
        missingInterval: { start: 1, end: maxSafe - 4 },
        missingAttemptCount: maxSafe - 4,
        lostAdjacentPairCount: maxSafe - 4,
        precedingAttempt: null,
        precedingStatus: null,
        precedingConclusion: null,
        followingAttempt: maxSafe - 3,
        followingStatus: 'completed',
        followingConclusion: 'timed_out',
      },
      {
        kind: 'missing_ordinals',
        gapKind: 'interior',
        workflowId: CI_WORKFLOW,
        runId: 400,
        missingInterval: { start: maxSafe - 2, end: maxSafe - 2 },
        missingAttemptCount: 1,
        lostAdjacentPairCount: 2,
        precedingAttempt: maxSafe - 3,
        precedingStatus: 'completed',
        precedingConclusion: 'timed_out',
        followingAttempt: maxSafe - 1,
        followingStatus: 'completed',
        followingConclusion: 'failure',
      },
    ]);
    expect(
      Number.isSafeInteger(projection.missingOrdinalAdjacencyLosses[0]!.missingAttemptCount),
    ).toBe(true);
    expect(
      Number.isSafeInteger(projection.missingOrdinalAdjacencyLosses[0]!.lostAdjacentPairCount),
    ).toBe(true);
  });

  it('never bridges interior gaps or combines separate runs within the same workflow', () => {
    const projection = projectPipelineRetryConclusionEdges({
      scope: CURRENT_SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord(CURRENT_SCOPE, { runId: 500, attempt: 1, conclusion: 'failure' }),
        makeRecord(CURRENT_SCOPE, { runId: 500, attempt: 3, conclusion: 'success' }),
        makeRecord(CURRENT_SCOPE, { runId: 501, attempt: 1, conclusion: 'failure' }),
        makeRecord(CURRENT_SCOPE, { runId: 502, attempt: 2, conclusion: 'success' }),
      ],
    });

    expect(projection.edgeGroups).toEqual([]);
    expect(projection.pendingAdjacencyLosses).toEqual([]);
    expect(projection.missingOrdinalAdjacencyLosses).toEqual([
      {
        kind: 'missing_ordinals',
        gapKind: 'interior',
        workflowId: CI_WORKFLOW,
        runId: 500,
        missingInterval: { start: 2, end: 2 },
        missingAttemptCount: 1,
        lostAdjacentPairCount: 2,
        precedingAttempt: 1,
        precedingStatus: 'completed',
        precedingConclusion: 'failure',
        followingAttempt: 3,
        followingStatus: 'completed',
        followingConclusion: 'success',
      },
      {
        kind: 'missing_ordinals',
        gapKind: 'prefix',
        workflowId: CI_WORKFLOW,
        runId: 502,
        missingInterval: { start: 1, end: 1 },
        missingAttemptCount: 1,
        lostAdjacentPairCount: 1,
        precedingAttempt: null,
        precedingStatus: null,
        precedingConclusion: null,
        followingAttempt: 2,
        followingStatus: 'completed',
        followingConclusion: 'success',
      },
    ]);
  });

  it('reports pending latest attempt and pending adjacency losses separately from missing ordinals', () => {
    const projection = projectPipelineRetryConclusionEdges({
      scope: CURRENT_SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord(CURRENT_SCOPE, { runId: 600, attempt: 1, conclusion: 'failure' }),
        makeRecord(CURRENT_SCOPE, { runId: 600, attempt: 2, conclusion: 'success' }),
        makeRecord(CURRENT_SCOPE, {
          runId: 600,
          attempt: 3,
          status: 'in_progress',
          conclusion: null,
        }),
        makeRecord(CURRENT_SCOPE, { runId: 601, attempt: 1, conclusion: 'cancelled' }),
        makeRecord(CURRENT_SCOPE, {
          runId: 601,
          attempt: 3,
          status: 'queued',
          conclusion: null,
        }),
        makeRecord(CURRENT_SCOPE, {
          runId: 601,
          attempt: 4,
          status: 'waiting',
          conclusion: null,
        }),
      ],
    });

    expect(projection.status).toBe('pending');
    expect(projection.hasPendingLatestAttempt).toBe(true);
    expect(projection.hasPendingAdjacencyLoss).toBe(true);
    expect(projection.hasMissingOrdinalAdjacencyLoss).toBe(true);

    expect(projection.edgeGroups).toEqual([
      {
        workflowId: CI_WORKFLOW,
        fromConclusion: 'failure',
        toConclusion: 'success',
        count: 1,
        witnesses: [
          {
            workflowId: CI_WORKFLOW,
            runId: 600,
            fromAttempt: 1,
            toAttempt: 2,
            fromConclusion: 'failure',
            toConclusion: 'success',
          },
        ],
      },
    ]);
    expect(projection.pendingAdjacencyLosses).toEqual([
      {
        kind: 'pending_attempt',
        workflowId: CI_WORKFLOW,
        runId: 600,
        fromAttempt: 2,
        toAttempt: 3,
        fromStatus: 'completed',
        fromConclusion: 'success',
        toStatus: 'in_progress',
        toConclusion: null,
      },
      {
        kind: 'pending_attempt',
        workflowId: CI_WORKFLOW,
        runId: 601,
        fromAttempt: 3,
        toAttempt: 4,
        fromStatus: 'queued',
        fromConclusion: null,
        toStatus: 'waiting',
        toConclusion: null,
      },
    ]);
    expect(projection.missingOrdinalAdjacencyLosses).toEqual([
      {
        kind: 'missing_ordinals',
        gapKind: 'interior',
        workflowId: CI_WORKFLOW,
        runId: 601,
        missingInterval: { start: 2, end: 2 },
        missingAttemptCount: 1,
        lostAdjacentPairCount: 2,
        precedingAttempt: 1,
        precedingStatus: 'completed',
        precedingConclusion: 'cancelled',
        followingAttempt: 3,
        followingStatus: 'queued',
        followingConclusion: null,
      },
    ]);
  });

  it('preserves unrelated head filtering, unrelated workflow filtering, exact deduplication, and truncated status', () => {
    const duplicate = makeRecord(CURRENT_SCOPE, { runId: 700, attempt: 2, conclusion: 'success' });
    const projection = projectPipelineRetryConclusionEdges({
      scope: CURRENT_SCOPE,
      workflowIds: [CI_WORKFLOW],
      truncated: true,
      records: [
        makeRecord(CURRENT_SCOPE, { runId: 700, attempt: 1, conclusion: 'failure' }),
        duplicate,
        { ...duplicate },
        makeRecord(CURRENT_SCOPE, {
          headSha: OTHER_HEAD,
          runId: 701,
          attempt: 1,
          conclusion: 'timed_out',
        }),
        makeRecord(CURRENT_SCOPE, {
          headSha: OTHER_HEAD,
          runId: 701,
          attempt: 2,
          conclusion: 'failure',
        }),
        makeRecord(CURRENT_SCOPE, {
          workflowId: RELEASE_WORKFLOW,
          runId: 702,
          attempt: 1,
          conclusion: 'failure',
        }),
        makeRecord(CURRENT_SCOPE, {
          workflowId: RELEASE_WORKFLOW,
          runId: 702,
          attempt: 2,
          conclusion: 'success',
        }),
      ],
    });

    expect(projection.status).toBe('incomplete');
    expect(projection.truncated).toBe(true);
    expect(projection.deduplicatedCount).toBe(1);
    expect(projection.ignoredOtherHeadCount).toBe(2);
    expect(projection.ignoredUnrelatedWorkflowCount).toBe(2);
    expect(projection.edgeGroups).toHaveLength(1);
    expect(projection.edgeGroups[0]!.count).toBe(1);
  });

  it('rejects conflicting rows, cross-repository records, mismatched scopes, and out-of-bounds inputs without side effects', () => {
    const conflictingRecords = [
      makeRecord(CURRENT_SCOPE, { runId: 800, attempt: 1, conclusion: 'failure' }),
      makeRecord(CURRENT_SCOPE, { runId: 800, attempt: 1, conclusion: 'success' }),
    ];
    const snapshot = structuredClone(conflictingRecords);
    expect(() =>
      projectPipelineRetryConclusionEdges({
        scope: CURRENT_SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: conflictingRecords,
      }),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));
    expect(conflictingRecords).toEqual(snapshot);

    expect(() =>
      projectPipelineRetryConclusionEdges({
        scope: CURRENT_SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: [
          makeRecord(CURRENT_SCOPE, {
            runId: 800,
            attempt: 1,
            status: 'completed',
            conclusion: 'failure',
          }),
          makeRecord(CURRENT_SCOPE, {
            runId: 800,
            attempt: 1,
            status: 'in_progress',
            conclusion: null,
          }),
        ],
      }),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));

    expect(() =>
      projectPipelineRetryConclusionEdges({
        scope: CURRENT_SCOPE,
        workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
        records: [
          makeRecord(CURRENT_SCOPE, { workflowId: CI_WORKFLOW, runId: 801, attempt: 1 }),
          makeRecord(CURRENT_SCOPE, { workflowId: DEPLOY_WORKFLOW, runId: 801, attempt: 2 }),
        ],
      }),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));

    expect(() =>
      comparePipelineRetryConclusionEdges({
        workflowIds: [CI_WORKFLOW],
        baseline: {
          scope: BASELINE_SCOPE,
          records: [makeRecord(BASELINE_SCOPE)],
        },
        current: {
          scope: { repositoryId: REPOSITORY_ID + 1, headSha: CURRENT_HEAD },
          records: [makeRecord({ repositoryId: REPOSITORY_ID + 1, headSha: CURRENT_HEAD })],
        },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));

    expect(() =>
      projectPipelineRetryConclusionEdges({
        scope: CURRENT_SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: [makeRecord(CURRENT_SCOPE, { repositoryId: REPOSITORY_ID + 1 })],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));

    const oversized = Array.from(
      { length: PIPELINE_RETRY_CONCLUSION_EDGES_MAX_RECORDS_PER_SIDE + 1 },
      (_, index) => makeRecord(CURRENT_SCOPE, { runId: index + 1 }),
    );
    expect(() =>
      comparePipelineRetryConclusionEdges({
        workflowIds: [CI_WORKFLOW],
        baseline: { scope: BASELINE_SCOPE, records: [] },
        current: { scope: CURRENT_SCOPE, records: oversized },
      }),
    ).toThrowError(new PipelineRunHistoryError('size_limit'));

    const tooManyWorkflows = Array.from(
      { length: PIPELINE_RETRY_CONCLUSION_EDGES_MAX_WORKFLOWS + 1 },
      (_, index) => `.github/workflows/wf-${index}.yml`,
    );
    expect(() =>
      comparePipelineRetryConclusionEdges({
        workflowIds: tooManyWorkflows,
        baseline: { scope: BASELINE_SCOPE, records: [] },
        current: { scope: CURRENT_SCOPE, records: [] },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));

    expect(() =>
      comparePipelineRetryConclusionEdges({
        workflowIds: [CI_WORKFLOW],
        baseline: null as unknown as PipelineRetryConclusionEdgeSideInput,
        current: { scope: CURRENT_SCOPE, records: [] },
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));
  });
});

describe('pipeline-retry-conclusion-edges-v1 offline corpus replay', () => {
  it('replays independent clean and defect labels, scores exact witnesses, and keeps unknowns separate', () => {
    const corpus = loadCorpus();
    const expectedDeterminate: ScopedWitness[] = [];
    const actualDeterminate: ScopedWitness[] = [];
    let determinateCaseCount = 0;
    let defectCaseCount = 0;
    let cleanCaseCount = 0;
    let unknownCaseCount = 0;
    let unknownWorkflowCount = 0;

    for (const entry of corpus.cases) {
      const comparison = comparePipelineRetryConclusionEdges({
        workflowIds: entry.workflowIds,
        baseline: hydrateSide(corpus.repositoryId, corpus.baselineHeadSha, entry.baseline),
        current: hydrateSide(corpus.repositoryId, corpus.currentHeadSha, entry.current),
      });

      expect(comparison.provenance.evidenceLevel, entry.id).toBe('static_tool');
      expect(comparison.provenance.evidenceCeiling, entry.id).toBe('static_tool');
      expect(comparison.provenance.executesActions, entry.id).toBe(false);
      expect(comparison.provenance.infersCauses, entry.id).toBe(false);

      if (entry.expectedCounts) {
        if (entry.expectedCounts.currentDeduplicated !== undefined) {
          expect(comparison.currentDeduplicatedCount, entry.id).toBe(
            entry.expectedCounts.currentDeduplicated,
          );
        }
        if (entry.expectedCounts.currentIgnoredOtherHead !== undefined) {
          expect(comparison.currentIgnoredOtherHeadCount, entry.id).toBe(
            entry.expectedCounts.currentIgnoredOtherHead,
          );
        }
        if (entry.expectedCounts.currentIgnoredUnrelatedWorkflow !== undefined) {
          expect(comparison.currentIgnoredUnrelatedWorkflowCount, entry.id).toBe(
            entry.expectedCounts.currentIgnoredUnrelatedWorkflow,
          );
        }
      }

      if (entry.expectedFinalTotalsEqualByWorkflow) {
        for (const [workflowId, expectedEqual] of Object.entries(
          entry.expectedFinalTotalsEqualByWorkflow,
        )) {
          const workflow = comparison.workflows.find((item) => item.workflowId === workflowId)!;
          expect(workflow.finalConclusionTotalsEqual, `${entry.id}:${workflowId}`).toBe(
            expectedEqual,
          );
        }
      }

      const caseActualWitnesses: ScopedWitness[] = extractDeterminateChangedRetryEdgeWitnesses(
        comparison,
      ).map((witness) => ({ caseId: entry.id, ...witness }));
      const caseExpectedWitnesses: ScopedWitness[] = entry.expectedChangedWitnesses.map(
        (witness) => ({ caseId: entry.id, ...witness }),
      );

      if (entry.labelKind === 'unknown') {
        unknownCaseCount += 1;
        expect(
          caseActualWitnesses,
          `${entry.id}: unknown excluded from determinate witnesses`,
        ).toEqual([]);
        expect(comparison.determinateWorkflowIds, entry.id).toEqual([]);
        expect(comparison.unknownWorkflowIds, entry.id).toEqual(
          entry.expectedUnknownWorkflows.map((item) => item.workflowId),
        );

        for (const expectedUnknown of entry.expectedUnknownWorkflows) {
          unknownWorkflowCount += 1;
          const workflow = comparison.workflows.find(
            (item) => item.workflowId === expectedUnknown.workflowId,
          )!;
          expect(workflow.comparability, `${entry.id}:${expectedUnknown.workflowId}`).toBe(
            'unknown',
          );
          expect(workflow.unknownReasons, `${entry.id}:${expectedUnknown.workflowId}`).toEqual(
            expectedUnknown.reasons,
          );
          expect(
            workflow.current.pendingAdjacencyLosses.length,
            `${entry.id}: pending losses`,
          ).toBe(expectedUnknown.currentPendingLossCount);
          expect(
            workflow.current.missingOrdinalAdjacencyLosses.length,
            `${entry.id}: missing ordinal losses`,
          ).toBe(expectedUnknown.currentMissingOrdinalLossCount);
          const observedWitnesses = workflow.current.edgeGroups.flatMap((group) => group.witnesses);
          expect(observedWitnesses, `${entry.id}: retained observed edges`).toEqual(
            expectedUnknown.currentObservedEdgeWitnesses,
          );
        }
        continue;
      }

      determinateCaseCount += 1;
      if (entry.labelKind === 'defect') {
        defectCaseCount += 1;
      } else {
        cleanCaseCount += 1;
      }

      expect(comparison.unknownWorkflowIds, entry.id).toEqual([]);
      expect(
        scoreOneToOne(caseExpectedWitnesses, caseActualWitnesses),
        `${entry.id}: per-case score`,
      ).toMatchObject({
        truePositives: caseExpectedWitnesses.length,
        falsePositives: 0,
        falseNegatives: 0,
      });

      expectedDeterminate.push(...caseExpectedWitnesses);
      actualDeterminate.push(...caseActualWitnesses);
    }

    const totalScore = scoreOneToOne(expectedDeterminate, actualDeterminate);
    expect(determinateCaseCount).toBe(5);
    expect(defectCaseCount).toBe(3);
    expect(cleanCaseCount).toBe(2);
    expect(unknownCaseCount).toBe(3);
    expect(unknownWorkflowCount).toBe(3);
    expect(totalScore).toEqual({
      truePositives: 9,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 9,
      recallDenominator: 9,
      precision: 1,
      recall: 1,
    });
    console.info('pipeline-retry-conclusion-edges-v1 local replay', {
      ...totalScore,
      unknownCaseCount,
      unknownWorkflowCount,
    });
  });

  it('catches an exact witness perturbation as one false positive and one miss', () => {
    const corpus = loadCorpus();
    const determinateCases = corpus.cases.filter((entry) => entry.labelKind !== 'unknown');

    const actual = determinateCases.flatMap((entry) => {
      const comparison = comparePipelineRetryConclusionEdges({
        workflowIds: entry.workflowIds,
        baseline: hydrateSide(corpus.repositoryId, corpus.baselineHeadSha, entry.baseline),
        current: hydrateSide(corpus.repositoryId, corpus.currentHeadSha, entry.current),
      });
      return extractDeterminateChangedRetryEdgeWitnesses(comparison).map((witness) => ({
        caseId: entry.id,
        ...witness,
      }));
    });

    const expected = determinateCases.flatMap((entry) =>
      entry.expectedChangedWitnesses.map((witness) => ({ caseId: entry.id, ...witness })),
    );
    const perturbed: ScopedWitness[] = expected.map((witness, index) =>
      index === 0 ? { ...witness, toAttempt: witness.toAttempt + 1 } : witness,
    );

    const score = scoreOneToOne(perturbed, actual);
    expect(score).toEqual({
      truePositives: 8,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 9,
      recallDenominator: 9,
      precision: 8 / 9,
      recall: 8 / 9,
    });
  });

  it('is order independent across reversed workflows and records on every corpus case', () => {
    const corpus = loadCorpus();
    for (const entry of corpus.cases) {
      const forward = comparePipelineRetryConclusionEdges({
        workflowIds: entry.workflowIds,
        baseline: hydrateSide(corpus.repositoryId, corpus.baselineHeadSha, entry.baseline),
        current: hydrateSide(corpus.repositoryId, corpus.currentHeadSha, entry.current),
      });

      const baselineSide = hydrateSide(corpus.repositoryId, corpus.baselineHeadSha, entry.baseline);
      const currentSide = hydrateSide(corpus.repositoryId, corpus.currentHeadSha, entry.current);
      const reversed = comparePipelineRetryConclusionEdges({
        workflowIds: [...entry.workflowIds].reverse(),
        baseline: {
          ...baselineSide,
          records: [...baselineSide.records].reverse(),
        },
        current: {
          ...currentSide,
          records: [...currentSide.records].reverse(),
        },
      });

      expect(reversed, entry.id).toEqual(forward);
    }
  });
});

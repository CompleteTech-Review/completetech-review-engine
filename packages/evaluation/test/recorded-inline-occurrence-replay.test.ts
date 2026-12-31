import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computeAgentDecision, deriveWorkflowState } from '@ctr/core';
import type * as DB from '@ctr/db';
import {
  evaluationDocumentDigest,
  type EvaluationBeginRequest,
  type EvaluationFinishRequest,
  type EvaluationReceipt,
  type EvaluationRuntimeProvenance,
  type TenantDatabase,
} from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import type { DiffPositionContext, MockReviewResult } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';
import type { RecordedEvaluationOutput } from '../src/recorded-replay.js';

type RecordedEvaluationConfiguration = Extract<
  DB.EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

interface PendingClaim {
  readonly begin: EvaluationBeginRequest;
  readonly epoch: string;
}

const storeState = vi.hoisted(() => {
  const pending = new Map<string, PendingClaim>();
  const committed = new Map<string, EvaluationReceipt>();
  const capturedFinishes: EvaluationFinishRequest[] = [];
  let nextEpoch = 1;

  const key = (tenantId: string, runId: string) => `${tenantId}:${runId}`;
  const sortCaseResults = <T extends { caseId: string }>(results: readonly T[]): T[] =>
    [...results].sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));

  const begin = vi.fn(async (request: EvaluationBeginRequest) => {
    const id = key(request.tenantId, request.runId);
    const existing = committed.get(id);
    if (existing) {
      return { kind: 'replayed' as const, receipt: { ...existing, replayed: true } };
    }
    if (pending.has(id)) {
      return { kind: 'busy' as const };
    }
    const epoch = String(nextEpoch++);
    pending.set(id, { begin: structuredClone(request), epoch });
    return { kind: 'claimed' as const, epoch };
  });

  const finish = vi.fn(async (request: EvaluationFinishRequest): Promise<EvaluationReceipt> => {
    const id = key(request.tenantId, request.runId);
    const claim = pending.get(id);
    if (!claim || claim.epoch !== request.epoch) {
      throw new Error('Stale or missing in-memory claim');
    }
    capturedFinishes.push(structuredClone(request));
    const orderedResults = sortCaseResults(structuredClone(request.results));
    const outcome = structuredClone(request.outcome);
    const receipt: EvaluationReceipt = {
      runId: request.runId,
      corpusDigest: claim.begin.corpusDigest,
      configurationDigest: claim.begin.configurationDigest,
      configuration: structuredClone(claim.begin.configuration),
      runtimeProvenance: structuredClone(claim.begin.runtimeProvenance),
      baselineRunId: claim.begin.baselineRunId ?? null,
      epoch: request.epoch,
      outcome,
      results: orderedResults,
      evidenceDigest: evaluationDocumentDigest({ outcome, results: orderedResults }),
      replayed: false,
    };
    pending.delete(id);
    committed.set(id, receipt);
    return structuredClone(receipt);
  });

  const reset = () => {
    pending.clear();
    committed.clear();
    capturedFinishes.length = 0;
    nextEpoch = 1;
    begin.mockClear();
    finish.mockClear();
  };

  return { begin, finish, pending, committed, capturedFinishes, reset };
});

vi.mock('@ctr/db', async (original) => ({
  ...(await original<typeof DB>()),
  openEvaluationStore: () => ({ begin: storeState.begin, finish: storeState.finish }),
}));

// Keep the real dry-run composer, replay validation, scoring and report aggregation;
// only the evaluation store boundary is replaced with a counting in-memory store.
import { runRecordedEvaluation } from '../src/recorded-run.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

const tenantId = '20000000-0000-4000-8000-000000000001';
const runIds = {
  cappedThree: '20000000-0000-4000-8000-000000000101',
  cappedOne: '20000000-0000-4000-8000-000000000102',
  rejected: '20000000-0000-4000-8000-000000000901',
} as const;

const runtimeProvenance: EvaluationRuntimeProvenance = {
  runnerVersion: 'ctr-eval/recorded-reference-v1',
  nodeVersion: process.version,
  executableDigest: hash('synthetic-inline-occurrence-runner'),
};

const sharedFileContent = [
  'eval(input);',
  'export const secondLine = 2;',
  'export const thirdLine = 3;',
  'export const fourthLine = 4;',
  'export const fifthLine = 5;',
].join('\n');

const cases: LoadedEvaluationCase[] = [
  {
    id: 'clean-case',
    caseDigest: hash('case:clean-case'),
    baseDigest: hash('base:clean-case'),
    headDigest: hash('head:clean-case'),
    diffDigest: hash('diff:clean-case'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/clean.tsx',
    headContent: 'export const ok = 1;',
    expected: [],
  },
  {
    id: 'shared-id-case',
    caseDigest: hash('case:shared-id-case'),
    baseDigest: hash('base:shared-id-case'),
    headDigest: hash('head:shared-id-case'),
    diffDigest: hash('diff:shared-id-case'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/shared.tsx',
    headContent: sharedFileContent,
    expected: [
      {
        file: 'src/shared.tsx',
        severity: 'blocker',
        title: 'Avoid eval() on untrusted input',
        line: 1,
      },
    ],
  },
];

const corpus: LoadedEvaluationCorpus = {
  id: 'synthetic-inline-occurrence-corpus',
  revision: 'v1',
  cases,
  provenance: {
    id: 'synthetic-inline-occurrence-corpus',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: hash('manifest:synthetic-inline-occurrence-corpus:v1'),
    cases: cases.map(({ id, caseDigest, baseDigest, headDigest, diffDigest, expected }) => ({
      id,
      caseDigest,
      baseDigest,
      headDigest,
      diffDigest,
      expectedFindings: expected.length,
    })),
  },
};

const corpusDigest = evaluationDocumentDigest(corpus.provenance);
const db = {} as TenantDatabase;

const configCapThree: RecordedEvaluationConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer-inline',
  agentVersion: '1',
  preset: 'cap-3',
  presetVersion: '1',
  model: 'synth-model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
};

const configCapOne: RecordedEvaluationConfiguration = {
  ...configCapThree,
  preset: 'cap-1',
};

function makeDiffContext(
  item: LoadedEvaluationCase,
  headSha: string,
  content: string,
  findingCount: number,
): DiffPositionContext {
  const lines = content.split('\n');
  return {
    snapshot: {
      owner: item.repository.split('/')[0]!,
      repo: item.repository.split('/')[1]!,
      pullNumber: 1,
      headSha,
      files: [
        {
          filename: item.path,
          status: 'added',
          sha: createHash('sha1')
            .update(`blob ${Buffer.byteLength(content)}\0`)
            .update(content)
            .digest('hex'),
          additions: lines.length,
          deletions: 0,
          changes: lines.length,
          content,
        },
      ],
      diff: `diff --git a/${item.path} b/${item.path}\n--- /dev/null\n+++ b/${item.path}\n@@ -0,0 +1,${lines.length} @@\n+${content.replaceAll('\n', '\n+')}${content.endsWith('\n') ? '' : '\n\\ No newline at end of file'}\n`,
    },
    ranges: Array.from({ length: findingCount }, (_, findingIndex) => ({
      findingIndex,
      side: 'RIGHT' as const,
    })),
  };
}

async function buildCleanRecord(
  configuration: RecordedEvaluationConfiguration,
): Promise<RecordedEvaluationOutput> {
  const item = cases[0]!;
  const result = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content: item.headContent }],
    reviewEventPolicy: 'state_driven',
  });
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    corpusDigest,
    configurationDigest: evaluationDocumentDigest(configuration),
    result,
    publication: composeConsolidatedReview(result),
    elapsedMs: 5,
  };
}

async function buildSharedIdRecord(
  configuration: RecordedEvaluationConfiguration,
  maxInlineComments: number,
): Promise<{ record: RecordedEvaluationOutput; sharedId: string }> {
  const item = cases[1]!;
  const base = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content: item.headContent }],
    reviewEventPolicy: 'state_driven',
  });
  const first = base.findings[0]!;
  expect(first).toBeDefined();
  const sharedId = first.id;

  // Five occurrences share one finding ID:
  // - line 1 (eligible, 1 occurrence, confidence 0.95) -> inline
  // - line 2 (eligible, 2 occurrences, confidence 0.90 and 0.85) -> inline (repeated location)
  // - line 3 (eligible, 1 occurrence, confidence 0.80) -> summary-only due to binding inline cap
  // - line 4 (ineligible, below minimumConfidence) -> summary-only
  const policyValues = {
    ...base.policy.values,
    maxInlineComments,
    minimumConfidence: 0.7,
  };
  const findings: MockReviewResult['findings'] = [
    { ...first, line: 1, confidence: 0.95 },
    { ...first, line: 2, confidence: 0.9 },
    { ...first, line: 2, confidence: 0.85 },
    { ...first, line: 3, confidence: 0.8 },
    { ...first, line: 4, confidence: 0.1 },
  ];

  const computedDecision = computeAgentDecision({
    findings,
    policy: policyValues,
    mandatoryTools: base.decision.mandatoryTools,
  });
  const decision: MockReviewResult['decision'] = {
    ...computedDecision,
    evaluations: computedDecision.findingEvaluations,
  };
  const workflowState = deriveWorkflowState({
    decision,
    specialists: base.workflowState.specialistResults,
    requiredSpecialists: policyValues.mandatoryAgents,
  });
  const result: MockReviewResult = {
    ...base,
    findings,
    policy: { ...base.policy, values: policyValues },
    decision,
    workflowState,
  };
  const context = makeDiffContext(item, result.headSha, item.headContent, findings.length);
  const publication = composeConsolidatedReview(result, context);

  return {
    sharedId,
    record: {
      caseId: item.id,
      caseDigest: item.caseDigest,
      headDigest: item.headDigest,
      corpusDigest,
      configurationDigest: evaluationDocumentDigest(configuration),
      result,
      publication,
      elapsedMs: 12,
    },
  };
}

describe('recorded inline occurrence replay', () => {
  beforeEach(() => {
    storeState.reset();
  });

  it('counts only qualifying occurrences under a binding cap and preserves grouped rates on replay', async () => {
    const clean = await buildCleanRecord(configCapThree);
    const { record: shared, sharedId } = await buildSharedIdRecord(configCapThree, 3);

    // Check composer partitioning before persistence: lines 1, 2, 2 are inline; lines 3 and 4 stay summary-only.
    expect(shared.publication.summary.findings).toEqual({
      total: 5,
      inline: 3,
      summaryOnly: 2,
    });
    expect(shared.publication.noiseBudget).toEqual({
      maxInlineComments: 3,
      evaluated: 5,
      inlineFindingIds: [sharedId, sharedId, sharedId],
      summaryFindingIds: [sharedId, sharedId],
    });
    expect(shared.publication.review.comments.map(({ path, line }) => [path, line])).toEqual([
      ['src/shared.tsx', 1],
      ['src/shared.tsx', 2],
      ['src/shared.tsx', 2],
    ]);
    expect(shared.publication.review.body).toContain('src/shared.tsx:3');
    expect(shared.publication.review.body).toContain('src/shared.tsx:4');

    const request = {
      tenantId,
      runId: runIds.cappedThree,
      corpus,
      configuration: configCapThree,
      runtimeProvenance,
      records: [clean, shared],
    };

    const receipt = await runRecordedEvaluation(request, db);
    expect(storeState.begin).toHaveBeenCalledTimes(1);
    expect(storeState.finish).toHaveBeenCalledTimes(1);

    const captured = storeState.capturedFinishes[0]!;
    expect(
      captured.results.map(({ caseId, actualFindings, inlineComments }) => [
        caseId,
        actualFindings,
        inlineComments,
      ]),
    ).toEqual([
      ['clean-case', 0, 0],
      ['shared-id-case', 5, 3],
    ]);

    const initialReport = groupedReceiptReport([{ receipt, configuration: configCapThree }]);
    expect(initialReport.groups).toHaveLength(1);
    expect(initialReport.groups[0]).toMatchObject({
      corpusDigest,
      completedRuns: 1,
      completedCases: 2,
      incompleteRuns: [],
      metrics: {
        truePositives: 1,
        falsePositives: 4,
        falseNegatives: 0,
        cleanCases: 1,
        falseBlocks: 0,
        falseBlockRate: 0,
        inlineCommentsPerPr: 1.5,
      },
      timeToFirstReview: null,
      timeToFirstReviewStatus: 'not_measured',
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });

    // Replay the committed run: finish must not run again and grouped totals stay identical.
    const replayed = await runRecordedEvaluation(request, db);
    expect(replayed.replayed).toBe(true);
    expect(replayed.evidenceDigest).toBe(receipt.evidenceDigest);
    expect(storeState.begin).toHaveBeenCalledTimes(2);
    expect(storeState.finish).toHaveBeenCalledTimes(1);

    const replayedReport = groupedReceiptReport([
      { receipt, configuration: configCapThree },
      { receipt: replayed, configuration: configCapThree },
    ]);
    expect(replayedReport).toEqual(initialReport);
  });

  it('reduces stored inline counts when a tighter cap binds the same shared-ID occurrences', async () => {
    const clean = await buildCleanRecord(configCapOne);
    const { record: shared, sharedId } = await buildSharedIdRecord(configCapOne, 1);

    expect(shared.publication.summary.findings).toEqual({
      total: 5,
      inline: 1,
      summaryOnly: 4,
    });
    expect(shared.publication.noiseBudget).toEqual({
      maxInlineComments: 1,
      evaluated: 5,
      inlineFindingIds: [sharedId],
      summaryFindingIds: [sharedId, sharedId, sharedId, sharedId],
    });
    expect(shared.publication.review.comments.map(({ path, line }) => [path, line])).toEqual([
      ['src/shared.tsx', 1],
    ]);

    const receipt = await runRecordedEvaluation(
      {
        tenantId,
        runId: runIds.cappedOne,
        corpus,
        configuration: configCapOne,
        runtimeProvenance,
        records: [clean, shared],
      },
      db,
    );
    expect(storeState.begin).toHaveBeenCalledTimes(1);
    expect(storeState.finish).toHaveBeenCalledTimes(1);
    expect(
      receipt.results.map(({ caseId, actualFindings, inlineComments }) => [
        caseId,
        actualFindings,
        inlineComments,
      ]),
    ).toEqual([
      ['clean-case', 0, 0],
      ['shared-id-case', 5, 1],
    ]);

    const report = groupedReceiptReport([{ receipt, configuration: configCapOne }]);
    expect(report.groups[0]?.metrics?.inlineCommentsPerPr).toBe(0.5);
  });

  it.each([
    {
      name: 'moves one comment to the ineligible summary-only line',
      targetLine: 4,
    },
    {
      name: 'spends a single-occurrence eligible location twice',
      targetLine: 1,
    },
  ] as const)(
    'rejects before claim when a mutation preserves total counts and $name',
    async ({ targetLine }) => {
      const clean = await buildCleanRecord(configCapThree);
      const { record: shared, sharedId } = await buildSharedIdRecord(configCapThree, 3);
      const comments = shared.publication.review.comments.map((comment, index) =>
        index === 1 ? { ...comment, line: targetLine } : comment,
      );
      const mutatedPublication = {
        ...shared.publication,
        review: {
          ...shared.publication.review,
          comments,
        },
      };

      // Total counts and ID multisets remain unchanged.
      expect(mutatedPublication.summary.findings).toEqual({
        total: 5,
        inline: 3,
        summaryOnly: 2,
      });
      expect(mutatedPublication.noiseBudget.inlineFindingIds).toEqual([
        sharedId,
        sharedId,
        sharedId,
      ]);
      expect(mutatedPublication.noiseBudget.summaryFindingIds).toEqual([sharedId, sharedId]);

      await expect(
        runRecordedEvaluation(
          {
            tenantId,
            runId: runIds.rejected,
            corpus,
            configuration: configCapThree,
            runtimeProvenance,
            records: [clean, { ...shared, publication: mutatedPublication }],
          },
          db,
        ),
      ).rejects.toMatchObject({ reason: 'invalid_input' });

      expect(storeState.begin).not.toHaveBeenCalled();
      expect(storeState.finish).not.toHaveBeenCalled();
      expect(storeState.pending.size).toBe(0);
      expect(storeState.committed.size).toBe(0);
    },
  );
});

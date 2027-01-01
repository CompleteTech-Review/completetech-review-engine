import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import { composeConsolidatedReview, runMockReview, type MockReviewResult } from '@ctr/review';
import type { DiffPositionContext } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { auditRecordedInlineNoiseBudget } from '../src/recorded-noise-budget-audit.js';
import { replayRecordedEvaluation, type RecordedEvaluationOutput } from '../src/recorded-replay.js';

type Configuration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const tenantId = '10000000-0000-4000-8000-000000000001';
const configuration: Configuration = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'synthetic',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
};
const item: LoadedEvaluationCase = {
  id: 'multi-finding',
  caseDigest: digest('case'),
  baseDigest: digest('base'),
  headDigest: digest('head'),
  diffDigest: digest('diff'),
  repository: 'synthetic/synthetic-review-example',
  path: 'src/review.ts',
  headContent: 'eval(input);',
  expected: [],
};
const corpus: LoadedEvaluationCorpus = {
  id: 'inline-cap-sweep',
  revision: 'v1',
  cases: [item],
  provenance: {
    id: 'inline-cap-sweep',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: digest('manifest'),
    cases: [
      {
        id: item.id,
        caseDigest: item.caseDigest,
        baseDigest: item.baseDigest,
        headDigest: item.headDigest,
        diffDigest: item.diffDigest,
        expectedFindings: 0,
      },
    ],
  },
};
const corpusDigest = evaluationDocumentDigest(corpus.provenance);
const configurationDigest = evaluationDocumentDigest(configuration);
const content = 'eval(input);';

async function publicationAt(cap: number): Promise<RecordedEvaluationOutput> {
  const base = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content }],
    reviewEventPolicy: 'state_driven',
    policyLayers: [{ scope: 'request', version: `cap-${cap}`, values: { maxInlineComments: cap } }],
  });
  const finding = base.findings[0];
  if (!finding) throw new Error('Synthetic blocker finding missing');
  const findings = [
    { ...finding, title: `${finding.title} (occurrence one)`, line: 1 },
    { ...finding, title: `${finding.title} (occurrence two)`, line: 1 },
    { ...finding, title: `${finding.title} (occurrence three)`, line: 1 },
    { ...finding, title: `${finding.title} (off diff)`, file: 'src/not-in-diff.ts', line: 1 },
  ];
  const result: MockReviewResult = {
    ...base,
    findings,
    lifecycles: base.lifecycles.filter(({ findingId }) => findingId === finding.id),
    decision: {
      ...base.decision,
      evaluations: [base.decision.evaluations.find(({ findingId }) => findingId === finding.id)!],
    },
  };
  const blobSha = createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex');
  const context: DiffPositionContext = {
    snapshot: {
      owner: 'synthetic',
      repo: 'synthetic-review-example',
      pullNumber: 1,
      headSha: result.headSha,
      files: [
        {
          filename: item.path,
          status: 'added',
          sha: blobSha,
          additions: 1,
          deletions: 0,
          changes: 1,
          content,
        },
      ],
      diff: `diff --git a/${item.path} b/${item.path}\n--- /dev/null\n+++ b/${item.path}\n@@ -0,0 +1 @@\n+${content}\n\\ No newline at end of file\n`,
    },
    ranges: findings.map((_, findingIndex) => ({ findingIndex, side: 'RIGHT' as const })),
  };
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    corpusDigest,
    configurationDigest,
    result,
    publication: composeConsolidatedReview(result, context),
    elapsedMs: 1,
  };
}

describe('recorded inline cap sweep', () => {
  it('changes placement across caps while preserving evaluation findings and decisions', async () => {
    const scenarios = await Promise.all(
      [0, 1, 3, 5].map(async (cap) => ({
        cap,
        record: await publicationAt(cap),
      })),
    );
    const replays = scenarios.map(({ record }) =>
      replayRecordedEvaluation(corpus, configuration, [record]),
    );
    const audits = scenarios.map(({ record }) =>
      auditRecordedInlineNoiseBudget(corpus, configuration, [record]),
    );

    expect(scenarios.map(({ cap }) => cap)).toEqual([0, 1, 3, 5]);
    expect(
      audits.map(({ cases: [entry] }) => [entry?.inlineComments, entry?.summaryOnlyOccurrences]),
    ).toEqual([
      [0, 4],
      [1, 3],
      [3, 1],
      [3, 1],
    ]);
    expect(audits.map(({ totals }) => totals.evaluatedOccurrences)).toEqual([4, 4, 4, 4]);
    expect(
      audits.map(({ totals }) => totals.inlineComments + totals.summaryOnlyOccurrences),
    ).toEqual([4, 4, 4, 4]);
    expect(replays.map(({ results: [result] }) => result?.actualFindings)).toEqual([4, 4, 4, 4]);
    expect(
      replays.map(({ results: [result] }) => [
        result?.truePositives,
        result?.falsePositives,
        result?.falseNegatives,
        result?.blockingFalsePositives,
      ]),
    ).toEqual([
      [0, 4, 0, 4],
      [0, 4, 0, 4],
      [0, 4, 0, 4],
      [0, 4, 0, 4],
    ]);
    expect(replays.map(({ outcome }) => outcome.status)).toEqual([
      'completed',
      'completed',
      'completed',
      'completed',
    ]);
    expect(replays.map(({ outcome }) => outcome.metrics?.falseBlocks)).toEqual([1, 1, 1, 1]);
    expect(scenarios.map(({ record }) => record.result.decision.outcome)).toEqual([
      'blocking',
      'blocking',
      'blocking',
      'blocking',
    ]);
    expect(scenarios.map(({ record }) => record.result.workflowState.blocking)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(
      scenarios.every(({ record }) => record.publication.noiseBudget.summaryFindingIds.length >= 1),
    ).toBe(true);
  });

  it('rejects a corrupted inline and summary partition', async () => {
    const record = await publicationAt(1);
    const corrupted: RecordedEvaluationOutput = {
      ...record,
      publication: {
        ...record.publication,
        noiseBudget: { ...record.publication.noiseBudget, summaryFindingIds: [] },
      },
    };
    expect(() => replayRecordedEvaluation(corpus, configuration, [corrupted])).toThrow();
    expect(() => auditRecordedInlineNoiseBudget(corpus, configuration, [corrupted])).toThrow();
  });
});

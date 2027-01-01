import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import type { DiffPositionContext } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { matrixInlineBudgetEvidence } from '../src/matrix-inline-budget-evidence.js';
import type { RecordedRunRequest } from '../src/recorded-run.js';

type Configuration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const tenantId = '30000000-0000-4000-8000-000000000001';
const runIds = [
  '30000000-0000-4000-8000-000000000101',
  '30000000-0000-4000-8000-000000000102',
  '30000000-0000-4000-8000-000000000103',
];
const config = (preset: string): Configuration => ({
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset,
  presetVersion: '1',
  model: 'synthetic',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
});
const cases: LoadedEvaluationCase[] = ['a', 'b'].map((id) => ({
  id,
  caseDigest: hash(`case:${id}`),
  baseDigest: hash(`base:${id}`),
  headDigest: hash(`head:${id}`),
  diffDigest: hash(`diff:${id}`),
  repository: 'synthetic/synthetic-review-example',
  path: `docs/${id}.md`,
  headContent: 'export const value = 1;',
  expected: [],
}));
const corpus: LoadedEvaluationCorpus = {
  id: 'matrix-budget',
  revision: 'v1',
  cases,
  provenance: {
    id: 'matrix-budget',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: hash('manifest'),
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

async function recording(
  item: LoadedEvaluationCase,
  configuration: Configuration,
  cap: number,
  content: string,
) {
  const base = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content }],
    reviewEventPolicy: 'state_driven',
  });
  const result = {
    ...base,
    policy: { ...base.policy, values: { ...base.policy.values, maxInlineComments: cap } },
    findings: base.findings.map((finding) => ({ ...finding, line: 1 })),
  };
  const lines = content.split('\n');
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
      diff: `diff --git a/${item.path} b/${item.path}\n--- /dev/null\n+++ b/${item.path}\n@@ -0,0 +1,${lines.length} @@\n+${content}\n`,
    },
    ranges: result.findings.map((_, findingIndex) => ({ findingIndex, side: 'RIGHT' as const })),
  };
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    corpusDigest: evaluationDocumentDigest(corpus.provenance),
    configurationDigest: evaluationDocumentDigest(configuration),
    result,
    publication: composeConsolidatedReview(result, context),
    elapsedMs: 1,
  };
}

async function request(
  runId: string,
  configuration: Configuration,
  caps: number[],
): Promise<RecordedRunRequest> {
  const records = await Promise.all(
    cases.map((item, index) => recording(item, configuration, caps[index]!, item.headContent)),
  );
  return {
    tenantId,
    runId,
    corpus,
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: process.version,
      executableDigest: hash('matrix-runner'),
    },
    records,
  };
}

describe('matrix inline budget evidence', () => {
  it('reports reordered recordings in inventory order with per-run identities and totals', async () => {
    const standard = config('standard');
    const zero = config('zero-budget');
    const requests = [
      await request(runIds[0]!, standard, [1, 2]),
      await request(runIds[1]!, zero, [0, 0]),
      await request(runIds[2]!, standard, [3, 1]),
    ];
    const expectedRuns = requests.map(({ runId, configuration }) => ({
      runId,
      configurationDigest: evaluationDocumentDigest(configuration),
    }));
    const report = matrixInlineBudgetEvidence({
      tenantId,
      corpus,
      expectedRuns,
      requests: requests.toReversed(),
    });
    expect(report.runs.map(({ runId }) => runId)).toEqual(runIds);
    expect(report.runs.map(({ configurationDigest }) => configurationDigest)).toEqual([
      evaluationDocumentDigest(standard),
      evaluationDocumentDigest(zero),
      evaluationDocumentDigest(standard),
    ]);
    expect(report.runs.map(({ caseCount, totals }) => [caseCount, totals.configuredCap])).toEqual([
      [2, 3],
      [2, 0],
      [2, 4],
    ]);
    expect(report.runs[1]!.totals.inlineComments).toBe(0);
  });

  it('reports an empty finding set and rejects a mismatched final cell without a report', async () => {
    const configuration = config('standard');
    const good = await request(runIds[0]!, configuration, [1, 1]);
    const emptyReport = matrixInlineBudgetEvidence({
      tenantId,
      corpus,
      expectedRuns: [
        { runId: runIds[0]!, configurationDigest: evaluationDocumentDigest(configuration) },
      ],
      requests: [good],
    });
    expect(emptyReport.runs[0]!.totals).toEqual({
      evaluatedOccurrences: 0,
      configuredCap: 2,
      inlineComments: 0,
      summaryOnlyOccurrences: 0,
    });

    const bad = await request(runIds[1]!, config('other'), [1, 1]);
    expect(() =>
      matrixInlineBudgetEvidence({
        tenantId,
        corpus,
        expectedRuns: [
          { runId: runIds[0]!, configurationDigest: evaluationDocumentDigest(configuration) },
          { runId: runIds[1]!, configurationDigest: evaluationDocumentDigest(configuration) },
        ],
        requests: [good, bad],
      }),
    ).toThrow('configuration_mismatch');
  });
});

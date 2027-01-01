import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  EvaluationStoreError,
  type EvaluationConfiguration,
} from '@ctr/db';
import {
  composeConsolidatedReview,
  runMockReview,
  type DiffPositionContext,
  type MockReviewResult,
} from '@ctr/review';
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

function makeCase(id: string, path: string, headContent: string): LoadedEvaluationCase {
  return {
    id,
    caseDigest: digest(`case:${id}`),
    baseDigest: digest(`base:${id}`),
    headDigest: digest(`head:${id}`),
    diffDigest: digest(`diff:${id}`),
    repository: 'synthetic/synthetic-review-example',
    path,
    headContent,
    expected: [],
  };
}

function makeCorpus(cases: readonly LoadedEvaluationCase[]): LoadedEvaluationCorpus {
  return {
    id: 'placement-accounting',
    revision: 'v1',
    cases,
    provenance: {
      id: 'placement-accounting',
      revision: 'v1',
      format: 'companion-v1+exact-matchers/v1',
      manifestDigest: digest('manifest'),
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
}

const twoLineContent = 'eval(input);\nexport const value = 1;';

async function buildDryRun(
  item: LoadedEvaluationCase,
  corpus: LoadedEvaluationCorpus,
  options: {
    maxInlineComments: number;
    repeatAtDistinctLines?: boolean;
  },
): Promise<RecordedEvaluationOutput> {
  const base = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content: item.headContent }],
    reviewEventPolicy: 'state_driven',
  });
  const policy = {
    ...base.policy,
    values: { ...base.policy.values, maxInlineComments: options.maxInlineComments },
  };
  const findings = base.findings.map((finding) => ({
    ...finding,
    line: 1,
  }));
  if (options.repeatAtDistinctLines && findings[0]) {
    findings.push({ ...findings[0], line: 2 });
  }
  const result: MockReviewResult = { ...base, policy, findings };
  const lines = item.headContent.split('\n');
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
            .update(`blob ${Buffer.byteLength(item.headContent)}\0`)
            .update(item.headContent)
            .digest('hex'),
          additions: lines.length,
          deletions: 0,
          changes: lines.length,
          content: item.headContent,
        },
      ],
      diff: `diff --git a/${item.path} b/${item.path}\n--- /dev/null\n+++ b/${item.path}\n@@ -0,0 +1,${lines.length} @@\n+${item.headContent.replaceAll('\n', '\n+')}${item.headContent.endsWith('\n') ? '' : '\n\\ No newline at end of file'}\n`,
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

describe('recorded placement accounting', () => {
  it('uses one stable array entry read even when an entry changes between reads', async () => {
    const cases = [makeCase('alpha', 'src/alpha.tsx', twoLineContent)];
    const corpus = makeCorpus(cases);
    const accepted = await buildDryRun(cases[0]!, corpus, {
      maxInlineComments: 2,
      repeatAtDistinctLines: true,
    });
    const swappedCap = await buildDryRun(cases[0]!, corpus, {
      maxInlineComments: 5,
      repeatAtDistinctLines: true,
    });

    const records: RecordedEvaluationOutput[] = [accepted];
    let reads = 0;
    Object.defineProperty(records, 0, {
      configurable: true,
      enumerable: true,
      get() {
        reads += 1;
        return reads === 1 ? accepted : swappedCap;
      },
    });

    const report = auditRecordedInlineNoiseBudget(corpus, configuration, records);
    const replay = replayRecordedEvaluation(corpus, configuration, [accepted]);

    expect(reads).toBe(1);
    expect(report.cases).toEqual([
      {
        caseId: 'alpha',
        evaluatedOccurrences: 2,
        configuredCap: 2,
        inlineComments: 2,
        summaryOnlyOccurrences: 0,
        capReached: true,
        status: 'findings',
      },
    ]);
    expect(report.totals).toEqual({
      evaluatedOccurrences: 2,
      configuredCap: 2,
      inlineComments: 2,
      summaryOnlyOccurrences: 0,
    });
    expect(report.corpusDigest).toBe(evaluationDocumentDigest(corpus.provenance));
    expect(report.configurationDigest).toBe(evaluationDocumentDigest(configuration));
    expect(report.totals.inlineComments / replay.results.length).toBe(
      replay.outcome.metrics?.inlineCommentsPerPr,
    );
  });

  it('uses one snapshot when a record entry changes to a different placement breakdown', async () => {
    const cases = [
      makeCase('first', 'src/first.tsx', twoLineContent),
      makeCase('second', 'src/second.tsx', twoLineContent),
    ];
    const corpus = makeCorpus(cases);
    const firstAccepted = await buildDryRun(cases[0]!, corpus, {
      maxInlineComments: 1,
      repeatAtDistinctLines: true,
    });
    const secondAccepted = await buildDryRun(cases[1]!, corpus, {
      maxInlineComments: 2,
      repeatAtDistinctLines: true,
    });
    const firstAltered = await buildDryRun(cases[0]!, corpus, {
      maxInlineComments: 0,
      repeatAtDistinctLines: true,
    });

    const records: RecordedEvaluationOutput[] = [firstAccepted, secondAccepted];
    let reads = 0;
    Object.defineProperty(records, 0, {
      configurable: true,
      enumerable: true,
      get() {
        reads += 1;
        return reads === 1 ? firstAccepted : firstAltered;
      },
    });

    const report = auditRecordedInlineNoiseBudget(corpus, configuration, records);
    const replay = replayRecordedEvaluation(corpus, configuration, [firstAccepted, secondAccepted]);

    expect(reads).toBe(1);
    expect(report.cases).toEqual([
      {
        caseId: 'first',
        evaluatedOccurrences: 2,
        configuredCap: 1,
        inlineComments: 1,
        summaryOnlyOccurrences: 1,
        capReached: true,
        status: 'findings',
      },
      {
        caseId: 'second',
        evaluatedOccurrences: 2,
        configuredCap: 2,
        inlineComments: 2,
        summaryOnlyOccurrences: 0,
        capReached: true,
        status: 'findings',
      },
    ]);
    expect(report.totals).toEqual({
      evaluatedOccurrences: 4,
      configuredCap: 3,
      inlineComments: 3,
      summaryOnlyOccurrences: 1,
    });
    expect(report.totals.inlineComments / replay.results.length).toBe(
      replay.outcome.metrics?.inlineCommentsPerPr,
    );
  });

  it('rejects a reused record with duplicate caseId and rejects getters inside evidence', async () => {
    const cases = [
      makeCase('first', 'src/first.tsx', 'eval(input);'),
      makeCase('second', 'src/second.tsx', 'eval(input);'),
    ];
    const corpus = makeCorpus(cases);
    const first = await buildDryRun(cases[0]!, corpus, { maxInlineComments: 1 });

    expect(() => auditRecordedInlineNoiseBudget(corpus, configuration, [first, first])).toThrow(
      'Recorded evaluation invalid input',
    );

    const getterRecord: RecordedEvaluationOutput = {
      ...first,
      publication: structuredClone(first.publication),
    };
    let capReads = 0;
    const originalCap = first.publication.noiseBudget.maxInlineComments;
    Object.defineProperty(getterRecord.publication.noiseBudget, 'maxInlineComments', {
      enumerable: true,
      get() {
        capReads += 1;
        return capReads === 1 ? originalCap : 99;
      },
    });
    const singleCorpus = makeCorpus([cases[0]!]);
    const singleRecord = {
      ...getterRecord,
      corpusDigest: evaluationDocumentDigest(singleCorpus.provenance),
    };
    expect(() =>
      auditRecordedInlineNoiseBudget(singleCorpus, configuration, [singleRecord]),
    ).toThrow(EvaluationStoreError);
  });

  it('accounts for zero caps, repeated finding IDs at distinct locations, reversed order, and mixed cases', async () => {
    const cases = [
      makeCase('zero-clean', 'src/zero-clean.tsx', 'export const ok = 1;'),
      makeCase('zero-findings', 'src/zero-findings.tsx', twoLineContent),
      makeCase('mixed-cap', 'src/mixed-cap.tsx', twoLineContent),
      makeCase('room-to-spare', 'src/room-to-spare.tsx', twoLineContent),
    ];
    const corpus = makeCorpus(cases);
    const zeroClean = await buildDryRun(cases[0]!, corpus, { maxInlineComments: 0 });
    const zeroFindings = await buildDryRun(cases[1]!, corpus, {
      maxInlineComments: 0,
      repeatAtDistinctLines: true,
    });
    const mixedCap = await buildDryRun(cases[2]!, corpus, {
      maxInlineComments: 1,
      repeatAtDistinctLines: true,
    });
    const roomToSpare = await buildDryRun(cases[3]!, corpus, {
      maxInlineComments: 3,
      repeatAtDistinctLines: true,
    });

    const orderedRecords = [zeroClean, zeroFindings, mixedCap, roomToSpare];
    const reversedRecords = orderedRecords.toReversed();

    const forwardReport = auditRecordedInlineNoiseBudget(corpus, configuration, orderedRecords);
    const reversedReport = auditRecordedInlineNoiseBudget(corpus, configuration, reversedRecords);
    const replay = replayRecordedEvaluation(corpus, configuration, orderedRecords);

    expect(reversedReport).toEqual(forwardReport);
    expect(forwardReport.corpusDigest).toBe(evaluationDocumentDigest(corpus.provenance));
    expect(forwardReport.configurationDigest).toBe(evaluationDocumentDigest(configuration));
    expect(forwardReport.cases).toEqual([
      {
        caseId: 'zero-clean',
        evaluatedOccurrences: 0,
        configuredCap: 0,
        inlineComments: 0,
        summaryOnlyOccurrences: 0,
        capReached: false,
        status: 'zero_budget',
      },
      {
        caseId: 'zero-findings',
        evaluatedOccurrences: 2,
        configuredCap: 0,
        inlineComments: 0,
        summaryOnlyOccurrences: 2,
        capReached: true,
        status: 'zero_budget',
      },
      {
        caseId: 'mixed-cap',
        evaluatedOccurrences: 2,
        configuredCap: 1,
        inlineComments: 1,
        summaryOnlyOccurrences: 1,
        capReached: true,
        status: 'findings',
      },
      {
        caseId: 'room-to-spare',
        evaluatedOccurrences: 2,
        configuredCap: 3,
        inlineComments: 2,
        summaryOnlyOccurrences: 0,
        capReached: false,
        status: 'findings',
      },
    ]);
    expect(forwardReport.totals).toEqual({
      evaluatedOccurrences: 6,
      configuredCap: 4,
      inlineComments: 3,
      summaryOnlyOccurrences: 3,
    });
    expect(forwardReport.totals.evaluatedOccurrences).toBe(
      replay.results.reduce((sum, item) => sum + item.actualFindings, 0),
    );
    expect(forwardReport.totals.inlineComments).toBe(
      replay.results.reduce((sum, item) => sum + item.inlineComments, 0),
    );
    expect(forwardReport.totals.inlineComments / replay.results.length).toBe(
      replay.outcome.metrics?.inlineCommentsPerPr,
    );
  });

  it('rejects missing, empty, or over-length record arrays before reading records', () => {
    const cases = [makeCase('single', 'src/single.ts', 'export const ok = 1;')];
    const corpus = makeCorpus(cases);
    expect(() =>
      auditRecordedInlineNoiseBudget(
        corpus,
        configuration,
        null as unknown as RecordedEvaluationOutput[],
      ),
    ).toThrow('Recorded evaluation invalid input');
    expect(() => auditRecordedInlineNoiseBudget(corpus, configuration, [])).toThrow(
      'Recorded evaluation invalid input',
    );
  });
});

import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { combinedPresetMetricsReport } from '../src/combined-preset-metrics.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const config: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
const receipt = (
  id: number,
  results: EvaluationCaseResult[],
  c: Config,
  corpusDigest: string,
): EvaluationReceipt => {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest,
    configurationDigest: evaluationDocumentDigest(c),
    configuration: c,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
};
const entry = (r: EvaluationReceipt, c: Config): GroupedReceiptInput => ({
  receipt: r,
  configuration: c,
});
const result = (group: number, index: number): EvaluationCaseResult => ({
  caseId: `same-display-case-${index}`,
  caseDigest: hash(`case:${group}:${index}`),
  headDigest: hash(`head:${group}:${index}`),
  resultDigest: hash(`result:${group}:${index}`),
  status: 'completed',
  truePositives: index === 0 ? 0 : group + 1,
  falsePositives: index === 0 ? 0 : index % 2,
  falseNegatives: index === 0 ? 0 : index % 3,
  blockingTruePositives: index === 0 ? 0 : group + 1,
  blockingFalsePositives: index === 1 ? 1 : 0,
  expectedFindings: index === 0 ? 0 : group + 1 + (index % 3),
  actualFindings: index === 0 ? 0 : group + 1 + (index % 2),
  clean: index === 0,
  falseBlock: index === 0 && group % 2 === 1,
  inlineComments: index === 0 ? 0 : group + 1 + (index % 2),
  elapsedMs: 30 + group * 10 + index,
  inputTokens: 2,
  outputTokens: 1,
});
const groups: Array<{ c: Config; corpus: string; count: number; cost: number }> = [
  { c: config, corpus: hash('corpus:shared'), count: 2, cost: 110 },
  { c: { ...config, agentVersion: '2' }, corpus: hash('corpus:shared'), count: 3, cost: 210 },
  { c: { ...config, presetVersion: '2' }, corpus: hash('corpus:shared'), count: 4, cost: 310 },
  { c: { ...config, modelVersion: '2' }, corpus: hash('corpus:shared'), count: 5, cost: 410 },
  { c: config, corpus: hash('corpus:other'), count: 6, cost: 510 },
];

describe('combined preset metric version isolation', () => {
  it('keeps same-name groups separate across corpus and every version pin', () => {
    const resultSets = groups.map((group, g) =>
      Array.from({ length: group.count }, (_, i) => result(g, i)),
    );
    const receipts = groups.map((group, g) =>
      receipt(30 + g, resultSets[g]!, group.c, group.corpus),
    );
    const incompleteOutcome = { status: 'incomplete' as const, metrics: null };
    const incompleteReceipt: EvaluationReceipt = {
      ...receipts[0]!,
      runId: '00000000-0000-4000-8000-000000000040',
      results: [],
      outcome: incompleteOutcome,
      evidenceDigest: evaluationDocumentDigest({ outcome: incompleteOutcome, results: [] }),
    };
    const mappings = groups.flatMap((group, g) =>
      resultSets[g]!.map((item, i) => ({
        evaluationRunId: receipts[g]!.runId,
        caseId: item.caseId,
        repository: `fixture/group-${g}`,
        pullRequestNumber: 1000 + g * 100 + i,
        preset: group.c.preset,
      })),
    );
    const observations = groups.flatMap((group, g) =>
      resultSets[g]!.filter((_, i) => g !== 0 || i !== 1).map((item, i) => ({
        evaluationRunId: receipts[g]!.runId,
        caseId: item.caseId,
        reviewRunId: `isolation-review-${g}-${i}`,
        completedAt: '2026-01-02T03:04:05Z',
        actualMicros: group.cost + i * 17,
      })),
    );
    const admissions = groups.flatMap((_, g) =>
      resultSets[g]!.filter((_, i) => g !== 0 || i !== 1).map((item) => ({
        runId: receipts[g]!.runId,
        caseId: item.caseId,
        corpusDigest: receipts[g]!.corpusDigest,
        configurationDigest: receipts[g]!.configurationDigest,
        headDigest: item.headDigest,
        admittedAtMs: 100,
        failedAtMs: null,
      })),
    );
    const publicationIndex = new Map<string, number>();
    const publications = admissions.map((item) => {
      const index = publicationIndex.get(item.runId) ?? 0;
      publicationIndex.set(item.runId, index + 1);
      return {
        ...item,
        receiptId: `publication-${item.runId}-${item.caseId}`,
        publishedAtMs: 200 + index * 13,
        verified: true as const,
      };
    });
    const input = {
      evaluations: [
        ...receipts.map((r, i) => entry(r, groups[i]!.c)),
        entry(incompleteReceipt, groups[0]!.c),
      ],
      mappings,
      observations,
      admissions,
      publications,
      asOfMs: 1000,
      deadlineMs: 500,
    };
    const report = combinedPresetMetricsReport(input);
    expect(
      combinedPresetMetricsReport({
        ...input,
        evaluations: [...input.evaluations].reverse(),
        mappings: [...mappings].reverse(),
        observations: [...observations].reverse(),
        admissions: [...admissions].reverse(),
        publications: [...publications].reverse(),
      }),
    ).toEqual(report);
    expect(report.groups).toHaveLength(groups.length);

    for (let g = 0; g < groups.length; g++) {
      const fixture = groups[g]!;
      const ownInput = {
        ...input,
        evaluations: [
          entry(receipts[g]!, fixture.c),
          ...(g === 0 ? [entry(incompleteReceipt, fixture.c)] : []),
        ],
        mappings: mappings.filter((item) => item.evaluationRunId === receipts[g]!.runId),
        observations: observations.filter((item) => item.evaluationRunId === receipts[g]!.runId),
        admissions: admissions.filter((item) => item.runId === receipts[g]!.runId),
        publications: publications.filter((item) => item.runId === receipts[g]!.runId),
      };
      const isolated = combinedPresetMetricsReport(ownInput).groups[0]!;
      const actual = report.groups.find(
        (item) =>
          item.corpusDigest === fixture.corpus &&
          evaluationDocumentDigest(item.configuration) === evaluationDocumentDigest(fixture.c),
      );
      expect(actual).toEqual(isolated);
      const items = resultSets[g]!;
      const tp = items.reduce((n, item) => n + item.truePositives, 0);
      const fp = items.reduce((n, item) => n + item.falsePositives, 0);
      const fn = items.reduce((n, item) => n + item.falseNegatives, 0);
      const costValues = items
        .map((_, i) => fixture.cost + i * 17)
        .slice(0, g === 0 ? 1 : undefined);
      expect(actual).toMatchObject({
        completedRuns: 1,
        completedCases: fixture.count,
        metrics: {
          truePositives: tp,
          falsePositives: fp,
          falseNegatives: fn,
          precision: tp / (tp + fp),
          recall: tp / (tp + fn),
        },
      });
      if (g === 0) {
        expect(actual).toMatchObject({
          incompleteRuns: [{ runId: incompleteReceipt.runId, status: 'incomplete' }],
          costCoverage: { completedCases: 2, mappedCases: 2, observedCases: 1, complete: false },
          costPerPr: null,
          costPerPrStatus: 'not_measured',
          missingAdmissionCount: 1,
          firstReview: { sampleCount: 1, pending: 0, failed: 0, late: 0, durationsMs: [100] },
        });
      } else {
        expect(actual).toMatchObject({
          incompleteRuns: [],
          costCoverage: {
            completedCases: fixture.count,
            mappedCases: fixture.count,
            observedCases: fixture.count,
            complete: true,
          },
          costPerPr: {
            pullRequests: fixture.count,
            runs: fixture.count,
            totalActualMicros: costValues.reduce((n, value) => n + value, 0),
            averageActualMicros: costValues.reduce((n, value) => n + value, 0) / fixture.count,
          },
          costPerPrStatus: 'measured',
          missingAdmissionCount: 0,
          firstReview: {
            sampleCount: fixture.count,
            pending: 0,
            failed: 0,
            late: 0,
            durationsMs: Array.from({ length: fixture.count }, (_, i) => 100 + i * 13),
          },
        });
      }
    }
  });
});

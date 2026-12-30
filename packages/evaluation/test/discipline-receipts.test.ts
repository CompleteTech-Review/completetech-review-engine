import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { disciplineReceipts } from '../src/discipline-receipts.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const digest = (value: unknown) => evaluationDocumentDigest(value);
const corpus = { id: 'review-corpus', revision: 'v1', digest: digest('corpus') };
const configuration: RecordedConfiguration = {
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

function result(caseId: string, clean = false, falseBlock = false): EvaluationCaseResult {
  const truePositives = clean ? 0 : 1;
  const falsePositives = clean && falseBlock ? 1 : 0;
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest(`${caseId}-${clean}-${falseBlock}`),
    status: 'completed',
    truePositives,
    falsePositives,
    falseNegatives: 0,
    blockingTruePositives: truePositives,
    blockingFalsePositives: falsePositives,
    expectedFindings: truePositives,
    actualFindings: truePositives + falsePositives,
    clean,
    falseBlock,
    inlineComments: falsePositives,
    elapsedMs: 1,
    inputTokens: 0,
    outputTokens: 0,
  };
}

function receipt(
  id: string,
  results: EvaluationCaseResult[],
  options: { complete?: boolean; config?: RecordedConfiguration; corpusDigest?: string } = {},
): EvaluationReceipt {
  const config = options.config ?? configuration;
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const complete = options.complete ?? true;
  const outcome = {
    status: complete ? ('completed' as const) : ('failed' as const),
    metrics: complete ? aggregateEvaluationScores(ordered) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: options.corpusDigest ?? corpus.digest,
    configurationDigest: digest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: digest('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: ordered,
    evidenceDigest: digest({ outcome, results: ordered }),
    replayed: false,
  };
}

const assignments = [
  { caseId: 'api-clean', discipline: 'api' },
  { caseId: 'web-clean', discipline: 'web' },
];
const input = (...runs: EvaluationReceipt[]) => ({
  corpus,
  assignments,
  runs: runs.map((receipt) => ({
    receipt,
    configuration: receipt.configuration as RecordedConfiguration,
  })),
});

describe('discipline receipts', () => {
  it('returns stable pinned per-run discipline rows and deduplicates exact replay', () => {
    const run = receipt('1', [result('web-clean', true, true), result('api-clean', true)]);
    const forward = disciplineReceipts(input(run, { ...run, replayed: true }));
    const reverse = disciplineReceipts(input({ ...run, replayed: true }, run));
    expect(forward).toEqual(reverse);
    expect(forward.rows).toEqual([
      expect.objectContaining({
        runId: run.runId,
        configuration,
        discipline: 'api',
        cleanCases: 1,
        falseBlocks: 0,
        falseBlockRate: 0,
      }),
      expect.objectContaining({
        runId: run.runId,
        configuration,
        discipline: 'web',
        cleanCases: 1,
        falseBlocks: 1,
        falseBlockRate: 1,
      }),
    ]);
  });

  it('lists incomplete runs separately and does not score them', () => {
    const incomplete = receipt('2', [result('api-clean', true)], { complete: false });
    const report = disciplineReceipts(input(incomplete));
    expect(report.rows).toEqual([]);
    expect(report.incompleteRuns).toEqual([
      { runId: incomplete.runId, status: 'failed', configuration },
    ]);
  });

  it('accepts ten completed runs across a 32-case corpus', () => {
    const caseAssignments = Array.from({ length: 32 }, (_, index) => ({
      caseId: `case-${index}`,
      discipline: `discipline-${index % 4}`,
    }));
    const runs = Array.from({ length: 10 }, (_, runIndex) => {
      const results = caseAssignments.map(({ caseId }) => result(caseId, true));
      return receipt(String(runIndex + 20), results);
    });

    const report = disciplineReceipts({
      corpus,
      assignments: caseAssignments,
      runs: runs.map((run) => ({
        receipt: run,
        configuration: run.configuration as RecordedConfiguration,
      })),
    });

    expect(report.rows).toHaveLength(40);
    expect(report.incompleteRuns).toEqual([]);
  });

  it.each([
    [
      'conflicting run identity',
      () => [
        receipt('3', [result('api-clean', true), result('web-clean', true)]),
        receipt('3', [result('api-clean'), result('web-clean', true)]),
      ],
    ],
    ['missing assignment', () => [receipt('4', [result('api-clean', true)])]],
    [
      'extra assignment',
      () => [receipt('5', [result('api-clean', true), result('web-clean', true), result('extra')])],
    ],
    [
      'mixed corpus digest',
      () => [
        receipt('6', [result('api-clean', true), result('web-clean', true)], {
          corpusDigest: digest('other'),
        }),
      ],
    ],
  ])('rejects %s', (_name, makeRuns) => {
    expect(() => disciplineReceipts(input(...makeRuns()))).toThrow();
  });

  it('keeps preset versions separate and preserves a null clean-case denominator', () => {
    const v2 = { ...configuration, presetVersion: '2' };
    const a = receipt('7', [result('api-clean'), result('web-clean')]);
    const b = receipt('8', [result('api-clean'), result('web-clean')], { config: v2 });
    const report = disciplineReceipts(input(a, b));
    expect(report.rows.map((row) => [row.runId, row.configuration.presetVersion])).toEqual([
      [a.runId, '1'],
      [a.runId, '1'],
      [b.runId, '2'],
      [b.runId, '2'],
    ]);
    expect(report.rows.every((row) => row.cleanCases === 0 && row.falseBlockRate === null)).toBe(
      true,
    );
  });

  it('rejects assignments with no matching completed case result', () => {
    const run = receipt('9', [result('api-clean', true), result('web-clean', true)]);
    expect(() =>
      disciplineReceipts({
        ...input(run),
        assignments: [...assignments, { caseId: 'extra', discipline: 'api' }],
      }),
    ).toThrow();
  });
});

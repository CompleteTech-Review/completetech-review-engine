import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { disciplineBlockingPrecision } from '../src/discipline-blocking-precision.js';
import type { DisciplineReceiptsInput } from '../src/discipline-receipts.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const digest = (value: unknown) => evaluationDocumentDigest(value);
const corpus = { id: 'review-corpus', revision: 'v1', digest: digest('corpus') };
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

function result(
  caseId: string,
  options: {
    matched?: number;
    blockingUnmatched?: number;
    advisoryUnmatched?: number;
    expected?: number;
    clean?: boolean;
  } = {},
): EvaluationCaseResult {
  const matched = options.matched ?? 0;
  const blockingUnmatched = options.blockingUnmatched ?? 0;
  const advisoryUnmatched = options.advisoryUnmatched ?? 0;
  const expected = options.expected ?? matched;
  const falsePositives = blockingUnmatched + advisoryUnmatched;
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest(options),
    status: 'completed',
    truePositives: matched,
    falsePositives,
    falseNegatives: expected - matched,
    blockingTruePositives: matched,
    blockingFalsePositives: blockingUnmatched,
    expectedFindings: expected,
    actualFindings: matched + falsePositives,
    clean: options.clean ?? expected === 0,
    falseBlock: (options.clean ?? expected === 0) && blockingUnmatched > 0,
    inlineComments: falsePositives,
    elapsedMs: 1,
    inputTokens: 0,
    outputTokens: 0,
  };
}

function receipt(
  id: string,
  results: EvaluationCaseResult[],
  options: { config?: Config; complete?: boolean } = {},
): EvaluationReceipt {
  const selected = options.config ?? config;
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const complete = options.complete ?? true;
  const outcome = {
    status: complete ? ('completed' as const) : ('failed' as const),
    metrics: complete ? aggregateEvaluationScores(ordered) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: corpus.digest,
    configurationDigest: digest(selected),
    configuration: selected,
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

function batch(
  assignments: DisciplineReceiptsInput['assignments'],
  ...receipts: EvaluationReceipt[]
): DisciplineReceiptsInput {
  return {
    corpus,
    assignments,
    runs: receipts.map((value) => ({
      receipt: value,
      configuration: value.configuration as Config,
    })),
  };
}

describe('discipline blocking precision', () => {
  it('pools matched and assessed blocking findings across uneven case counts before dividing', () => {
    const assignments = [
      { caseId: 'api-a', discipline: 'api' },
      { caseId: 'api-b', discipline: 'api' },
      { caseId: 'api-c', discipline: 'api' },
      { caseId: 'web-a', discipline: 'web' },
    ];
    const first = receipt('1', [
      result('api-a', { matched: 1 }),
      result('api-b', { blockingUnmatched: 1, expected: 1 }),
      result('api-c', { expected: 1 }),
      result('web-a', { matched: 1 }),
    ]);
    const second = receipt('2', [
      result('api-a', { matched: 1 }),
      result('api-b', { matched: 1 }),
      result('api-c', { matched: 1 }),
      result('web-a', { expected: 1 }),
    ]);
    const report = disciplineBlockingPrecision([batch(assignments, first, second)]);
    expect(report.groups[0]?.disciplines).toEqual([
      {
        discipline: 'api',
        matchedBlockingFindings: 4,
        assessedBlockingFindings: 5,
        blockingPrecision: 0.8,
      },
      {
        discipline: 'web',
        matchedBlockingFindings: 1,
        assessedBlockingFindings: 1,
        blockingPrecision: 1,
      },
    ]);
  });

  it('includes an unmatched blocking finding on a clean case and excludes advisory findings', () => {
    const assignments = [
      { caseId: 'clean', discipline: 'api' },
      { caseId: 'advisory', discipline: 'api' },
    ];
    const run = receipt('3', [
      result('clean', { blockingUnmatched: 1, clean: true }),
      result('advisory', { advisoryUnmatched: 3, clean: true }),
    ]);
    expect(disciplineBlockingPrecision([batch(assignments, run)]).groups[0]?.disciplines).toEqual([
      {
        discipline: 'api',
        matchedBlockingFindings: 0,
        assessedBlockingFindings: 1,
        blockingPrecision: 0,
      },
    ]);
  });

  it('reports null when no blocking findings were assessed', () => {
    const run = receipt('4', [result('case', { advisoryUnmatched: 2, clean: true })]);
    expect(
      disciplineBlockingPrecision([batch([{ caseId: 'case', discipline: 'api' }], run)]).groups[0]
        ?.disciplines[0],
    ).toEqual({
      discipline: 'api',
      matchedBlockingFindings: 0,
      assessedBlockingFindings: 0,
      blockingPrecision: null,
    });
  });

  it('deduplicates exact receipts and rejects conflicting receipts', () => {
    const assignments = [{ caseId: 'case', discipline: 'api' }];
    const original = receipt('5', [result('case', { matched: 1 })]);
    const replay = { ...original, replayed: true };
    const other = receipt('9', [result('case', { blockingUnmatched: 1, expected: 1 })]);
    for (const inputs of [
      [batch(assignments, original, replay, other)],
      [batch(assignments, original), batch(assignments, replay, other)],
    ]) {
      const group = disciplineBlockingPrecision(inputs).groups[0];
      expect(group?.completedRuns).toBe(2);
      expect(group?.disciplines).toEqual([
        {
          discipline: 'api',
          matchedBlockingFindings: 1,
          assessedBlockingFindings: 2,
          blockingPrecision: 0.5,
        },
      ]);
    }
    const conflicting = receipt('5', [result('case', { blockingUnmatched: 1, expected: 1 })]);
    expect(() => disciplineBlockingPrecision([batch(assignments, original, conflicting)])).toThrow(
      'Conflicting receipts',
    );
    expect(() =>
      disciplineBlockingPrecision([batch(assignments, original), batch(assignments, conflicting)]),
    ).toThrow('Conflicting receipts');
  });

  it('keeps distinct model revisions separate and incomplete runs out of measured totals', () => {
    const assignments = [{ caseId: 'case', discipline: 'api' }];
    const model2 = { ...config, modelVersion: '2' };
    const first = receipt('6', [result('case', { matched: 1 })]);
    const second = receipt('7', [result('case', { blockingUnmatched: 1, expected: 1 })], {
      config: model2,
    });
    const incomplete = receipt('8', [result('case', { matched: 1 })], { complete: false });
    const report = disciplineBlockingPrecision([batch(assignments, first, second, incomplete)]);
    expect(report.groups).toHaveLength(2);
    expect(
      report.groups.map((group) => [
        group.group.modelVersion,
        group.disciplines,
        group.incompleteRuns.length,
      ]),
    ).toEqual([
      [
        '1',
        [
          {
            discipline: 'api',
            matchedBlockingFindings: 1,
            assessedBlockingFindings: 1,
            blockingPrecision: 1,
          },
        ],
        1,
      ],
      [
        '2',
        [
          {
            discipline: 'api',
            matchedBlockingFindings: 0,
            assessedBlockingFindings: 1,
            blockingPrecision: 0,
          },
        ],
        0,
      ],
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import type { DisciplineReceiptsInput } from '../src/discipline-receipts.js';
import { disciplinePresetRates } from '../src/discipline-preset-rates.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const digest = (value: unknown) => evaluationDocumentDigest(value);
const corpus = { id: 'shared-corpus', revision: 'v1', digest: digest('corpus') };
const revisedCorpus = { ...corpus, revision: 'v2', digest: digest('corpus-v2') };
const config: RecordedConfiguration = {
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

function result(caseId: string): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest(`result-${caseId}`),
    status: 'completed',
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
    blockingTruePositives: 0,
    blockingFalsePositives: 0,
    expectedFindings: 0,
    actualFindings: 0,
    clean: true,
    falseBlock: false,
    inlineComments: 0,
    elapsedMs: 1,
    inputTokens: 0,
    outputTokens: 0,
  };
}

function receipt(
  id: number,
  results: EvaluationCaseResult[],
  complete = true,
  corpusDigest = corpus.digest,
): EvaluationReceipt {
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const outcome = {
    status: complete ? ('completed' as const) : ('failed' as const),
    metrics: complete ? aggregateEvaluationScores(ordered) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest,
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

function batch(
  corpusIdentity: DisciplineReceiptsInput['corpus'],
  assignments: DisciplineReceiptsInput['assignments'],
  ...runs: EvaluationReceipt[]
): DisciplineReceiptsInput {
  return {
    corpus: corpusIdentity,
    assignments,
    runs: runs.map((run) => ({ receipt: run, configuration: config })),
  };
}

describe('discipline label consistency across preset-rate batches', () => {
  const assignments = [
    { caseId: 'api-case', discipline: 'api' },
    { caseId: 'web-case', discipline: 'web' },
  ];

  it('accepts reordered equivalent inventories and independent corpus revisions', () => {
    const a = receipt(1, [result('api-case'), result('web-case')]);
    const b = receipt(2, [result('api-case'), result('web-case')]);
    const c = receipt(3, [result('api-case')], true, revisedCorpus.digest);
    const report = disciplinePresetRates([
      batch(corpus, assignments, a),
      batch(corpus, [...assignments].reverse(), b),
      batch(revisedCorpus, [{ caseId: 'api-case', discipline: 'security' }], c),
    ]);
    expect(report.groups).toHaveLength(2);
    expect(report.groups.map((group) => group.corpus)).toEqual([corpus, revisedCorpus]);
  });

  it('rejects changed membership and relabeling across disjoint run IDs', () => {
    const a = receipt(4, [result('api-case'), result('web-case')]);
    const b = receipt(5, [result('api-case'), result('web-case')]);
    expect(() =>
      disciplinePresetRates([
        batch(corpus, assignments, a),
        batch(corpus, [{ caseId: 'api-case', discipline: 'api' }], b),
      ]),
    ).toThrow();
    expect(() =>
      disciplinePresetRates([
        batch(corpus, assignments, a),
        batch(
          corpus,
          [
            { caseId: 'api-case', discipline: 'web' },
            { caseId: 'web-case', discipline: 'api' },
          ],
          b,
        ),
      ]),
    ).toThrow();
  });

  it('checks assignment inventories on batches containing only incomplete receipts', () => {
    const a = receipt(6, [result('api-case')], false);
    const b = receipt(7, [result('api-case')], false);
    expect(() =>
      disciplinePresetRates([
        batch(corpus, assignments, a),
        batch(corpus, [{ caseId: 'api-case', discipline: 'api' }], b),
      ]),
    ).toThrow();
  });

  it('keeps exact replay deduplication and deterministic output order', () => {
    const a = receipt(8, [result('api-case'), result('web-case')]);
    const replay = { ...a, replayed: true };
    const one = disciplinePresetRates([
      batch(corpus, assignments, a),
      batch(corpus, assignments, replay),
    ]);
    const reordered = disciplinePresetRates([
      batch(corpus, [...assignments].reverse(), replay),
      batch(corpus, assignments, a),
    ]);
    expect(one).toEqual(reordered);
    expect(one.groups[0]?.completedRuns).toBe(1);
  });

  it('preserves invalid receipt rejection', () => {
    const invalid = { ...receipt(9, [result('api-case')]), corpusDigest: digest('wrong') };
    expect(() => disciplinePresetRates([batch(corpus, assignments, invalid)])).toThrow();
  });
});

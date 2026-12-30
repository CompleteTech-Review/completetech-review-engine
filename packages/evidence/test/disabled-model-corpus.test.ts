import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareDbtDisabledModels,
  DBT_DISABLED_MODELS_VERSION,
  type DbtDisabledModelChange,
  type DbtDisabledModelInventory,
} from '../src/dbt-disabled-models.js';

type ExpectedResult = {
  readonly evidenceLevel: 'model_inferred';
  readonly disabledModels: readonly DbtDisabledModelChange[];
  readonly missingModelIds: readonly string[];
  readonly diagnostics: readonly { readonly code: 'incomplete-dependency-data' }[];
};

type DeterminateCase = {
  id: string;
  kind: 'determinate';
  description: string;
  base: DbtDisabledModelInventory;
  head: DbtDisabledModelInventory;
  expected: ExpectedResult;
};

type UnknownCase = {
  id: string;
  kind: 'unknown';
  description: string;
  base: DbtDisabledModelInventory;
  head: DbtDisabledModelInventory;
  expected: ExpectedResult;
};

type RejectedCase = {
  id: string;
  kind: 'rejected';
  description: string;
  base: DbtDisabledModelInventory;
  head: DbtDisabledModelInventory;
  expectedError: string;
};

type CorpusCase = DeterminateCase | UnknownCase | RejectedCase;

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  validatorVersion: string;
  scope: string;
  cases: CorpusCase[];
};

type Observation =
  | {
      caseId: string;
      kind: 'disabled';
      model_id: string;
      dependent_model_ids: readonly string[];
      evidenceLevel: 'model_inferred';
    }
  | {
      caseId: string;
      kind: 'missing';
      model_id: string;
    };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/disabled-model-corpus-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'upstream-disabled-with-dependents',
  'newly-disabled-dependent',
  'missing-head-record',
  'already-disabled-control',
  'incomplete-dependency-metadata',
  'mismatched-project-context',
  'mismatched-target-context',
] as const;

function observationKey(observation: Observation): string {
  if (observation.kind === 'missing') {
    return JSON.stringify([observation.caseId, observation.kind, observation.model_id]);
  }
  return JSON.stringify([
    observation.caseId,
    observation.kind,
    observation.model_id,
    observation.dependent_model_ids,
    observation.evidenceLevel,
  ]);
}

function toObservations(caseId: string, result: ExpectedResult): Observation[] {
  return [
    ...result.disabledModels.map((entry) => ({
      caseId,
      kind: 'disabled' as const,
      model_id: entry.model_id,
      dependent_model_ids: [...entry.dependent_model_ids],
      evidenceLevel: entry.evidenceLevel,
    })),
    ...result.missingModelIds.map((model_id) => ({
      caseId,
      kind: 'missing' as const,
      model_id,
    })),
  ];
}

function scoreOneToOne(expected: readonly Observation[], actual: readonly Observation[]) {
  const remaining = expected.map(observationKey);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(observationKey(observation));
    if (index < 0) continue;
    truePositives++;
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function assertPerfectScore(
  expected: readonly Observation[],
  actual: readonly Observation[],
  label: string,
) {
  const metrics = scoreOneToOne(expected, actual);
  if (metrics.falsePositives > 0 || metrics.falseNegatives > 0) {
    throw new Error(
      `${label}: expected exact match (falsePositives=${metrics.falsePositives}, falseNegatives=${metrics.falseNegatives})`,
    );
  }
  return metrics;
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('disabled-model-corpus-v1');
  expect(corpus.agentId).toBe('datasteward');
  expect(corpus.validatorVersion).toBe(DBT_DISABLED_MODELS_VERSION);
  expect(corpus.scope).toMatch(/does not run dbt/i);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

describe('DataSteward disabled model corpus v1', () => {
  it('replays determinate, unknown and rejected cases against independent labels and scores precision/recall separately from unknowns', () => {
    const corpus = loadCorpus();
    const expectedDeterminate: Observation[] = [];
    const actualDeterminate: Observation[] = [];
    const unknownCases: Array<{ id: string; diagnostics: readonly { code: string }[] }> = [];
    const rejectedCaseIds: string[] = [];

    for (const entry of corpus.cases) {
      if (entry.kind === 'rejected') {
        expect(
          () => compareDbtDisabledModels({ base: entry.base, head: entry.head }),
          entry.id,
        ).toThrow(entry.expectedError);
        rejectedCaseIds.push(entry.id);
        continue;
      }

      const result = compareDbtDisabledModels({ base: entry.base, head: entry.head });
      expect(result.validatorVersion, entry.id).toBe(DBT_DISABLED_MODELS_VERSION);
      expect(result.evidenceLevel, entry.id).toBe(entry.expected.evidenceLevel);
      expect(result.disabledModels, entry.id).toEqual(entry.expected.disabledModels);
      expect(result.missingModelIds, entry.id).toEqual(entry.expected.missingModelIds);
      expect(result.diagnostics, entry.id).toEqual(entry.expected.diagnostics);

      if (entry.kind === 'unknown') {
        unknownCases.push({ id: entry.id, diagnostics: result.diagnostics });
        continue;
      }

      expectedDeterminate.push(...toObservations(entry.id, entry.expected));
      actualDeterminate.push(...toObservations(entry.id, result));
    }

    const metrics = assertPerfectScore(
      expectedDeterminate,
      actualDeterminate,
      'determinate corpus cases',
    );
    expect(metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(unknownCases).toEqual([
      {
        id: 'incomplete-dependency-metadata',
        diagnostics: [{ code: 'incomplete-dependency-data' }],
      },
    ]);
    expect(rejectedCaseIds.sort()).toEqual([
      'mismatched-project-context',
      'mismatched-target-context',
    ]);
  });

  it('fails the suite check when a positive result is missed', () => {
    const corpus = loadCorpus();
    const determinate = corpus.cases.filter(
      (entry): entry is DeterminateCase => entry.kind === 'determinate',
    );
    const expected = determinate.flatMap((entry) => toObservations(entry.id, entry.expected));
    const actual = determinate.flatMap((entry) =>
      toObservations(entry.id, compareDbtDisabledModels({ base: entry.base, head: entry.head })),
    );
    const dropped = actual.slice(1);

    expect(scoreOneToOne(expected, dropped)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 1,
      precisionDenominator: 3,
      recallDenominator: 4,
      precision: 1,
      recall: 0.75,
    });
    expect(() => assertPerfectScore(expected, dropped, 'missed positive')).toThrow(
      /falseNegatives=1/,
    );
  });

  it('fails the suite check when a spurious result is reported', () => {
    const corpus = loadCorpus();
    const determinate = corpus.cases.filter(
      (entry): entry is DeterminateCase => entry.kind === 'determinate',
    );
    const expected = determinate.flatMap((entry) => toObservations(entry.id, entry.expected));
    const actual = determinate.flatMap((entry) =>
      toObservations(entry.id, compareDbtDisabledModels({ base: entry.base, head: entry.head })),
    );
    const withSpurious: Observation[] = [
      ...actual,
      {
        caseId: 'already-disabled-control',
        kind: 'disabled',
        model_id: 'model.analytics.stg_legacy_invoices',
        dependent_model_ids: [],
        evidenceLevel: 'model_inferred',
      },
    ];

    expect(scoreOneToOne(expected, withSpurious)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      falseNegatives: 0,
      precisionDenominator: 5,
      recallDenominator: 4,
      precision: 0.8,
      recall: 1,
    });
    expect(() => assertPerfectScore(expected, withSpurious, 'spurious result')).toThrow(
      /falsePositives=1/,
    );
  });
});

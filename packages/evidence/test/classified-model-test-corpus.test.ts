import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DBT_TEST_COVERAGE_LOSS_VERSION,
  compareDbtTestCoverageLoss,
  type DbtModelTestCoverageLoss,
  type DbtTestCoverageLossDiagnostic,
  type DbtTestCoverageManifest,
} from '../src/dbt-test-coverage-loss.js';

interface CoverageInput {
  readonly before: DbtTestCoverageManifest;
  readonly after: DbtTestCoverageManifest;
  readonly classifiedModelIds: readonly string[];
}

interface CoverageCase {
  readonly id: string;
  readonly description: string;
  readonly input: CoverageInput;
  readonly expected: {
    readonly models: readonly DbtModelTestCoverageLoss[];
    readonly diagnostics: readonly DbtTestCoverageLossDiagnostic[];
  };
}

interface RejectedCase {
  readonly id: string;
  readonly description: string;
  readonly input: CoverageInput;
  readonly expectedError: string;
}

interface Corpus {
  readonly version: string;
  readonly target: string;
  readonly validatorVersion: string;
  readonly notes: string;
  readonly cases: readonly CoverageCase[];
  readonly rejectedCases: readonly RejectedCase[];
}

interface Score {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/classified-model-test-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const requiredCaseIds = [
  'direct-test-removed',
  'test-redirected-to-other-model',
  'substitute-test-retained',
  'removed-classified-model',
  'unresolved-test-dependency',
  'incomplete-dependency-inventory',
];

const requiredRejectedCaseIds = ['duplicate-classified-model-id'];

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe('1.0.0');
  expect(corpus.target).toBe('compareDbtTestCoverageLoss');
  expect(corpus.validatorVersion).toBe(DBT_TEST_COVERAGE_LOSS_VERSION);
  expect(corpus.cases.map((c) => c.id).sort()).toEqual([...requiredCaseIds].sort());
  expect(corpus.rejectedCases.map((c) => c.id).sort()).toEqual([...requiredRejectedCaseIds].sort());
  return corpus;
}

function modelKey(model: DbtModelTestCoverageLoss): string {
  return JSON.stringify([
    model.model_id,
    [...model.removed_test_ids].sort(),
    [...model.remaining_test_ids].sort(),
    model.loses_all_tests,
    model.evidenceLevel,
  ]);
}

function diagnosticKey(diagnostic: DbtTestCoverageLossDiagnostic): string {
  return JSON.stringify([
    diagnostic.side,
    diagnostic.code,
    diagnostic.model_id,
    diagnostic.node_id ?? null,
    diagnostic.cycle ?? null,
  ]);
}

// Match observations to expected labels one to one as multisets.
function scoreKeys(actual: readonly string[], expected: readonly string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

describe('classified model dbt test coverage corpus v1', () => {
  it('replays every manifest pair and scores coverage losses and diagnostics one to one', () => {
    const corpus = loadCorpus();
    const actualModels: DbtModelTestCoverageLoss[] = [];
    const expectedModels: DbtModelTestCoverageLoss[] = [];
    const actualDiagnostics: DbtTestCoverageLossDiagnostic[] = [];
    const expectedDiagnostics: DbtTestCoverageLossDiagnostic[] = [];

    for (const item of corpus.cases) {
      const result = compareDbtTestCoverageLoss(item.input);
      expect(result.validatorVersion, item.id).toBe(DBT_TEST_COVERAGE_LOSS_VERSION);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');

      const caseModelScore = scoreKeys(
        result.models.map(modelKey),
        item.expected.models.map(modelKey),
      );
      expect(caseModelScore.falsePositives, `${item.id}: unexpected model outcomes`).toBe(0);
      expect(caseModelScore.misses, `${item.id}: missing model outcomes`).toBe(0);

      const caseDiagScore = scoreKeys(
        result.diagnostics.map(diagnosticKey),
        item.expected.diagnostics.map(diagnosticKey),
      );
      expect(caseDiagScore.falsePositives, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(caseDiagScore.misses, `${item.id}: missing diagnostics`).toBe(0);

      actualModels.push(...result.models);
      expectedModels.push(...item.expected.models);
      actualDiagnostics.push(...result.diagnostics);
      expectedDiagnostics.push(...item.expected.diagnostics);
    }

    const allModelsScore = scoreKeys(actualModels.map(modelKey), expectedModels.map(modelKey));
    const completeLossScore = scoreKeys(
      actualModels.filter((m) => m.loses_all_tests).map(modelKey),
      expectedModels.filter((m) => m.loses_all_tests).map(modelKey),
    );
    const partialOrCleanScore = scoreKeys(
      actualModels.filter((m) => !m.loses_all_tests).map(modelKey),
      expectedModels.filter((m) => !m.loses_all_tests).map(modelKey),
    );
    const allDiagnosticsScore = scoreKeys(
      actualDiagnostics.map(diagnosticKey),
      expectedDiagnostics.map(diagnosticKey),
    );
    const unresolvedScore = scoreKeys(
      actualDiagnostics.filter((d) => d.code === 'unresolved-node').map(diagnosticKey),
      expectedDiagnostics.filter((d) => d.code === 'unresolved-node').map(diagnosticKey),
    );
    const incompleteScore = scoreKeys(
      actualDiagnostics.filter((d) => d.code === 'incomplete-input').map(diagnosticKey),
      expectedDiagnostics.filter((d) => d.code === 'incomplete-input').map(diagnosticKey),
    );

    console.info('classified-model-test-corpus-v1 scores', {
      allModels: allModelsScore,
      completeLoss: completeLossScore,
      partialOrClean: partialOrCleanScore,
      allDiagnostics: allDiagnosticsScore,
      unresolved: unresolvedScore,
      incomplete: incompleteScore,
    });

    expect(allModelsScore).toEqual({
      truePositives: 7,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 7,
      recallDenominator: 7,
      precision: 1,
      recall: 1,
    });
    expect(completeLossScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
    expect(partialOrCleanScore).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 5,
      recallDenominator: 5,
      precision: 1,
      recall: 1,
    });
    expect(allDiagnosticsScore).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(unresolvedScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
    expect(incompleteScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps incomplete dependency inventories distinct from confirmed coverage losses', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find((c) => c.id === 'incomplete-dependency-inventory')!;
    const result = compareDbtTestCoverageLoss(item.input);

    expect(result.models).toEqual([
      {
        model_id: 'model.shop.consent_log',
        removed_test_ids: [],
        remaining_test_ids: ['test.shop.consent_log_known'],
        loses_all_tests: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        side: 'before',
        code: 'incomplete-input',
        model_id: 'model.shop.consent_log',
        node_id: 'test.shop.consent_log_incomplete',
      },
      {
        side: 'after',
        code: 'incomplete-input',
        model_id: 'model.shop.consent_log',
        node_id: 'test.shop.consent_log_incomplete',
      },
    ]);
  });

  it('rejects duplicate classified model identifiers', () => {
    const corpus = loadCorpus();
    for (const item of corpus.rejectedCases) {
      expect(() => compareDbtTestCoverageLoss(item.input), item.id).toThrow(item.expectedError);
    }
  });

  it('produces a miss and an extra when an expected label changes and consumes duplicates once', () => {
    const corpus = loadCorpus();
    const removed = corpus.cases.find((c) => c.id === 'direct-test-removed')!;
    const observedRemoved = compareDbtTestCoverageLoss(removed.input).models;
    const perturbedExpected = removed.expected.models.map((label) => ({
      ...label,
      loses_all_tests: false,
    }));

    expect(scoreKeys(observedRemoved.map(modelKey), perturbedExpected.map(modelKey))).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });

    const redirected = corpus.cases.find((c) => c.id === 'test-redirected-to-other-model')!;
    const observedRedirected = compareDbtTestCoverageLoss(redirected.input).models;
    const duplicatedObserved = [...observedRedirected, observedRedirected[0]!];
    expect(
      scoreKeys(duplicatedObserved.map(modelKey), redirected.expected.models.map(modelKey)),
    ).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precisionDenominator: 3,
      recallDenominator: 2,
      precision: 2 / 3,
      recall: 1,
    });
  });
});

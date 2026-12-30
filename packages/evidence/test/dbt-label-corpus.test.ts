import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { projectDbtClassificationCoverage } from '../src/dbt-classification-coverage.js';
import type { DbtClassificationCoverageDiagnostic } from '../src/dbt-classification-coverage.js';

interface Input {
  readonly inventoryId: string;
  readonly nodes: readonly {
    readonly unique_id: string;
    readonly resource_type: 'model';
    readonly depends_on?: { readonly nodes: readonly string[] };
  }[];
  readonly sources: readonly { readonly unique_id: string }[];
  readonly changedModelIds: readonly string[];
  readonly requiredLabelsBySource: readonly {
    readonly inventoryId: string;
    readonly sourceId: string;
    readonly labels: readonly string[];
  }[];
  readonly observedLabelsByModel: readonly {
    readonly inventoryId: string;
    readonly modelId: string;
    readonly labels: readonly string[];
  }[];
}
interface MissingLabel {
  readonly modelId: string;
  readonly label: string;
  readonly sourceIds: readonly string[];
}
interface Case {
  readonly id: string;
  readonly input: Input;
  readonly expected: {
    readonly missingLabels: readonly MissingLabel[];
    readonly uncertainModelIds: readonly string[];
    readonly diagnostics: readonly DbtClassificationCoverageDiagnostic[];
  };
}
interface Corpus {
  readonly version: string;
  readonly target: string;
  readonly cases: readonly Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/dbt-label-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'direct-inheritance',
  'shared-upstream-source',
  'diamond',
  'same-label-two-sources',
  'missing-metadata-and-unresolved-dependency',
  'corrected-head',
];
const loadCorpus = (): Corpus => {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe('1.0.0');
  expect(corpus.target).toBe('projectDbtClassificationCoverage');
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
};
const missingKey = (item: MissingLabel): string =>
  JSON.stringify([item.modelId, item.label, [...item.sourceIds].sort()]);
const diagnosticKey = (item: DbtClassificationCoverageDiagnostic): string =>
  JSON.stringify([item.code, item.model_id, item.node_id ?? null, item.cycle ?? null]);

function score(actual: readonly string[], expected: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('DataSteward dbt classification label corpus v1', () => {
  it('replays exact missing-label observations, provenance, and uncertain cases', () => {
    const corpus = loadCorpus();
    const observations: string[] = [];
    const expectedObservations: string[] = [];
    const diagnostics: string[] = [];
    const expectedDiagnostics: string[] = [];
    let unavailableModels = 0;

    for (const item of corpus.cases) {
      const result = projectDbtClassificationCoverage(item.input);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      const actualMissing = result.models.flatMap((model) =>
        model.missingLabels.map((missing) => ({
          modelId: model.modelId,
          label: missing.label,
          sourceIds: missing.sourceIds,
        })),
      );
      const actualKeys = actualMissing.map(missingKey);
      const expectedKeys = item.expected.missingLabels.map(missingKey);
      const caseScore = score(actualKeys, expectedKeys);
      expect(
        caseScore.falsePositives,
        `${item.id}: unexpected or incorrectly labeled obligations`,
      ).toBe(0);
      expect(caseScore.misses, `${item.id}: missing obligations`).toBe(0);

      const uncertain = [
        ...new Set(result.diagnostics.map((diagnostic) => diagnostic.model_id)),
      ].sort();
      expect(uncertain).toEqual([...item.expected.uncertainModelIds].sort());
      for (const model of result.models) {
        if (uncertain.includes(model.modelId)) {
          unavailableModels++;
          expect(model.clean, `${item.id}: uncertain model marked clean`).toBe(false);
        } else {
          expect(model.clean, `${item.id}: known obligation status`).toBe(
            model.missingLabels.length === 0,
          );
        }
      }
      const actualDiagKeys = result.diagnostics.map(diagnosticKey);
      const expectedDiagKeys = item.expected.diagnostics.map(diagnosticKey);
      expect(
        score(actualDiagKeys, expectedDiagKeys).falsePositives,
        `${item.id}: unexpected diagnostics`,
      ).toBe(0);
      expect(
        score(actualDiagKeys, expectedDiagKeys).misses,
        `${item.id}: missing diagnostics`,
      ).toBe(0);
      observations.push(...actualKeys);
      expectedObservations.push(...expectedKeys);
      diagnostics.push(...actualDiagKeys);
      expectedDiagnostics.push(...expectedDiagKeys);
    }

    const missingLabelScore = score(observations, expectedObservations);
    const diagnosticScore = score(diagnostics, expectedDiagnostics);
    console.info('dbt-label-corpus-v1 scores', {
      missingLabels: missingLabelScore,
      diagnostics: diagnosticScore,
      unavailableModels,
    });
    expect(missingLabelScore).toEqual({
      truePositives: 7,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 7,
      recallDenominator: 7,
      precision: 1,
      recall: 1,
    });
    expect(diagnosticScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
    expect(unavailableModels).toBe(2);
  });

  it('counts duplicate observations once and makes a wrong label fail precision and recall', () => {
    const correct = JSON.stringify(['model.eval.direct', 'confidential', ['source.eval.orders']]);
    const wrong = JSON.stringify(['model.eval.direct', 'public', ['source.eval.orders']]);
    expect(score([wrong], [correct])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([correct, correct], [correct])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precisionDenominator: 2,
      recallDenominator: 1,
      precision: 0.5,
      recall: 1,
    });
  });
});

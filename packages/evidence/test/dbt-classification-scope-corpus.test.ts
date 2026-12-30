import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareDbtColumnClassificationLoss,
  type DbtColumnClassificationInventory,
  type DbtColumnClassificationUncomparable,
} from '../src/dbt-column-classification-loss.js';
import {
  compareDbtModelClassificationLoss,
  type DbtNormalizedModelMetadata,
} from '../src/dbt-model-classification-loss.js';

interface LossLabel {
  readonly modelId: string;
  readonly scope: 'model' | 'column';
  readonly columnName: string | null;
  readonly label: string;
}

interface CorpusCase {
  readonly id: string;
  readonly before: readonly DbtNormalizedModelMetadata[];
  readonly after: readonly DbtNormalizedModelMetadata[];
  readonly baseInventory: DbtColumnClassificationInventory;
  readonly headInventory: DbtColumnClassificationInventory;
  readonly expected: {
    readonly losses: readonly LossLabel[];
    readonly replacements: readonly {
      readonly modelId: string;
      readonly scope: 'model';
      readonly labels: readonly string[];
    }[];
    readonly modelDiagnostics: readonly { readonly code: string; readonly modelId: string }[];
    readonly columnUncomparable: readonly {
      readonly modelId: string;
      readonly columnName?: string;
      readonly reason: string;
    }[];
  };
}

interface Corpus {
  readonly version: string;
  readonly target: readonly string[];
  readonly cases: readonly CorpusCase[];
}

interface Score {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/dbt-classification-scope-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe('1.0.0');
  expect(corpus.target).toEqual([
    'compareDbtModelClassificationLoss',
    'compareDbtColumnClassificationLoss',
  ]);
  expect(corpus.cases.map(({ id }) => id)).toEqual(['independent-model-and-column-changes']);
  return corpus;
}

function scoreKeys(actual: readonly string[], expected: readonly string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const key of actual) {
    const index = remaining.indexOf(key);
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

const lossKey = (item: LossLabel) =>
  JSON.stringify([item.modelId, item.scope, item.columnName, item.label]);
const replacementKey = (item: CorpusCase['expected']['replacements'][number]) =>
  JSON.stringify([item.modelId, item.scope, [...item.labels].sort()]);
const diagnosticKey = (item: { readonly code: string; readonly modelId: string }) =>
  JSON.stringify([item.code, item.modelId]);
const uncomparableKey = (
  item: DbtColumnClassificationUncomparable | CorpusCase['expected']['columnUncomparable'][number],
) =>
  JSON.stringify([
    'modelId' in item ? item.modelId : null,
    'columnName' in item ? item.columnName : null,
    item.reason,
  ]);

describe('DataSteward dbt classification scope corpus v1', () => {
  it('scores hand-labeled model and column losses independently by model, scope, column and label', () => {
    const corpus = loadCorpus();
    const observedLosses: LossLabel[] = [];
    const expectedLosses: LossLabel[] = [];
    const observedReplacements: string[] = [];
    const expectedReplacements: string[] = [];
    const observedDiagnostics: string[] = [];
    const expectedDiagnostics: string[] = [];
    const observedUncomparable: string[] = [];
    const expectedUncomparable: string[] = [];

    for (const item of corpus.cases) {
      const modelResult = compareDbtModelClassificationLoss({
        before: item.before,
        after: item.after,
      });
      const columnResult = compareDbtColumnClassificationLoss({
        base: item.baseInventory,
        head: item.headInventory,
      });
      expect(modelResult.evidenceLevel, item.id).toBe('model_inferred');
      expect(columnResult.evidenceLevel, item.id).toBe('model_inferred');

      const modelLosses = modelResult.losses.flatMap((loss) =>
        loss.lostLabels.map((label) => ({
          modelId: loss.modelId,
          scope: 'model' as const,
          columnName: null,
          label,
        })),
      );
      const columnLosses = columnResult.removedAssignments.map((loss) => ({
        modelId: loss.modelId,
        scope: 'column' as const,
        columnName: loss.columnName,
        label: loss.classificationId,
      }));
      const losses = [...modelLosses, ...columnLosses];
      const caseLossScore = scoreKeys(losses.map(lossKey), item.expected.losses.map(lossKey));
      expect(caseLossScore.falsePositives, `${item.id}: unexpected losses`).toBe(0);
      expect(caseLossScore.misses, `${item.id}: missing losses`).toBe(0);
      observedLosses.push(...losses);
      expectedLosses.push(...item.expected.losses);

      const replacements = modelResult.replacements.map((replacement) => ({
        modelId: replacement.modelId,
        scope: 'model' as const,
        labels: replacement.labels,
      }));
      observedReplacements.push(...replacements.map(replacementKey));
      expectedReplacements.push(...item.expected.replacements.map(replacementKey));
      observedDiagnostics.push(...modelResult.diagnostics.map(diagnosticKey));
      expectedDiagnostics.push(...item.expected.modelDiagnostics.map(diagnosticKey));
      observedUncomparable.push(...columnResult.uncomparable.map(uncomparableKey));
      expectedUncomparable.push(...item.expected.columnUncomparable.map(uncomparableKey));
    }

    const allLosses = scoreKeys(observedLosses.map(lossKey), expectedLosses.map(lossKey));
    const scopeScores = Object.fromEntries(
      (['model', 'column'] as const).map((scope) => {
        const actual = observedLosses.filter((loss) => loss.scope === scope);
        const expected = expectedLosses.filter((loss) => loss.scope === scope);
        return [scope, scoreKeys(actual.map(lossKey), expected.map(lossKey))];
      }),
    );
    console.info('dbt-classification-scope-corpus-v1 scores', { allLosses, scopeScores });
    expect(allLosses).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(scopeScores).toEqual({
      model: { truePositives: 1, falsePositives: 0, misses: 0, precision: 1, recall: 1 },
      column: { truePositives: 2, falsePositives: 0, misses: 0, precision: 1, recall: 1 },
    });

    expect(scoreKeys(observedReplacements, expectedReplacements)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(scoreKeys(observedDiagnostics, expectedDiagnostics)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(scoreKeys(observedUncomparable, expectedUncomparable)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('detects a hand-label drift and does not let duplicate observations reuse a label', () => {
    const corpus = loadCorpus();
    const expected = corpus.cases[0]!.expected.losses;
    const drifted = expected.map((item, index) =>
      index === 0 ? { ...item, label: 'wrong_label' } : item,
    );
    expect(scoreKeys(drifted.map(lossKey), expected.map(lossKey))).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
    expect(scoreKeys([...expected, expected[0]!].map(lossKey), expected.map(lossKey))).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 3 / 4,
      recall: 1,
    });
  });
});

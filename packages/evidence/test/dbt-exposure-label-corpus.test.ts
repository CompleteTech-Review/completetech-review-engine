import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { projectDbtExposureClassification } from '../src/dbt-exposure-classification.js';

type Diagnostic = { code: string; [key: string]: unknown };
type ExpectedExposure = {
  exposureId: string;
  affected: boolean;
  models: string[];
  missingLabels: { modelId: string; label: string; sourceIds: string[] }[];
  diagnostics: Diagnostic[];
};
type Case = {
  id: string;
  head: 'seeded' | 'seeded-corrected' | 'inconclusive';
  input: Parameters<typeof projectDbtExposureClassification>[0];
  expected: { evidenceLevel: 'model_inferred'; exposures: ExpectedExposure[] };
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/dbt-exposure-label-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'seeded-shared-upstream-missing-label',
  'corrected-coverage-keeps-package-identities',
  'incomplete-classification-metadata',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((item) => canonical(item) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect([...corpus.cases.map(({ id }) => id)].sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function flattenDiagnostics(exposures: readonly ExpectedExposure[]): Diagnostic[] {
  return exposures.flatMap(({ diagnostics }) => diagnostics);
}

describe('dbt exposure classification corpus v1', () => {
  it('replays independently labeled cases with exact exposure and upstream identities', () => {
    const corpus = loadCorpus();
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let inconclusiveCases = 0;

    for (const item of corpus.cases) {
      const result = projectDbtExposureClassification(item.input);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      expect(
        result.exposures.map(({ exposureId }) => exposureId),
        item.id,
      ).toEqual(item.expected.exposures.map(({ exposureId }) => exposureId));
      for (const expected of item.expected.exposures) {
        const actual = result.exposures.find(
          ({ exposureId }) => exposureId === expected.exposureId,
        )!;
        expect(actual.affected, `${item.id}/${expected.exposureId}: affected`).toBe(
          expected.affected,
        );
        expect(actual.evidenceLevel, `${item.id}/${expected.exposureId}: evidence`).toBe(
          'model_inferred',
        );
        expect(
          actual.models.map(({ modelId }) => modelId),
          `${item.id}/${expected.exposureId}: models`,
        ).toEqual(expected.models);
        expect(
          actual.models.flatMap((model) =>
            model.missingLabels.map(({ label, sourceIds }) => ({
              modelId: model.modelId,
              label,
              sourceIds,
            })),
          ),
          `${item.id}/${expected.exposureId}: missing labels`,
        ).toEqual(expected.missingLabels);
        const measured = score(actual.diagnostics, expected.diagnostics);
        expect(measured.extras, `${item.id}/${expected.exposureId}: extra diagnostics`).toBe(0);
        expect(measured.misses, `${item.id}/${expected.exposureId}: missing diagnostics`).toBe(0);
        if (item.head === 'inconclusive') inconclusiveCases++;
        else {
          totals.truePositives += measured.truePositives;
          totals.extras += measured.extras;
          totals.misses += measured.misses;
        }
      }
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    console.info('dbt exposure complete-case diagnostic scores', {
      ...totals,
      precision,
      recall,
      inconclusiveCases,
    });
    expect(totals).toEqual({ truePositives: 1, extras: 0, misses: 0 });
    expect(inconclusiveCases).toBe(1);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('scores a changed expected identity as one miss and one extra', () => {
    const seeded = loadCorpus().cases.find(
      ({ id }) => id === 'seeded-shared-upstream-missing-label',
    )!;
    const actual = projectDbtExposureClassification(seeded.input);
    const actualDiagnostics = actual.exposures.flatMap(({ diagnostics }) => diagnostics);
    const changed = flattenDiagnostics(seeded.expected.exposures).map((diagnostic) => ({
      ...diagnostic,
      modelId: 'model.other.not_in_manifest',
      nodeId: 'model.other.not_in_manifest',
    }));
    expect(score(actualDiagnostics, changed)).toEqual({ truePositives: 0, extras: 1, misses: 1 });
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_EMPTY_ARRAY_DOMAIN_VERSION,
  compareModelOutputEmptyArrayDomain,
  type ModelOutputEmptyArrayDomainDiagnostic,
} from '../src/model-output-empty-array-domain.js';

type Label = Extract<ModelOutputEmptyArrayDomainDiagnostic, { property: string }>;
interface CorpusCase {
  id: string;
  before: unknown;
  after: unknown;
  labels: Label[];
  unavailable?: 'unsupported-schema';
}
interface Corpus {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  cases: CorpusCase[];
}
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/finite-array-domain-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
function identity(label: Label): string {
  return JSON.stringify([
    label.property,
    label.code,
    label.minimum,
    label.distinctValues,
    label.evidenceLevel,
  ]);
}
function scoreOneToOne(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(identity(label));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall:
      truePositives + falseNegatives ? truePositives / (truePositives + falseNegatives) : null,
  };
}
function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('finite-array-domain-corpus-v1');
  expect(corpus.checkerVersion).toBe(MODEL_OUTPUT_EMPTY_ARRAY_DOMAIN_VERSION);
  expect(corpus.cases.map(({ id }) => id)).toEqual([
    'required-enum-shrink-crosses-capacity',
    'optional-invalid-when-present',
    'already-impossible-baseline',
    'nullable-enum-capacity',
    'enum-shrink-stays-at-boundary',
    'uniqueness-removed',
    'mixed-one-recovers-one-breaks',
    'unsupported-composition',
  ]);
  return corpus;
}
function reported(result: ReturnType<typeof compareModelOutputEmptyArrayDomain>): Label[] {
  return result.diagnostics.filter((diagnostic): diagnostic is Label => 'property' in diagnostic);
}

// Independent finite enumeration: count ordered arrays without replacement through minItems.
// Feasibility at the minimum is equivalent to at least one fully distinct array of that length.
function distinctArrays(values: readonly unknown[], minimum: number): unknown[][] {
  const result: unknown[][] = [];
  function visit(prefix: unknown[], remaining: readonly unknown[]) {
    if (prefix.length === minimum) {
      result.push(prefix);
      return;
    }
    for (let index = 0; index < remaining.length; index++) {
      visit(
        [...prefix, remaining[index]],
        [...remaining.slice(0, index), ...remaining.slice(index + 1)],
      );
    }
  }
  visit([], values);
  return result;
}

describe('finite array domain corpus v1', () => {
  it('replays all labeled identities and checks the finite capacity boundary by enumeration', () => {
    const corpus = loadCorpus();
    const allExpected: Label[] = [];
    const allActual: Label[] = [];
    const unavailable: string[] = [];
    for (const example of corpus.cases) {
      const result = compareModelOutputEmptyArrayDomain(example.before, example.after);
      expect(result.validatorVersion).toBe(corpus.checkerVersion);
      if (example.unavailable) {
        expect(result.status).toBe('inconclusive');
        expect(result.diagnostics).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        unavailable.push(example.id);
        continue;
      }
      expect(result.status).toBe('complete');
      expect(
        scoreOneToOne(example.labels, reported(result)),
        `${example.id}: ${JSON.stringify({ expected: example.labels, actual: reported(result) })}`,
      ).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      allExpected.push(...example.labels);
      allActual.push(...reported(result));

      const beforeProperties = (example.before as { properties: Record<string, unknown> })
        .properties;
      const afterProperties = (example.after as { properties: Record<string, unknown> }).properties;
      for (const [name, after] of Object.entries(afterProperties)) {
        const domain = after as {
          type?: string;
          items?: { enum?: unknown[] };
          minItems?: number;
          uniqueItems?: boolean;
        };
        if (domain.type !== 'array' || domain.uniqueItems !== true || domain.minItems === undefined)
          continue;
        const values = domain.items?.enum ?? [];
        const arrays = distinctArrays(values, domain.minItems);
        const enumeratedImpossible = arrays.length === 0;
        const before = beforeProperties[name] as
          { uniqueItems?: boolean; minItems?: number; items?: { enum?: unknown[] } } | undefined;
        const baselineImpossible =
          before?.uniqueItems === true &&
          (before.minItems ?? 0) > (before.items?.enum?.length ?? 0);
        const labeled = example.labels.some((label) => label.property === name);
        expect(labeled).toBe(enumeratedImpossible && before !== undefined);
        if (baselineImpossible)
          expect(example.labels.some((label) => label.property === name)).toBe(true);
      }
    }
    expect(unavailable).toEqual(['unsupported-composition']);
    expect(scoreOneToOne(allExpected, allActual)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a corrupted complete identity as both a miss and an extra', () => {
    const example = loadCorpus().cases[0]!;
    const result = compareModelOutputEmptyArrayDomain(example.before, example.after);
    const corrupted = reported(result).map((label) => ({ ...label, property: 'wrong-property' }));
    expect(scoreOneToOne(example.labels, corrupted)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});

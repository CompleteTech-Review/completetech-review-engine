import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiPathArraySerialization } from '../src/openapi-path-array-serialization.js';

type Label = { code: string; [key: string]: unknown };
interface CorpusCase {
  id: string;
  head: 'seeded' | 'seeded-corrected' | 'clean' | 'unsupported';
  baseRevision: string;
  headRevision: string;
  before: unknown;
  after: unknown;
  expected: Label[];
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/openapi-path-array-overrides-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'inherited-change-preserves-sibling-override',
  'removed-override-changes-one-operation',
  'matrix-repeat-and-label-separator-changes',
  'implicit-defaults-and-simple-explode-clean',
  'ambiguous-duplicate-parameter-inconclusive',
  'unsupported-parameter-reference-inconclusive',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly unknown[], expected: readonly unknown[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  expect(new Set(corpus.cases.map(({ headRevision }) => headRevision)).size).toBe(
    corpus.cases.length,
  );
  return corpus;
}

describe('OpenAPI inherited path array overrides corpus v1', () => {
  it('replays fixed revisions and one-to-one matches independent labels', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let unscoredCases = 0;
    let cleanFalsePositives = 0;

    for (const item of corpus.cases) {
      const result = compareOpenApiPathArraySerialization(item.before, item.after);
      const inconclusive = item.expected.some(({ code }) => code === 'inconclusive');
      expect(result.status, `${item.id}: comparison status`).toBe(
        inconclusive ? 'inconclusive' : 'complete',
      );
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (inconclusive) {
        unscoredCases++;
      } else {
        truePositives += measured.truePositives;
        extras += measured.extras;
        misses += measured.misses;
        if (item.head === 'clean') cleanFalsePositives += measured.extras;
      }
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('OpenAPI inherited path array local scores', {
      truePositives,
      extras,
      misses,
      precision,
      recall,
      cleanFalsePositives,
      unscoredCases,
    });
    expect({ truePositives, extras, misses, cleanFalsePositives, unscoredCases }).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      cleanFalsePositives: 0,
      unscoredCases: 2,
    });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('matches same-named parameters at different paths independently', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(
      ({ id }) => id === 'matrix-repeat-and-label-separator-changes',
    )!;
    const result = compareOpenApiPathArraySerialization(seeded.before, seeded.after);
    const changedLabel = seeded.expected.map((label, index) =>
      index === 0 ? { ...label, method: 'patch' } : label,
    );
    expect(score(result.diagnostics, changedLabel)).toMatchObject({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('keeps unsupported references and ambiguous declarations inconclusive', () => {
    for (const item of loadCorpus().cases.filter(({ head }) => head === 'unsupported')) {
      expect(compareOpenApiPathArraySerialization(item.before, item.after), item.id).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });
});

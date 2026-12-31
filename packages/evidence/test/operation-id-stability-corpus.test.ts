import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiOperationIds } from '../src/openapi-operation-id-delta.js';

type Label = { code: string; [key: string]: unknown };
type DuplicateDiagnostic = Extract<
  ReturnType<typeof compareOpenApiOperationIds>['diagnostics'][number],
  { code: 'duplicate-operation-id' }
>;
interface Case {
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
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/operation-id-stability-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-operation-id-regressions',
  'corrected-seeded-revision',
  'independent-clean-revision',
  'unsupported-decoded-document',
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

describe('OpenAPI operation ID stability corpus v1', () => {
  it('replays fixed revisions and one-to-one matches the independently authored labels', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let unscoredCases = 0;

    for (const item of corpus.cases) {
      const result = compareOpenApiOperationIds(item.before, item.after);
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
      }
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('OpenAPI operation ID stability local scores', {
      truePositives,
      extras,
      misses,
      precision,
      recall,
      unscoredCases,
    });
    expect({ truePositives, extras, misses, unscoredCases }).toEqual({
      truePositives: 7,
      extras: 0,
      misses: 0,
      unscoredCases: 1,
    });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('requires every new duplicate coordinate and rejects a perturbed label', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-operation-id-regressions')!;
    const result = compareOpenApiOperationIds(seeded.before, seeded.after);
    expect(
      result.diagnostics
        .filter(
          (diagnostic): diagnostic is DuplicateDiagnostic =>
            diagnostic.code === 'duplicate-operation-id',
        )
        .map(({ path, method }) => [path, method]),
    ).toEqual([
      ['/collision', 'get'],
      ['/collision', 'post'],
    ]);
    const changedLabel = seeded.expected.map((label, index) =>
      index === 0 ? { ...label, method: 'patch' } : label,
    );
    expect(score(result.diagnostics, changedLabel)).toMatchObject({
      truePositives: 4,
      extras: 1,
      misses: 1,
      precision: 0.8,
      recall: 0.8,
    });
  });

  it('keeps preexisting duplicates, newly named operations and full route removal as controls', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-operation-id-regressions')!;
    const result = compareOpenApiOperationIds(seeded.before, seeded.after);
    expect(result.diagnostics).not.toContainEqual(
      expect.objectContaining({ path: '/legacy', code: 'duplicate-operation-id' }),
    );
    expect(result.diagnostics).not.toContainEqual(
      expect.objectContaining({ path: '/users', method: 'put' }),
    );
    expect(result.diagnostics).not.toContainEqual(
      expect.objectContaining({ path: '/retired', method: 'get' }),
    );
    const unsupported = corpus.cases.find(({ head }) => head === 'unsupported')!;
    expect(compareOpenApiOperationIds(unsupported.before, unsupported.after)).toEqual(
      expect.objectContaining({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] }),
    );
  });
});

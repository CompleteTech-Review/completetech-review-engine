import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { admitSpectralJsonObservations } from '../src/spectral-json-admission.js';

type Diagnostic = ReturnType<typeof admitSpectralJsonObservations>['diagnostics'][number];
interface Case {
  id: string;
  observations: unknown[];
  expected: Diagnostic[];
  availability?: 'unreviewed_document' | 'invalid_range';
}
interface Corpus {
  version: number;
  provenance: { status: string; tool: string; toolVersion: string };
  repositoryRoot: string;
  reviewedDocuments: string[];
  changedFiles: Parameters<typeof admitSpectralJsonObservations>[3];
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/spectral-document-attribution-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'two-reviewed-documents-same-property-path',
  'unreviewed-document-is-omitted',
  'invalid-range-is-rejected',
  'corrected-revision-clean',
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

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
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
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function evaluate(corpus: Corpus, item: Case): readonly Diagnostic[] {
  return admitSpectralJsonObservations(
    corpus.reviewedDocuments,
    corpus.provenance.toolVersion,
    item.observations as Parameters<typeof admitSpectralJsonObservations>[2],
    corpus.changedFiles,
    corpus.repositoryRoot,
  ).diagnostics;
}

describe('Spectral document attribution corpus v1', () => {
  it('matches independent labels one to one and measures only available cases', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(
      ({ id }) => id === 'two-reviewed-documents-same-property-path',
    )!;
    const actual = evaluate(corpus, seeded);
    expect(score(actual, seeded.expected)).toEqual({ truePositives: 2, extras: 0, misses: 0 });
    expect(actual).toEqual(seeded.expected);
    expect(actual.map((item) => item.location.path)).toEqual([
      'specs/first.json',
      'specs/second.json',
    ]);
    expect(actual.map((item) => item.propertyPath)).toEqual([
      ['paths', '/pets', 'get', 'parameters', 0, 'name'],
      ['paths', '/pets', 'get', 'parameters', 0, 'name'],
    ]);
    expect(actual.every((item) => item.evidenceLevel === 'static_tool')).toBe(true);
    expect(
      actual.every(
        (item) => canonical(item.evidence) === canonical({ source: 'static_tool', tier: 0 }),
      ),
    ).toBe(true);
    expect(JSON.stringify(actual)).not.toContain('fixture payload');

    const corrected = corpus.cases.find(({ id }) => id === 'corrected-revision-clean')!;
    expect(evaluate(corpus, corrected)).toEqual(corrected.expected);

    const unreviewed = corpus.cases.find(({ id }) => id === 'unreviewed-document-is-omitted')!;
    expect(evaluate(corpus, unreviewed)).toEqual([]);
    const invalidRange = corpus.cases.find(({ id }) => id === 'invalid-range-is-rejected')!;
    expect(() => evaluate(corpus, invalidRange)).toThrow('invalid normalized input');

    console.info('Spectral attribution local available score', {
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      unavailableCases: 2,
    });
  });

  it('counts a deliberately wrong document label as both an extra and a miss', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(
      ({ id }) => id === 'two-reviewed-documents-same-property-path',
    )!;
    const actual = evaluate(corpus, seeded);
    const wrongLabels = seeded.expected.map((label, index) =>
      index === 0 ? { ...label, location: { ...label.location, path: 'specs/wrong.json' } } : label,
    );
    expect(score(actual, wrongLabels)).toEqual({ truePositives: 1, extras: 1, misses: 1 });
  });
});

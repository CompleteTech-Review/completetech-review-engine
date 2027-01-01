import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareModelMapEnumExpansion } from '../src/model-map-enum-expansion.js';

type Diagnostic = ReturnType<typeof compareModelMapEnumExpansion>['diagnostics'][number];
interface Case {
  id: string;
  kind: 'complete' | 'incomplete';
  before: unknown;
  after: unknown;
  expected: Diagnostic[];
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/dictionary-enum-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'seeded-nested-map-expansions-same-leaf-name',
  'removed-map-enum-and-reordered-clean-neighbor',
  'narrowing-and-unrelated-property-are-clean',
  'unsupported-sibling-invalidates-all-findings',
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
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('dictionary enum expansion corpus v1', () => {
  it('matches independently authored paths, codes and counts exactly', () => {
    const corpus = loadCorpus();
    let total = { truePositives: 0, extras: 0, misses: 0 };
    let incompleteCases = 0;
    const serializedResults: string[] = [];

    for (const item of corpus.cases) {
      const result = compareModelMapEnumExpansion(item.before, item.after);
      serializedResults.push(JSON.stringify(result));
      const expectedStatus = item.kind === 'incomplete' ? 'inconclusive' : 'complete';
      expect(result.status, `${item.id}: comparison status`).toBe(expectedStatus);
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (item.kind === 'incomplete') {
        incompleteCases++;
      } else {
        total = {
          truePositives: total.truePositives + measured.truePositives,
          extras: total.extras + measured.extras,
          misses: total.misses + measured.misses,
        };
      }
    }

    const precision = total.truePositives / (total.truePositives + total.extras);
    const recall = total.truePositives / (total.truePositives + total.misses);
    console.info('Dictionary enum complete-comparison scores', {
      ...total,
      precision,
      recall,
      incompleteCases,
    });
    expect(total).toEqual({ truePositives: 3, extras: 0, misses: 0 });
    expect(incompleteCases).toBe(1);
    expect(precision).toBe(1);
    expect(recall).toBe(1);

    for (const sentinel of [
      '__SENTINEL_CATALOG_OLD__',
      '__SENTINEL_CATALOG_NEW__',
      '__SENTINEL_SETTINGS_OLD__',
      '__SENTINEL_SETTINGS_NEW__',
      '__SENTINEL_REMOVED__',
      '__SENTINEL_REORDER_A__',
      '__SENTINEL_REORDER_B__',
      '__SENTINEL_NARROW_A__',
      '__SENTINEL_NARROW_B__',
      '__SENTINEL_PARTIAL__',
      '__SENTINEL_PARTIAL_NEW__',
    ]) {
      expect(serializedResults.join('\n')).not.toContain(sentinel);
    }
  });

  it('keeps identically named leaves attributed to their complete parent paths', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(
      ({ id }) => id === 'seeded-nested-map-expansions-same-leaf-name',
    )!;
    expect(compareModelMapEnumExpansion(item.before, item.after).diagnostics).toEqual(
      item.expected,
    );
  });

  it('counts a swapped path label as an extra and a miss despite equal totals', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(
      ({ id }) => id === 'seeded-nested-map-expansions-same-leaf-name',
    )!;
    const actual = compareModelMapEnumExpansion(item.before, item.after).diagnostics;
    const changed = item.expected.map((diagnostic, index) =>
      index === 0 && 'path' in diagnostic
        ? { ...diagnostic, path: ['settings', 'labels'] }
        : diagnostic,
    );
    expect(actual).toHaveLength(changed.length);
    expect(score(actual, changed)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});

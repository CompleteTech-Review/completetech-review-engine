import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseRequiredHeaders } from '../src/openapi-response-required-headers.js';

type Diagnostic = ReturnType<typeof compareOpenApiResponseRequiredHeaders>['diagnostics'][number];
interface Case {
  id: string;
  head: 'seeded' | 'seeded-corrected' | 'clean';
  before: unknown;
  after: unknown;
  expected: Diagnostic[];
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/response-header-requiredness-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-requiredness-weakening',
  'corrected-seeded-head-restores-guarantee',
  'strengthened-guarantee-is-clean',
  'case-only-spelling-preserves-requiredness',
  'unsupported-header-reference-is-unresolved',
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

describe('APIShield response header requiredness corpus v1', () => {
  it('matches exact operation, status and normalized header labels one to one', () => {
    const corpus = loadCorpus();
    let total = { truePositives: 0, extras: 0, misses: 0 };
    let unresolvedCases = 0;

    for (const item of corpus.cases) {
      const result = compareOpenApiResponseRequiredHeaders(item.before, item.after);
      const unresolved = item.expected.some(({ code }) => code === 'inconclusive');
      expect(result.status, `${item.id}: comparison status`).toBe(
        unresolved ? 'inconclusive' : 'complete',
      );
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (unresolved) unresolvedCases++;
      else
        total = {
          truePositives: total.truePositives + measured.truePositives,
          extras: total.extras + measured.extras,
          misses: total.misses + measured.misses,
        };
    }

    const precision = total.truePositives / (total.truePositives + total.extras);
    const recall = total.truePositives / (total.truePositives + total.misses);
    console.info('APIShield complete-comparison required-header scores', {
      ...total,
      precision,
      recall,
      unresolvedCases,
    });
    expect(total).toEqual({ truePositives: 2, extras: 0, misses: 0 });
    expect(unresolvedCases).toBe(1);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('does not credit a finding assigned to the wrong response status', () => {
    const expected = loadCorpus().cases.find(
      ({ id }) => id === 'seeded-requiredness-weakening',
    )!.expected;
    const misplaced = [{ ...expected[0]!, status: '202' } as Diagnostic, expected[1]!];
    expect(score(misplaced, expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});

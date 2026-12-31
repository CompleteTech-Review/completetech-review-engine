import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestNullability } from '../src/openapi-request-nullability.js';
import { compareOpenApiRequestProperties } from '../src/openapi-request-properties.js';

type Diagnostic = { code: string; [key: string]: unknown };
type Analyzer = 'requestProperties' | 'requestNullability';
type Comparison = {
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
};
type Case = {
  id: string;
  comparisons: Record<Analyzer, { before: unknown; after: unknown }>;
  expected: Record<Analyzer, Diagnostic[]>;
  statuses: Record<Analyzer, 'complete' | 'inconclusive'>;
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/request-presence-and-null-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'required-added-only',
  'nullable-removed-only',
  'required-and-nullability-both-change',
  'unchanged-clean',
  'inverse-requiredness-removed-and-nullability-restored',
  'same-property-on-neighboring-methods',
  'response-only-edit',
  'unsupported-property-reference-suppresses-visible-change',
];
const analyzers: Record<Analyzer, (before: unknown, after: unknown) => Comparison> = {
  requestProperties: compareOpenApiRequestProperties,
  requestNullability: compareOpenApiRequestNullability,
};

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
  const unmatched = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = unmatched.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index >= 0) {
      truePositives++;
      unmatched.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = unmatched.length;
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

describe('APIShield request presence and null corpus v1', () => {
  it('scores each analyzer by full diagnostic identity and checks inconclusive status separately', () => {
    const corpus = loadCorpus();
    const totals: Record<Analyzer, { truePositives: number; extras: number; misses: number }> = {
      requestProperties: { truePositives: 0, extras: 0, misses: 0 },
      requestNullability: { truePositives: 0, extras: 0, misses: 0 },
    };
    const unavailable: Record<Analyzer, number> = { requestProperties: 0, requestNullability: 0 };

    for (const item of corpus.cases) {
      for (const analyzer of Object.keys(analyzers) as Analyzer[]) {
        const pair = item.comparisons[analyzer];
        const result = analyzers[analyzer](pair.before, pair.after);
        expect(result.status, `${item.id}/${analyzer}: status`).toBe(item.statuses[analyzer]);
        const measured = score(result.diagnostics, item.expected[analyzer]);
        expect(measured.extras, `${item.id}/${analyzer}: spurious diagnostics`).toBe(0);
        expect(measured.misses, `${item.id}/${analyzer}: missed diagnostics`).toBe(0);
        if (result.status === 'inconclusive') unavailable[analyzer]++;
        else {
          totals[analyzer].truePositives += measured.truePositives;
          totals[analyzer].extras += measured.extras;
          totals[analyzer].misses += measured.misses;
        }
      }
    }

    for (const analyzer of Object.keys(analyzers) as Analyzer[]) {
      const total = totals[analyzer];
      const precision = total.truePositives / (total.truePositives + total.extras);
      const recall = total.truePositives / (total.truePositives + total.misses);
      console.info(`APIShield ${analyzer} complete-comparison fixture scores`, {
        ...total,
        precision,
        recall,
        inconclusiveCases: unavailable[analyzer],
      });
      expect(total).toEqual({
        truePositives: analyzer === 'requestProperties' ? 2 : 3,
        extras: 0,
        misses: 0,
      });
      expect(unavailable[analyzer]).toBe(1);
      expect(precision).toBe(1);
      expect(recall).toBe(1);
    }
  });

  it('proves a missed or spurious exact diagnostic fails the fixture score', () => {
    const expected = [
      {
        code: 'request-property-no-longer-nullable',
        path: '/records',
        method: 'post',
        mediaType: 'application/json',
        property: 'token',
        evidenceLevel: 'static_tool',
      },
    ];
    expect(score([], expected)).toMatchObject({
      truePositives: 0,
      extras: 0,
      misses: 1,
      recall: 0,
    });
    expect(score([{ ...expected[0]!, method: 'get' }], expected)).toMatchObject({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});

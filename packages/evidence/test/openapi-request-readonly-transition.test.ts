import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestReadonlyTransition } from '../src/openapi-request-readonly-transition.js';

type Diagnostic = { code: string; [key: string]: unknown };
interface Case {
  id: string;
  label: 'seeded' | 'clean' | 'uncertain';
  before: unknown;
  after: unknown;
  labels: {
    operation: string[];
    property: string[];
    diagnosticCoordinates: Diagnostic[];
  };
}
interface Corpus {
  version: number;
  cases: Case[];
  externalPrecisionFloor: null;
  externalRecallFloor: null;
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/openapi-request-readonly-transition-v1/corpus.json',
    import.meta.url,
  ),
);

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
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function corpus(): Corpus {
  const value = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(value.version).toBe(1);
  expect(value.externalPrecisionFloor).toBeNull();
  expect(value.externalRecallFloor).toBeNull();
  expect(new Set(value.cases.map(({ id }) => id)).size).toBe(value.cases.length);
  return value;
}

describe('OpenAPI request readOnly transition corpus v1', () => {
  it('scores seeded and clean labels exactly and tracks unsupported uncertainty separately', () => {
    const cases = corpus().cases;
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let uncertainty = 0;
    for (const item of cases) {
      const result = compareOpenApiRequestReadonlyTransition(item.before, item.after);
      if (item.label === 'uncertain') {
        uncertainty++;
        expect(result.status, item.id).toBe('inconclusive');
        expect(result.diagnostics).toEqual([{ code: 'inconclusive' }]);
        continue;
      }
      expect(result.status, item.id).toBe('complete');
      const expected = item.labels.diagnosticCoordinates;
      const measured = score(result.diagnostics, expected);
      expect(measured.extras, `${item.id}: false positives`).toBe(0);
      expect(measured.misses, `${item.id}: false negatives`).toBe(0);
      const findings = result.diagnostics.filter((d) => d.code !== 'inconclusive');
      const actualOps = findings.map((d) => `${d.path} ${d.method}`).sort();
      const actualProps = findings.map((d) => `${d.path} ${d.method} ${d.property}`).sort();
      expect(actualOps, `${item.id}: operation labels`).toEqual([...item.labels.operation].sort());
      expect(actualProps, `${item.id}: property labels`).toEqual([...item.labels.property].sort());
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
    }
    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    console.info('OpenAPI readOnly transition local scores', {
      ...totals,
      precision,
      recall,
      uncertainty,
    });
    expect(totals).toEqual({ truePositives: 5, extras: 0, misses: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
    expect(uncertainty).toBe(4);
  });

  it('recognizes explicit false and absence as writable and keeps response-only edits clean', () => {
    const cases = corpus().cases;
    for (const id of ['explicit-false-to-readonly', 'absent-to-readonly', 'response-only-edit']) {
      const item = cases.find((candidate) => candidate.id === id)!;
      const result = compareOpenApiRequestReadonlyTransition(item.before, item.after);
      expect(result.status, id).toBe('complete');
      expect(result.diagnostics, id).toEqual(item.labels.diagnosticCoordinates);
    }
  });

  it('compares only the same operation and application/json media type', () => {
    const before = {
      openapi: '3.0.3',
      paths: {
        '/a': {
          post: {
            requestBody: {
              content: {
                'application/json': { schema: { type: 'object', properties: { x: {} } } },
              },
            },
          },
          get: {
            requestBody: {
              content: {
                'application/json': { schema: { type: 'object', properties: { x: {} } } },
              },
            },
          },
        },
      },
    };
    const after = {
      openapi: '3.0.3',
      paths: {
        '/a': {
          post: {
            requestBody: {
              content: {
                'application/json': { schema: { type: 'object', properties: { x: {} } } },
                'text/plain': { schema: { type: 'object', properties: { x: { readOnly: true } } } },
              },
            },
          },
          get: {
            requestBody: {
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { x: { readOnly: true } } },
                },
              },
            },
          },
        },
      },
    };
    expect(compareOpenApiRequestReadonlyTransition(before, after).diagnostics).toMatchObject([
      { path: '/a', method: 'get', property: 'x' },
    ]);
  });
});

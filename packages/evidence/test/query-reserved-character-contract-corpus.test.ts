import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compareOpenApiQueryAllowReserved } from '../src/openapi-query-allow-reserved.js';

type Diagnostic = ReturnType<typeof compareOpenApiQueryAllowReserved>['diagnostics'][number];
type Change = Extract<Diagnostic, { code: 'changed-query-allow-reserved' }>;
type Parameter = { name: string; in: 'query' | 'header'; allowReserved?: boolean };
type Operation = { parameters?: Parameter[] };
type Document = {
  openapi: string;
  paths: Record<string, Operation & { get: Operation; post: Operation }>;
};
type CompleteCase = {
  id: string;
  before: Document;
  after: Document;
  operations: Pick<Change, 'path' | 'method' | 'parameter' | 'before' | 'after'>[];
  expected: Change[];
};
type Corpus = {
  version: number;
  cases: CompleteCase[];
  unsupported: { id: string; before: unknown; after: unknown }[];
};

const fixture = new URL(
  '../../../fixtures/evaluation/query-reserved-character-contract-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as Corpus;

// In this corpus both methods retain all query names. Look up the local declaration
// first and fall back only when the whole parameter is absent.
function expand(document: Document) {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    (['get', 'post'] as const).flatMap((method) => {
      const declarations = [...(item[method].parameters ?? []), ...(item.parameters ?? [])].filter(
        (p) => p.in === 'query',
      );
      const names = new Set(declarations.map((p) => p.name));
      return [...names].map((name) => ({
        path,
        method,
        parameter: { name, in: 'query' },
        value: declarations.find((p) => p.name === name)!.allowReserved ?? false,
      }));
    }),
  );
}

function score(actual: readonly Diagnostic[], expected: readonly Change[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
  }
  const matches = expected.length - remaining.length;
  return { matches, extras: actual.length - matches, misses: remaining.length };
}

describe('OpenAPI query reserved character contract corpus v1', () => {
  it('checks both revisions and the labels against the hand-expanded operation table', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'header-only',
      'inherited-by-both',
      'omitted-and-false',
      'opposite-directions',
      'override-added',
      'override-removed',
    ]);
    for (const item of corpus.cases) {
      for (const side of ['before', 'after'] as const) {
        const rows = item.operations.map(({ path, method, parameter, ...values }) => ({
          path,
          method,
          parameter,
          value: values[side],
        }));
        expect(expand(item[side]), `${item.id} ${side}`).toStrictEqual(rows);
      }
      const changes = item.operations
        .filter(({ before, after }) => before !== after)
        .map((row) => ({
          ...row,
          code: 'changed-query-allow-reserved',
          evidenceLevel: 'static_tool',
        }));
      expect(changes, item.id).toStrictEqual(item.expected);
    }
  });

  it('observes each effective value even when the pair has no change', () => {
    for (const item of corpus.cases) {
      for (const { path, method, parameter, ...values } of item.operations) {
        for (const side of ['before', 'after'] as const) {
          // Retain just this coordinate and force a change to expose its original value.
          const opposite = { ...parameter, allowReserved: !values[side] };
          const probe = {
            openapi: item[side].openapi,
            paths: { [path]: { [method]: { parameters: [opposite] } } },
          };
          const result = compareOpenApiQueryAllowReserved(item[side], probe);
          const context = `${item.id} ${side} ${method} ${path} ${parameter.name}`;
          expect(result.status, context).toBe('complete');
          expect(result.diagnostics, context).toStrictEqual([
            {
              code: 'changed-query-allow-reserved',
              path,
              method,
              parameter,
              before: values[side],
              after: !values[side],
              evidenceLevel: 'static_tool',
            },
          ]);
        }
      }
    }
  });

  it('scores complete comparisons one to one within each case', () => {
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    for (const item of corpus.cases) {
      const result = compareOpenApiQueryAllowReserved(item.before, item.after);
      expect(result.status, item.id).toBe('complete');
      const measured = score(result.diagnostics, item.expected);
      expect(measured, item.id).toEqual({ matches: item.expected.length, extras: 0, misses: 0 });
      truePositives += measured.matches;
      extras += measured.extras;
      misses += measured.misses;
    }
    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    const totals = { truePositives, extras, misses, precision, recall };
    console.info('Complete query allowReserved comparisons', totals);
    expect(totals).toEqual({ truePositives: 6, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('detects a wrong method even when it duplicates another expected identity', () => {
    const item = corpus.cases.find(({ id }) => id === 'inherited-by-both')!;
    const { diagnostics } = compareOpenApiQueryAllowReserved(item.before, item.after);
    const wrong = item.expected.map((label): Change =>
      label.method === 'post' ? { ...label, method: 'get' } : label,
    );
    expect(score(diagnostics, wrong)).toEqual({ matches: 1, extras: 1, misses: 1 });
    expect(score([...diagnostics, diagnostics[0]!], item.expected)).toEqual({
      matches: 2,
      extras: 1,
      misses: 0,
    });
  });

  it('reports unsupported pairs separately without partial findings', () => {
    expect(corpus.unsupported.map(({ id }) => id).sort()).toEqual([
      'duplicate-query',
      'parameter-reference',
    ]);
    for (const item of corpus.unsupported) {
      const result = compareOpenApiQueryAllowReserved(item.before, item.after);
      expect(result.status, item.id).toBe('inconclusive');
      expect(result.diagnostics, item.id).toStrictEqual([{ code: 'inconclusive' }]);
    }
  });
});

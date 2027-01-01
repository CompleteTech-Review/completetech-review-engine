import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestMapValues } from '../src/openapi-request-map-values.js';

type Result = ReturnType<typeof compareOpenApiRequestMapValues>;
type Case = {
  id: string;
  before: unknown;
  after: unknown;
  exampleRequest?: { priority: string };
  expected: Pick<Result, 'status' | 'diagnostics'>;
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/request-dictionary-domain-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: Case[] };

const substitution = corpus.cases.find(
  ({ id }) => id === 'same-key-equal-length-enum-substitution',
)!;

function dictionaryPath(path: string, method: string, mediaType = 'application/json') {
  return [
    'paths',
    path,
    method,
    'requestBody',
    'content',
    mediaType,
    'schema',
    'additionalProperties',
  ];
}

function score(actual: Result['diagnostics'], expected: Result['diagnostics']) {
  const remaining = [...expected];
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function rates({ truePositives, extras, misses }: ReturnType<typeof score>) {
  return {
    precision: truePositives / (truePositives + extras),
    recall: truePositives / (truePositives + misses),
  };
}

describe('APIShield request dictionary domain corpus v1', () => {
  it('covers every seeded, clean and inconclusive comparison exactly once', () => {
    expect(corpus.version).toBe(1);
    const seeded = [];
    const clean = [];
    const inconclusive = [];
    for (const { id, expected } of corpus.cases) {
      if (expected.status === 'inconclusive') inconclusive.push(id);
      else if (expected.diagnostics.length) seeded.push(id);
      else clean.push(id);
    }
    expect(seeded.sort()).toEqual([
      'new-boolean-enum',
      'new-string-bounds',
      'number-to-integer',
      'opposite-bound-directions',
      'same-key-equal-length-enum-substitution',
    ]);
    expect(clean.sort()).toEqual(['enum-reordering', 'widening']);
    expect(inconclusive.sort()).toEqual([
      'unsupported-array-before',
      'unsupported-object-suppresses-narrowing',
    ]);
  });

  it('keeps the same request key valid on both neighboring operations', () => {
    const { before, after, exampleRequest } = substitution;
    expect(exampleRequest).toEqual({ priority: 'low' });
    const original = [exampleRequest?.priority, 'normal', 'high'];
    for (const [path, method] of [
      ['/tasks', 'post'],
      ['/tasks', 'put'],
      ['/drafts', 'post'],
    ] as const) {
      const values = [...dictionaryPath(path, method), 'enum'];
      expect(before).toHaveProperty(values, original);
      expect(after).toHaveProperty(
        values,
        path === '/tasks' && method === 'post' ? ['top', 'normal', 'high'] : original,
      );
    }
    const vendorValues = [...dictionaryPath('/tasks', 'put', 'application/vnd.tasks+json'), 'enum'];
    expect(before).toHaveProperty(vendorValues, original);
    expect(after).toHaveProperty(vendorValues, ['normal', 'high']);
  });

  it('scores complete diagnostics one to one per case and accounts for uncertainty separately', () => {
    const total = { truePositives: 0, extras: 0, misses: 0 };
    let complete = 0;
    let inconclusive = 0;
    for (const { id, before, after, expected } of corpus.cases) {
      const result = compareOpenApiRequestMapValues(before, after);
      expect(result.status, id).toBe(expected.status);
      // Report the measured rates even when a diagnostic differs from its label.
      expect.soft(result.diagnostics, id).toStrictEqual(expected.diagnostics);
      if (result.status === 'inconclusive') {
        expect(result.diagnostics, id).toStrictEqual([{ code: 'inconclusive' }]);
        inconclusive++;
        continue;
      }
      complete++;
      for (const diagnostic of result.diagnostics) {
        if (diagnostic.code !== 'narrowed-request-map-values')
          throw new Error(`${id} returned an inconclusive diagnostic with complete status`);
        const location = dictionaryPath(diagnostic.path, diagnostic.method);
        expect(before, id).toHaveProperty(location);
        expect(after, id).toHaveProperty(location);
      }
      const measured = score(result.diagnostics, expected.diagnostics);
      total.truePositives += measured.truePositives;
      total.extras += measured.extras;
      total.misses += measured.misses;
    }
    const metrics = { complete, inconclusive, ...total, ...rates(total) };
    console.info('Request dictionary domain corpus v1', metrics);
    expect(metrics).toEqual({
      complete: 7,
      inconclusive: 2,
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a wrong path, method or enum direction as an extra and a miss', () => {
    const { before, after, expected } = substitution;
    const { diagnostics } = compareOpenApiRequestMapValues(before, after);
    const label = expected.diagnostics[0];
    if (label?.code !== 'narrowed-request-map-values')
      throw new Error('missing substitution label');
    for (const wrong of [
      { ...label, path: '/drafts' },
      { ...label, method: 'put' },
      { ...label, constraints: [{ name: 'enum', removedValues: ['top'] }] },
    ] as const) {
      const measured = score(diagnostics, [wrong]);
      expect(measured).toEqual({ truePositives: 0, extras: 1, misses: 1 });
      expect(rates(measured)).toEqual({ precision: 0, recall: 0 });
    }
  });

  it('credits a duplicated finding only once', () => {
    const { before, after, expected } = substitution;
    const { diagnostics } = compareOpenApiRequestMapValues(before, after);
    expect(score([...diagnostics, ...diagnostics], expected.diagnostics)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
    });
  });
});

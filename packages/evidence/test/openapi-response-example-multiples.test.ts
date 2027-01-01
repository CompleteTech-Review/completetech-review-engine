import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_MULTIPLES_VERSION,
  compareOpenApiResponseExampleMultiples,
  type MultipleDiagnostic,
} from '../src/openapi-response-example-multiples.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const jsonResponse = (
  properties: Record<string, unknown>,
  options?: {
    example?: unknown;
    examples?: Record<string, unknown>;
    extraSchema?: Record<string, unknown>;
  },
) => ({
  description: 'Response',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        properties,
        ...(options?.extraSchema ?? {}),
      },
      ...(options?.example !== undefined ? { example: options.example } : {}),
      ...(options?.examples !== undefined ? { examples: options.examples } : {}),
    },
  },
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExampleMultiples(before, after);

const inconclusive = (reason: string) => ({
  validatorVersion: OPENAPI_RESPONSE_EXAMPLE_MULTIPLES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive', reason }],
});

type CorpusCase = {
  id: string;
  head: 'seeded' | 'clean' | 'uncertain';
  labels: {
    operation: { path: string; method: string };
    property: string;
    kind: 'defect' | 'clean' | 'uncertain';
  };
  before: unknown;
  after: unknown;
  expectedStatus: 'complete' | 'inconclusive';
  expected: readonly MultipleDiagnostic[];
};

type Corpus = {
  version: number;
  externalFloorStatus: string;
  notes: string;
  cases: readonly CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/openapi-response-example-multiples-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function diagnosticKey(d: MultipleDiagnostic): string {
  return JSON.stringify(d);
}

describe('offline OpenAPI response example multiples', () => {
  it('reports a violation when divisor changes while numeric range stays unchanged', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { quantity: { type: 'integer', minimum: 0, maximum: 100, multipleOf: 5 } },
              { examples: { batch: { value: { quantity: 15 } } } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { quantity: { type: 'integer', minimum: 0, maximum: 100, multipleOf: 10 } },
              { examples: { batch: { value: { quantity: 15 } } } },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_MULTIPLES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-example-multiple',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleSource: 'examples',
          exampleName: 'batch',
          property: 'quantity',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('supports zero and negative example values accurately', () => {
    const before = doc({
      '/ledger': {
        get: {
          responses: {
            '200': jsonResponse(
              { delta: { type: 'integer', multipleOf: 2 } },
              {
                examples: {
                  zero: { value: { delta: 0 } },
                  exactNeg: { value: { delta: -12 } },
                  badNeg: { value: { delta: -10 } },
                },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/ledger': {
        get: {
          responses: {
            '200': jsonResponse(
              { delta: { type: 'integer', multipleOf: 4 } },
              {
                examples: {
                  zero: { value: { delta: 0 } },
                  exactNeg: { value: { delta: -12 } },
                  badNeg: { value: { delta: -10 } },
                },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_MULTIPLES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-example-multiple',
          path: '/ledger',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleSource: 'examples',
          exampleName: 'badNeg',
          property: 'delta',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('checks values near the safe integer limit and rejects unsafe integers as inconclusive', () => {
    const before = doc({
      '/counters': {
        get: {
          responses: {
            '200': jsonResponse(
              { ticks: { type: 'integer', multipleOf: 1 } },
              {
                examples: {
                  maxOdd: { value: { ticks: Number.MAX_SAFE_INTEGER } },
                  maxEven: { value: { ticks: Number.MAX_SAFE_INTEGER - 1 } },
                  minOdd: { value: { ticks: Number.MIN_SAFE_INTEGER } },
                  minEven: { value: { ticks: Number.MIN_SAFE_INTEGER + 1 } },
                },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/counters': {
        get: {
          responses: {
            '200': jsonResponse(
              { ticks: { type: 'integer', multipleOf: 2 } },
              {
                examples: {
                  maxOdd: { value: { ticks: Number.MAX_SAFE_INTEGER } },
                  maxEven: { value: { ticks: Number.MAX_SAFE_INTEGER - 1 } },
                  minOdd: { value: { ticks: Number.MIN_SAFE_INTEGER } },
                  minEven: { value: { ticks: Number.MIN_SAFE_INTEGER + 1 } },
                },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-multiple',
        path: '/counters',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleSource: 'examples',
        exampleName: 'maxOdd',
        property: 'ticks',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-example-multiple',
        path: '/counters',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleSource: 'examples',
        exampleName: 'minOdd',
        property: 'ticks',
        evidenceLevel: 'static_tool',
      },
    ]);

    const unsafeExample = doc({
      '/counters': {
        get: {
          responses: {
            '200': jsonResponse(
              { ticks: { type: 'integer', multipleOf: 2 } },
              { examples: { overflow: { value: { ticks: Number.MAX_SAFE_INTEGER + 1 } } } },
            ),
          },
        },
      },
    });
    expect(compare(unsafeExample, unsafeExample)).toEqual(
      inconclusive('unsupported-integer-range'),
    );
  });

  it('tracks independent response statuses and ignores non-2xx statuses', () => {
    const before = doc({
      '/jobs': {
        post: {
          responses: {
            '200': jsonResponse(
              { batchSize: { type: 'integer', multipleOf: 2 } },
              { examples: { ok: { value: { batchSize: 6 } } } },
            ),
            '201': jsonResponse(
              { batchSize: { type: 'integer', multipleOf: 2 } },
              { examples: { ok: { value: { batchSize: 6 } } } },
            ),
            '400': {
              description: 'Bad Request',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
            },
          },
        },
      },
    });
    const after = doc({
      '/jobs': {
        post: {
          responses: {
            '200': jsonResponse(
              { batchSize: { type: 'integer', multipleOf: 4 } },
              { examples: { ok: { value: { batchSize: 6 } } } },
            ),
            '201': jsonResponse(
              { batchSize: { type: 'integer', multipleOf: 2 } },
              { examples: { ok: { value: { batchSize: 6 } } } },
            ),
            '400': {
              description: 'Bad Request',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
            },
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-multiple',
        path: '/jobs',
        method: 'post',
        status: '200',
        mediaType: 'application/json',
        exampleSource: 'examples',
        exampleName: 'ok',
        property: 'batchSize',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports singular example source and treats ambiguous sources as inconclusive', () => {
    const before = doc({
      '/packages': {
        get: {
          responses: {
            '200': jsonResponse(
              { units: { type: 'integer', multipleOf: 3 } },
              { example: { units: 9, secretBody: 'do-not-leak' } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/packages': {
        get: {
          responses: {
            '200': jsonResponse(
              { units: { type: 'integer', multipleOf: 6 } },
              { example: { units: 9, secretBody: 'do-not-leak-2' } },
            ),
          },
        },
      },
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_MULTIPLES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-example-multiple',
          path: '/packages',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleSource: 'example',
          exampleName: null,
          property: 'units',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('do-not-leak');

    const ambiguous = doc({
      '/packages': {
        get: {
          responses: {
            '200': jsonResponse(
              { units: { type: 'integer', multipleOf: 3 } },
              { example: { units: 9 }, examples: { named: { value: { units: 9 } } } },
            ),
          },
        },
      },
    });
    expect(compare(before, ambiguous)).toEqual(inconclusive('ambiguous-example-source'));
    expect(compare(ambiguous, before)).toEqual(inconclusive('ambiguous-example-source'));
  });

  it('keeps example bodies, summaries, descriptions and divisor values out of diagnostics', () => {
    const before = doc({
      '/secrets': {
        get: {
          responses: {
            '200': jsonResponse(
              { tokenCount: { type: 'integer', multipleOf: 13 } },
              {
                examples: {
                  main: {
                    summary: 'private summary',
                    description: 'private description',
                    value: { tokenCount: 26, payload: 'private payload' },
                  },
                },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/secrets': {
        get: {
          responses: {
            '200': jsonResponse(
              { tokenCount: { type: 'integer', multipleOf: 17 } },
              {
                examples: {
                  main: {
                    summary: 'private summary 2',
                    description: 'private description 2',
                    value: { tokenCount: 26, payload: 'private payload 2' },
                  },
                },
              },
            ),
          },
        },
      },
    });

    const serialized = JSON.stringify(compare(before, after));
    for (const forbidden of [
      'private summary',
      'private description',
      'private payload',
      '17',
      '26',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('does not coerce strings or reinterpret request constraints', () => {
    const before = doc({
      '/quota': {
        get: {
          responses: {
            '200': jsonResponse(
              { limit: { type: 'integer', multipleOf: 5 } },
              { examples: { sample: { value: { limit: 10 } } } },
            ),
          },
        },
      },
    });
    const afterString = doc({
      '/quota': {
        get: {
          responses: {
            '200': jsonResponse(
              { limit: { type: 'integer', multipleOf: 5 } },
              { examples: { sample: { value: { limit: '10' } } } },
            ),
          },
        },
      },
    });

    expect(compare(before, afterString).diagnostics).toEqual([
      {
        code: 'invalid-response-example-multiple',
        path: '/quota',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleSource: 'examples',
        exampleName: 'sample',
        property: 'limit',
        evidenceLevel: 'static_tool',
      },
    ]);

    const withRequestBody = doc({
      '/quota': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { limit: { type: 'integer', multipleOf: 5 } },
                },
              },
            },
          },
          responses: {
            '200': jsonResponse(
              { limit: { type: 'integer', multipleOf: 5 } },
              { examples: { sample: { value: { limit: 10 } } } },
            ),
          },
        },
      },
    });
    expect(compare(withRequestBody, withRequestBody)).toEqual(
      inconclusive('incomplete-observation'),
    );
  });

  it('distinguishes unsupported fractions, references, composition and invalid divisors', () => {
    const valid = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { count: { type: 'integer', multipleOf: 2 } },
              { examples: { sample: { value: { count: 4 } } } },
            ),
          },
        },
      },
    });

    const cases: Array<[unknown, string]> = [
      [
        doc({
          '/a': {
            get: {
              responses: {
                '200': jsonResponse(
                  { count: { type: 'integer', multipleOf: 0.5 } },
                  { examples: { sample: { value: { count: 4 } } } },
                ),
              },
            },
          },
        }),
        'unsupported-fraction',
      ],
      [
        doc({
          '/a': {
            get: {
              responses: {
                '200': jsonResponse(
                  { count: { type: 'integer', multipleOf: 2 } },
                  { examples: { sample: { value: { count: 4.5 } } } },
                ),
              },
            },
          },
        }),
        'unsupported-fraction',
      ],
      [
        doc({
          '/a': {
            get: {
              responses: {
                '200': jsonResponse(
                  { count: { type: 'integer', multipleOf: 0 } },
                  { examples: { sample: { value: { count: 4 } } } },
                ),
              },
            },
          },
        }),
        'unsupported-divisor',
      ],
      [
        doc({
          '/a': {
            get: {
              responses: {
                '200': jsonResponse(
                  { count: { type: 'integer', multipleOf: -2 } },
                  { examples: { sample: { value: { count: 4 } } } },
                ),
              },
            },
          },
        }),
        'unsupported-divisor',
      ],
      [
        doc({
          '/a': {
            get: {
              responses: {
                '200': jsonResponse(
                  { count: { $ref: '#/components/schemas/Count' } },
                  { examples: { sample: { value: { count: 4 } } } },
                ),
              },
            },
          },
        }),
        'unsupported-reference',
      ],
      [
        doc({
          '/a': {
            get: {
              responses: {
                '200': jsonResponse(
                  { count: { anyOf: [{ type: 'integer', multipleOf: 2 }] } },
                  { examples: { sample: { value: { count: 4 } } } },
                ),
              },
            },
          },
        }),
        'unsupported-composition',
      ],
      [
        doc({
          '/a': {
            get: {
              responses: {
                '200': jsonResponse(
                  { count: { type: 'integer', multipleOf: 2 } },
                  { examples: { sample: { value: { count: 4 } } }, extraSchema: { allOf: [] } },
                ),
              },
            },
          },
        }),
        'unsupported-composition',
      ],
      [
        doc({
          '/a': {
            get: {
              responses: {
                '200': jsonResponse(
                  { count: { type: 'number', multipleOf: 2 } },
                  { examples: { sample: { value: { count: 4 } } } },
                ),
              },
            },
          },
        }),
        'unsupported-schema',
      ],
    ];

    for (const [candidate, reason] of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive(reason));
      expect(compare(candidate, valid)).toEqual(inconclusive(reason));
    }
  });

  it('skips external examples and example $refs without resolving URLs', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { quantity: { type: 'integer', multipleOf: 5 } },
              {
                examples: {
                  inline: { value: { quantity: 15 } },
                  external: { externalValue: 'https://example.invalid/order.json' },
                  referenced: { $ref: '#/components/examples/Order' },
                },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { quantity: { type: 'integer', multipleOf: 10 } },
              {
                examples: {
                  inline: { value: { quantity: 15 } },
                  external: { externalValue: 'https://example.invalid/order-v2.json' },
                  referenced: { $ref: '#/components/examples/OrderV2' },
                },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-multiple',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleSource: 'examples',
        exampleName: 'inline',
        property: 'quantity',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('bounds decoded inputs and produces deterministic output without mutating inputs', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const tooLong = 'x'.repeat(513);
    expect(() =>
      compare(
        doc({
          '/a': {
            get: {
              responses: {
                '200': jsonResponse({ s: { type: 'string' } }, { example: { s: tooLong } }),
              },
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const before = doc({
      '/z': {
        get: {
          responses: {
            '200': jsonResponse(
              { b: { type: 'integer', multipleOf: 2 }, a: { type: 'integer', multipleOf: 2 } },
              {
                examples: {
                  two: { value: { b: 6, a: 6 } },
                  one: { value: { b: 8, a: 8 } },
                },
              },
            ),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { s: { type: 'integer', multipleOf: 3 } },
              { examples: { sample: { value: { s: 9 } } } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { s: { type: 'integer', multipleOf: 6 } },
              { examples: { sample: { value: { s: 9 } } } },
            ),
          },
        },
      },
      '/z': {
        get: {
          responses: {
            '200': jsonResponse(
              { a: { type: 'integer', multipleOf: 4 }, b: { type: 'integer', multipleOf: 4 } },
              {
                examples: {
                  one: { value: { a: 8, b: 8 } },
                  two: { value: { a: 6, b: 6 } },
                },
              },
            ),
          },
        },
      },
    });

    const snapshot = structuredClone(before);
    const result = compare(before, after);
    expect(before).toEqual(snapshot);
    expect(result.diagnostics).toMatchObject([
      { path: '/a', status: '200', exampleName: 'sample', property: 's' },
      { path: '/z', status: '200', exampleName: 'two', property: 'a' },
      { path: '/z', status: '200', exampleName: 'two', property: 'b' },
    ]);
  });

  it('scores local precision and recall from the fixture corpus and tracks uncertainty separately', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.externalFloorStatus).toBe('open');

    let tp = 0;
    let fp = 0;
    let fn = 0;
    let uncertaintyTotal = 0;
    let uncertaintyMatched = 0;

    for (const item of corpus.cases) {
      const actual = compare(item.before, item.after);
      expect(actual.status, item.id).toBe(item.expectedStatus);

      if (item.head === 'uncertain') {
        uncertaintyTotal += 1;
        if (
          actual.status === 'inconclusive' &&
          JSON.stringify(actual.diagnostics) === JSON.stringify(item.expected)
        ) {
          uncertaintyMatched += 1;
        }
        continue;
      }

      const expectedKeys = new Set(item.expected.map(diagnosticKey));
      const actualKeys = new Set(actual.diagnostics.map(diagnosticKey));

      for (const key of actualKeys) {
        if (expectedKeys.has(key)) tp += 1;
        else fp += 1;
      }
      for (const key of expectedKeys) {
        if (!actualKeys.has(key)) fn += 1;
      }

      expect(actual.diagnostics, item.id).toEqual(item.expected);
    }

    const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
    const recall = tp + fn === 0 ? 1 : tp / (tp + fn);

    expect(tp).toBeGreaterThan(0);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
    expect(uncertaintyTotal).toBeGreaterThan(0);
    expect(uncertaintyMatched).toBe(uncertaintyTotal);
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_STATUS_SHADOW_VERSION,
  compareOpenApiResponseStatusShadow,
  type OpenApiResponseStatusShadowDiagnostic,
} from '../src/openapi-response-status-shadow.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const response = (types?: Record<string, unknown>, description = 'OK') =>
  types === undefined ? { description } : { description, content: types };
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseStatusShadow(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_STATUS_SHADOW_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

type ShadowDiagnostic = Extract<
  OpenApiResponseStatusShadowDiagnostic,
  { code: 'shadowed-response-media-type' }
>;

type CorpusCase = {
  id: string;
  kind: 'defect' | 'clean' | 'unknown';
  before: unknown;
  after: unknown;
  expected: {
    status: 'complete' | 'inconclusive';
    diagnostics: OpenApiResponseStatusShadowDiagnostic[];
  };
};

type Corpus = {
  version: number;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/openapi-response-status-shadow-v1/corpus.json',
    import.meta.url,
  ),
);

const requiredCaseIds = [
  'seeded-201-overrides-2xx',
  'seeded-2xx-shadows-default-with-explicit-200',
  'seeded-2xx-shadows-default-splits-around-explicit-204',
  'clean-201-overrides-2xx-with-equivalent-media',
  'clean-unaffected-explicit-200-and-4xx',
  'clean-corrected-201-restores-media',
  'unknown-unsupported-response-ref',
  'unknown-incomplete-contract-missing-responses',
];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function witnessKey(caseId: string, diagnostic: ShadowDiagnostic): string {
  return JSON.stringify([
    caseId,
    diagnostic.code,
    diagnostic.path,
    diagnostic.method,
    diagnostic.firstStatus,
    diagnostic.lastStatus,
    diagnostic.beforeResponseKey,
    diagnostic.afterResponseKey,
    diagnostic.mediaType,
    diagnostic.evidenceLevel,
  ]);
}

function isShadowDiagnostic(
  diagnostic: OpenApiResponseStatusShadowDiagnostic,
): diagnostic is ShadowDiagnostic {
  return diagnostic.code === 'shadowed-response-media-type';
}

function scoreWitnesses(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives += 1;
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actual.length > 0 ? truePositives / actual.length : null,
    recall: expected.length > 0 ? truePositives / expected.length : null,
  };
}

function evaluateCorpus(cases: readonly CorpusCase[]) {
  if (cases.length === 0) throw new Error('Empty corpus');
  const ids = cases.map(({ id }) => id);
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate corpus case IDs');
  const expectedWitnesses: string[] = [];
  const actualWitnesses: string[] = [];
  let unknownCases = 0;

  for (const item of cases) {
    const result = compare(item.before, item.after);
    expect(result.status, `${item.id}: status`).toBe(item.expected.status);
    if (item.kind === 'unknown') {
      unknownCases += 1;
      expect(result.diagnostics, `${item.id}: inconclusive diagnostics`).toEqual([
        { code: 'inconclusive' },
      ]);
      continue;
    }
    expect(item.expected.status, `${item.id}: determinate expected status`).toBe('complete');
    const expectedShadow = item.expected.diagnostics.filter(isShadowDiagnostic);
    const actualShadow = result.diagnostics.filter(isShadowDiagnostic);
    expect(actualShadow.length, `${item.id}: no inconclusive diagnostic in complete result`).toBe(
      result.diagnostics.length,
    );
    expectedWitnesses.push(...expectedShadow.map((entry) => witnessKey(item.id, entry)));
    actualWitnesses.push(...actualShadow.map((entry) => witnessKey(item.id, entry)));
  }

  return {
    score: scoreWitnesses(expectedWitnesses, actualWitnesses),
    unknownCases,
  };
}

describe('offline OpenAPI response status shadow comparator', () => {
  it('reports media lost when a new 201 overrides a retained 2XX response', () => {
    const before = deepFreeze(
      doc({
        '/orders': {
          post: {
            responses: {
              '2XX': response({ 'application/json': {}, 'text/plain': {} }),
            },
          },
        },
      }),
    );
    const after = deepFreeze(
      doc({
        '/orders': {
          post: {
            responses: {
              '2XX': response({ 'application/json': {}, 'text/plain': {} }),
              '201': response({ 'application/json': {} }, 'Created'),
            },
          },
        },
      }),
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_STATUS_SHADOW_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'shadowed-response-media-type',
          path: '/orders',
          method: 'post',
          firstStatus: '201',
          lastStatus: '201',
          beforeResponseKey: '2XX',
          afterResponseKey: '201',
          mediaType: 'text/plain',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports all lost media when a new 201 omits content while overriding 2XX', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '2XX': response({ 'application/json': {}, 'text/plain': {} }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          responses: {
            '2XX': response({ 'application/json': {}, 'text/plain': {} }),
            '201': response(undefined, 'Created without body'),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'shadowed-response-media-type',
        path: '/orders',
        method: 'post',
        firstStatus: '201',
        lastStatus: '201',
        beforeResponseKey: '2XX',
        afterResponseKey: '201',
        mediaType: 'application/json',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'shadowed-response-media-type',
        path: '/orders',
        method: 'post',
        firstStatus: '201',
        lastStatus: '201',
        beforeResponseKey: '2XX',
        afterResponseKey: '201',
        mediaType: 'text/plain',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('respects exact > 2XX > default precedence when all three layers coexist', () => {
    const before = doc({
      '/layered': {
        post: {
          responses: {
            '200': response({ 'application/json': {} }),
            '2XX': response({ 'application/json': {}, 'text/plain': {} }),
            default: response({ 'application/xml': {} }),
          },
        },
      },
    });
    const after = doc({
      '/layered': {
        post: {
          responses: {
            '200': response({ 'application/json': {} }),
            '201': response({ 'application/json': {} }),
            '2XX': response({ 'application/json': {}, 'text/plain': {} }),
            default: response({ 'application/xml': {} }),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'shadowed-response-media-type',
        path: '/layered',
        method: 'post',
        firstStatus: '201',
        lastStatus: '201',
        beforeResponseKey: '2XX',
        afterResponseKey: '201',
        mediaType: 'text/plain',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('coalesces a new 2XX range shadowing default while leaving an unaffected explicit 200 alone', () => {
    const before = doc(
      {
        '/reports': {
          get: {
            responses: {
              '200': response({ 'application/json': {} }),
              default: response({ 'application/json': {}, 'application/xml': {} }),
            },
          },
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/reports': {
          get: {
            responses: {
              '200': response({ 'application/json': {} }),
              '2XX': response({ 'application/json': {} }),
              default: response({ 'application/json': {}, 'application/xml': {} }),
            },
          },
        },
      },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_STATUS_SHADOW_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'shadowed-response-media-type',
          path: '/reports',
          method: 'get',
          firstStatus: '201',
          lastStatus: '299',
          beforeResponseKey: 'default',
          afterResponseKey: '2XX',
          mediaType: 'application/xml',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('coalesces 200..299 when no explicit 2xx exists and splits around unaffected or distinct codes', () => {
    const fullBefore = doc({
      '/all': {
        get: { responses: { default: response({ 'application/json': {}, 'text/plain': {} }) } },
      },
    });
    const fullAfter = doc({
      '/all': {
        get: {
          responses: {
            '2XX': response({ 'application/json': {} }),
            default: response({ 'application/json': {}, 'text/plain': {} }),
          },
        },
      },
    });
    expect(compare(fullBefore, fullAfter).diagnostics).toEqual([
      {
        code: 'shadowed-response-media-type',
        path: '/all',
        method: 'get',
        firstStatus: '200',
        lastStatus: '299',
        beforeResponseKey: 'default',
        afterResponseKey: '2XX',
        mediaType: 'text/plain',
        evidenceLevel: 'static_tool',
      },
    ]);

    const splitBefore = doc({
      '/split': {
        put: {
          responses: {
            '202': response({ 'application/json': {} }),
            '204': response(undefined, 'No Content'),
            default: response({ 'application/json': {}, 'text/plain': {} }),
          },
        },
      },
    });
    const splitAfter = doc({
      '/split': {
        put: {
          responses: {
            '202': response({ 'application/json': {} }),
            '204': response(undefined, 'No Content'),
            '205': response({ 'application/json': {} }),
            '2XX': response({ 'application/json': {} }),
            default: response({ 'application/json': {}, 'text/plain': {} }),
          },
        },
      },
    });
    expect(compare(splitBefore, splitAfter).diagnostics).toEqual([
      {
        code: 'shadowed-response-media-type',
        path: '/split',
        method: 'put',
        firstStatus: '200',
        lastStatus: '201',
        beforeResponseKey: 'default',
        afterResponseKey: '2XX',
        mediaType: 'text/plain',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'shadowed-response-media-type',
        path: '/split',
        method: 'put',
        firstStatus: '203',
        lastStatus: '203',
        beforeResponseKey: 'default',
        afterResponseKey: '2XX',
        mediaType: 'text/plain',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'shadowed-response-media-type',
        path: '/split',
        method: 'put',
        firstStatus: '205',
        lastStatus: '205',
        beforeResponseKey: 'default',
        afterResponseKey: '205',
        mediaType: 'text/plain',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'shadowed-response-media-type',
        path: '/split',
        method: 'put',
        firstStatus: '206',
        lastStatus: '299',
        beforeResponseKey: 'default',
        afterResponseKey: '2XX',
        mediaType: 'text/plain',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats equivalent or superset media as clean without schema compatibility guesses', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '2XX': response({
              'Application/JSON': { schema: { type: 'string' } },
              'text/plain': {},
            }),
          },
        },
      },
    });
    const after = doc(
      {
        '/orders': {
          post: {
            responses: {
              '2XX': response({
                'Application/JSON': { schema: { type: 'string' } },
                'text/plain': {},
              }),
              '201': response({
                'application/json': { schema: { type: 'integer' } },
                'TEXT/PLAIN': {},
                'application/xml': {},
              }),
            },
          },
        },
      },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_STATUS_SHADOW_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('does not duplicate direct same-key edits, removed operations, fallbacks, or non-success ranges', () => {
    const before = doc({
      '/gone': {
        get: { responses: { '2XX': response({ 'text/plain': {} }) } },
      },
      '/direct': {
        get: {
          responses: {
            '200': response({ 'application/json': {}, 'text/plain': {} }),
            '201': response({ 'application/json': {}, 'text/plain': {} }),
            '2XX': response({ 'application/json': {} }),
            default: response({ 'application/json': {}, 'text/plain': {} }),
          },
        },
      },
    });
    const after = doc({
      '/direct': {
        get: {
          responses: {
            '200': response({ 'application/json': {} }),
            '2XX': response({ 'application/json': {} }),
            '4XX': response({ 'application/problem+json': {} }),
            default: response({ 'application/json': {}, 'text/plain': {} }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_STATUS_SHADOW_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('is deterministic across reordered paths, methods, responses and media maps', () => {
    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            default: response({ 'text/plain': {}, 'application/xml': {}, 'application/json': {} }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '2XX': response({ 'text/html': {}, 'application/json': {} }),
          },
        },
      },
    });
    const beforeB = doc({
      '/a': {
        get: {
          responses: {
            '2XX': response({ 'application/json': {}, 'text/html': {} }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            default: response({ 'application/json': {}, 'application/xml': {}, 'text/plain': {} }),
          },
        },
      },
    });
    const after = doc({
      '/z': {
        post: {
          responses: {
            '201': response({ 'application/json': {} }),
            default: response({ 'application/json': {}, 'application/xml': {}, 'text/plain': {} }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '201': response({ 'application/json': {} }),
            '2XX': response({ 'application/json': {}, 'text/html': {} }),
          },
        },
      },
    });
    expect(compare(beforeA, after)).toEqual(compare(beforeB, after));
    expect(compare(beforeA, after).diagnostics).toMatchObject([
      { path: '/a', firstStatus: '201', mediaType: 'text/html' },
      { path: '/z', firstStatus: '201', mediaType: 'application/xml' },
      { path: '/z', firstStatus: '201', mediaType: 'text/plain' },
    ]);
  });

  it('returns inconclusive for unsupported references, OpenAPI versions, and incomplete contracts', () => {
    const valid = doc({
      '/orders': {
        post: {
          responses: {
            '2XX': response({ 'application/json': {}, 'text/plain': {} }),
          },
        },
      },
    });

    for (const candidate of [
      null,
      {},
      { openapi: '3.0.3' },
      { paths: {} },
      doc({}, '2.0'),
      doc({}, '3.2.0'),
      doc({}, '3.0'),
      { openapi: '3.0.3', paths: {}, components: { responses: {} } },
      doc({ '/orders': { $ref: '#/components/pathItems/Orders' } }),
      doc({ '/orders': { post: {} } }),
      doc({ '/orders': { post: { responses: {} } } }),
      doc({ '/orders': { post: { responses: { $ref: '#/components/responses/All' } } } }),
      doc({
        '/orders': {
          post: {
            responses: {
              '2XX': response({ 'application/json': {} }),
              '201': { $ref: '#/components/responses/Created' },
            },
          },
        },
      }),
      doc({
        '/orders': {
          post: { responses: { default: { $ref: '#/components/responses/Default' } } },
        },
      }),
      doc({
        '/orders': {
          post: {
            responses: {
              '201': { description: 'Created', content: { 'application/json': { $ref: '#/x' } } },
            },
          },
        },
      }),
      doc({ '/orders': { post: { responses: { '2xx': response({ 'application/json': {} }) } } } }),
      doc({
        '/orders': {
          post: { responses: { '200': response({ 'application/*': {} }) } },
        },
      }),
      doc({
        '/orders': {
          post: { responses: { '200': response({ 'application/json; charset=utf-8': {} }) } },
        },
      }),
      doc({
        '/orders': {
          post: {
            responses: {
              '200': response({ 'application/json': {}, 'APPLICATION/JSON': {} }),
            },
          },
        },
      }),
      doc({
        '/orders': {
          post: { responses: { '200': { description: 'OK', content: null } } },
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('bounds decoded inputs and never echoes unsupported fields or examples', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 13; i += 1) deep = { child: deep };
    expect(() => compare(deep, doc({}))).toThrow('invalid or oversized input');

    const tooWide = Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`/p${i}`, {}]));
    expect(() => compare(doc(tooWide), doc({}))).toThrow('invalid or oversized input');

    const tooLongString = 'a'.repeat(513);
    expect(() => compare(doc({ [`/${tooLongString}`]: {} }), doc({}))).toThrow(
      'invalid or oversized input',
    );

    // Non-JSON primitives, sparse arrays, non-plain objects, and node-count ceiling
    expect(() => compare(undefined, doc({}))).toThrow('invalid or oversized input');
    expect(() => compare(Number.NaN, doc({}))).toThrow('invalid or oversized input');
    expect(() => compare(Number.POSITIVE_INFINITY, doc({}))).toThrow('invalid or oversized input');
    expect(() => compare(new Date(), doc({}))).toThrow('invalid or oversized input');
    const sparse: unknown[] = [];
    sparse[2] = 'gap';
    expect(() => compare(sparse, doc({}))).toThrow('invalid or oversized input');
    const sharedLeaf = Array.from({ length: 100 }, (_, i) => i);
    const oversizedNodes = Array.from({ length: 210 }, () => sharedLeaf);
    expect(() => compare(oversizedNodes, doc({}))).toThrow('invalid or oversized input');

    const secretBefore = doc({
      '/orders': {
        post: {
          responses: {
            '2XX': response({
              'text/plain': { example: 'private-secret-example' },
              'application/json': {},
            }),
          },
        },
      },
    });
    const secretAfter = doc({
      '/orders': {
        post: {
          responses: {
            '2XX': response({
              'text/plain': { example: 'private-secret-example' },
              'application/json': {},
            }),
            '201': response({ 'application/json': {} }),
          },
        },
      },
    });
    const completeJson = JSON.stringify(compare(secretBefore, secretAfter));
    expect(completeJson).not.toContain('private-secret-example');

    const unsupportedJson = JSON.stringify(
      compare(secretBefore, {
        openapi: '3.0.3',
        paths: {},
        secretExtension: 'never-echo-this',
      }),
    );
    expect(unsupportedJson).not.toContain('never-echo-this');
  });
});

describe('openapi-response-status-shadow-v1 local corpus replay', () => {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

  it('replays independent clean, defect, and unknown labels with exact witness precision and recall', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());

    const evaluated = evaluateCorpus(corpus.cases);
    expect(evaluated.score).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(evaluated.unknownCases).toBe(2);
    console.info('openapi-response-status-shadow-v1 local replay', {
      cases: corpus.cases.length,
      unknownCases: evaluated.unknownCases,
      ...evaluated.score,
    });
  });

  it('penalizes an exact-witness mismatch as one false positive and one miss', () => {
    for (const mutate of [
      (label: ShadowDiagnostic) => {
        label.firstStatus = '200';
      },
      (label: ShadowDiagnostic) => {
        label.lastStatus = '298';
      },
      (label: ShadowDiagnostic) => {
        label.beforeResponseKey = '2XX';
      },
      (label: ShadowDiagnostic) => {
        label.afterResponseKey = '201';
      },
      (label: ShadowDiagnostic) => {
        label.mediaType = 'text/plain';
      },
    ]) {
      const mutated = structuredClone(corpus.cases);
      const target = mutated.find(
        ({ id }) => id === 'seeded-2xx-shadows-default-with-explicit-200',
      )!;
      mutate(target.expected.diagnostics[0] as ShadowDiagnostic);
      expect(evaluateCorpus(mutated).score).toEqual({
        truePositives: 3,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 0.75,
        recall: 0.75,
      });
    }
  });
});

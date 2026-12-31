import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_PATTERN_LOSS_VERSION,
  compareOpenApiResponsePatternLoss,
} from '../src/openapi-response-pattern-loss.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const jsonResponse = (
  properties: Record<string, unknown>,
  extra?: Record<string, unknown>,
  mediaType = 'application/json',
) => ({
  description: 'Response',
  content: {
    [mediaType]: {
      schema: {
        type: 'object',
        properties,
        ...extra,
      },
    },
  },
});
const str = (pattern?: unknown, nullable?: unknown) => {
  const schema: Record<string, unknown> = { type: 'string' };
  if (pattern !== undefined) schema.pattern = pattern;
  if (nullable !== undefined) schema.nullable = nullable;
  return schema;
};
const prim = (type: 'number' | 'integer' | 'boolean', nullable?: boolean) =>
  nullable === undefined ? { type } : { type, nullable };

const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponsePatternLoss(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_PATTERN_LOSS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response pattern loss', () => {
  it('reports removal of an explicit pattern on retained string properties', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              code: str('^[A-Z]{3}-[0-9]{4}$'),
              id: str('^[0-9a-f-]+$', false),
              note: str('^.{1,20}$', true),
            }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              code: str(),
              id: str(undefined, true),
              note: str(undefined, true),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_PATTERN_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-response-pattern',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'code',
          beforePattern: '^[A-Z]{3}-[0-9]{4}$',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-response-pattern',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'id',
          beforePattern: '^[0-9a-f-]+$',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-response-pattern',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'note',
          beforePattern: '^.{1,20}$',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('keeps changed pattern text distinct from removal and never executes expressions', () => {
    // Both a potentially catastrophic ReDoS pattern and a syntactically invalid regex
    // must be compared purely as opaque strings without compiling or executing them.
    const catastrophic = '(a+)+$';
    const invalidRegex = '[unclosed(';
    const before = doc({
      '/tokens': {
        post: {
          responses: {
            '201': jsonResponse({
              evil: str(catastrophic),
              broken: str(invalidRegex),
              same: str('^[a-z]+$'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/tokens': {
        post: {
          responses: {
            '201': jsonResponse({
              evil: str('^[a-z]+$'),
              broken: str('^[0-9]+$'),
              same: str('^[a-z]+$'),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_PATTERN_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-response-pattern',
          path: '/tokens',
          method: 'post',
          status: '201',
          mediaType: 'application/json',
          property: 'broken',
          beforePattern: invalidRegex,
          afterPattern: '^[0-9]+$',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-response-pattern',
          path: '/tokens',
          method: 'post',
          status: '201',
          mediaType: 'application/json',
          property: 'evil',
          beforePattern: catastrophic,
          afterPattern: '^[a-z]+$',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unchanged patterns, newly added patterns, and unconstrained properties', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              same: str('^ok$'),
              addedPattern: str(),
              noPattern: str(),
              count: prim('integer'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              same: str('^ok$'),
              addedPattern: str('^[0-9]+$'),
              noPattern: str(),
              count: prim('integer', true),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_PATTERN_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores removed properties, added properties, and type substitutions', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              removed: str('^[a-z]+$'),
              retypedToInt: str('^[0-9]+$'),
              retypedFromInt: prim('integer'),
              retainedLost: str('^[A-Z]+$'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              added: str(),
              retypedToInt: prim('integer'),
              retypedFromInt: str(),
              retainedLost: str(),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_PATTERN_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-response-pattern',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'retainedLost',
          beforePattern: '^[A-Z]+$',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not cross-compare across path, method, status, or media type', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({ code: str('^[A-Z]+$') }, undefined, 'application/json'),
            '400': jsonResponse({ error: str('^[a-z_]+$') }, undefined, 'application/json'),
          },
        },
      },
    });
    const after = doc({
      '/orders-v2': {
        get: {
          responses: {
            '200': jsonResponse({ code: str() }, undefined, 'application/json'),
          },
        },
      },
      '/orders': {
        post: {
          responses: {
            '200': jsonResponse({ code: str() }, undefined, 'application/json'),
          },
        },
        get: {
          responses: {
            '201': jsonResponse({ code: str() }, undefined, 'application/json'),
            '200': jsonResponse({ code: str() }, undefined, 'application/problem+json'),
            '400': jsonResponse({ error: str() }, undefined, 'application/json'),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_PATTERN_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('matches +json media types case-insensitively and rejects duplicate spellings', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'Application/JSON': {
                  schema: { type: 'object', properties: { kind: str('^[a-z]+$') } },
                },
                'Application/VND.api+JSON': {
                  schema: { type: 'object', properties: { detail: str('^v[0-9]+$') } },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { kind: str() } },
                },
                'application/vnd.api+json': {
                  schema: { type: 'object', properties: { detail: str('^v[0-9]+-[a-z]+$') } },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_PATTERN_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-response-pattern',
          path: '/a',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'kind',
          beforePattern: '^[a-z]+$',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-response-pattern',
          path: '/a',
          method: 'get',
          status: '200',
          mediaType: 'application/vnd.api+json',
          property: 'detail',
          beforePattern: '^v[0-9]+$',
          afterPattern: '^v[0-9]+-[a-z]+$',
          evidenceLevel: 'static_tool',
        },
      ],
    });

    const duplicate = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { kind: str('^[a-z]+$') } },
                },
                'APPLICATION/JSON': {
                  schema: { type: 'object', properties: { kind: str('^[a-z]+$') } },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(duplicate, after)).toEqual(inconclusive);
    expect(compare(after, duplicate)).toEqual(inconclusive);
  });

  it('produces deterministic output across reordered input and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            '201': jsonResponse({ b: str('^b$'), a: str('^a$') }),
            '200': jsonResponse({ x: str('^x$') }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ state: str('^open$') }),
          },
        },
      },
    });
    const beforeB = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ state: str('^open$') }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '200': jsonResponse({ x: str('^x$') }),
            '201': jsonResponse({ a: str('^a$'), b: str('^b$') }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ state: str() }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '200': jsonResponse({ x: str('^x2$') }),
            '201': jsonResponse({ b: str(), a: str('^a2$') }),
          },
        },
      },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(beforeA).toEqual(snapshot);
    expect(resultA.diagnostics).toEqual([
      {
        code: 'removed-response-pattern',
        path: '/a',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        property: 'state',
        beforePattern: '^open$',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-response-pattern',
        path: '/z',
        method: 'post',
        status: '200',
        mediaType: 'application/json',
        property: 'x',
        beforePattern: '^x$',
        afterPattern: '^x2$',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-response-pattern',
        path: '/z',
        method: 'post',
        status: '201',
        mediaType: 'application/json',
        property: 'a',
        beforePattern: '^a$',
        afterPattern: '^a2$',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-response-pattern',
        path: '/z',
        method: 'post',
        status: '201',
        mediaType: 'application/json',
        property: 'b',
        beforePattern: '^b$',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive for unsupported composition, refs, OpenAPI 3.1, and malformed shapes', () => {
    const valid = doc({
      '/a': { get: { responses: { '200': jsonResponse({ s: str('^a$') }) } } },
    });
    for (const candidate of [
      // OpenAPI 3.1
      doc({ '/a': { get: { responses: { '200': jsonResponse({ s: str('^a$') }) } } } }, '3.1.0'),
      // Duplicate required items
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ s: str('^a$') }, { required: ['s', 's'] }),
            },
          },
        },
      }),
      // $ref at response, schema, and property levels
      doc({ '/a': { get: { responses: { '200': { $ref: '#/components/responses/Ok' } } } } }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Body' } } },
              },
            },
          },
        },
      }),
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: { $ref: '#/components/schemas/Str' } }) } },
        },
      }),
      // Composition keywords
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: str('^a$') }, { allOf: [] }) } },
        },
      }),
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: str('^a$') }, { oneOf: [] }) } },
        },
      }),
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: str('^a$') }, { anyOf: [] }) } },
        },
      }),
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: { not: { type: 'string' } } }) } },
        },
      }),
      // Non-string pattern or empty pattern or non-string pattern value
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: { type: 'string', pattern: '' } }) } },
        },
      }),
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: { type: 'string', pattern: 123 } }) } },
        },
      }),
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: { type: 'string', pattern: null } }) } },
        },
      }),
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: { type: 'integer', pattern: '^1$' } }) } },
        },
      }),
      // Array union type, nested object, array, extra keywords
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: { type: ['string', 'null'] } }) } },
        },
      }),
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: { type: 'object', properties: {} } }) } },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: { '200': jsonResponse({ s: { type: 'array', items: { type: 'string' } } }) },
          },
        },
      }),
      doc({
        '/a': {
          get: { responses: { '200': jsonResponse({ s: { type: 'string', format: 'uuid' } }) } },
        },
      }),
      // Malformed status and missing schema
      doc({ '/a': { get: { responses: { default: jsonResponse({ s: str('^a$') }) } } } }),
      doc({ '/a': { get: { responses: { '2XX': jsonResponse({ s: str('^a$') }) } } } }),
      doc({
        '/a': {
          get: {
            responses: { '200': { description: 'OK', content: { 'application/json': {} } } },
          },
        },
      }),
      // Request body is left outside this comparator's supported subset
      doc({
        '/a': {
          post: {
            requestBody: { content: { 'application/json': {} } },
            responses: { '200': jsonResponse({ s: str('^a$') }) },
          },
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('bounds input size, string length, depth, and cycles, and does not echo examples or descriptions', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const tooLongPattern = `^${'a'.repeat(511)}$`;
    expect(() =>
      compare(
        doc({
          '/a': { get: { responses: { '200': jsonResponse({ s: str(tooLongPattern) }) } } },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const tooManyKeys: Record<string, unknown> = {};
    for (let i = 0; i <= 1000; i++) tooManyKeys[`k${i}`] = str('^a$');
    expect(() =>
      compare(
        doc({
          '/a': { get: { responses: { '200': jsonResponse(tooManyKeys) } } },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const tooDeep: unknown = {
      a: { b: { c: { d: { e: { f: { g: { h: { i: { j: { k: { l: { m: 1 } } } } } } } } } } } },
    };
    expect(() => compare(tooDeep, doc({}))).toThrow('invalid or oversized input');

    const result = compare(
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'private desc',
                content: {
                  'application/json': {
                    example: 'private sample',
                    schema: { type: 'object', properties: { s: str('^ok$') } },
                  },
                },
              },
            },
          },
        },
      }),
      doc({
        '/a': { get: { responses: { '200': jsonResponse({ s: str() }) } } },
      }),
    );
    expect(JSON.stringify(result)).not.toContain('private desc');
    expect(JSON.stringify(result)).not.toContain('private sample');
  });

  it('bounds output by returning inconclusive when diagnostics exceed the output cap', () => {
    const beforePaths: Record<string, unknown> = {};
    const afterPaths: Record<string, unknown> = {};
    // 2 paths * 501 properties = 1002 removed-pattern diagnostics (> 1000 cap).
    for (let p = 0; p < 2; p++) {
      const beforeProps: Record<string, unknown> = {};
      const afterProps: Record<string, unknown> = {};
      for (let i = 0; i < 501; i++) {
        beforeProps[`p${i}`] = str('^a$');
        afterProps[`p${i}`] = str();
      }
      beforePaths[`/p${p}`] = { get: { responses: { '200': jsonResponse(beforeProps) } } };
      afterPaths[`/p${p}`] = { get: { responses: { '200': jsonResponse(afterProps) } } };
    }
    expect(compare(doc(beforePaths), doc(afterPaths))).toEqual(inconclusive);
  });

  it('ignores non-JSON media types and responses without content', () => {
    const before = doc({
      '/items': {
        delete: {
          responses: {
            '204': { description: 'No content' },
            '200': {
              description: 'OK',
              content: { 'text/plain': { schema: { type: 'string', pattern: '^[a-z]+$' } } },
            },
          },
        },
      },
    });
    const after = doc({
      '/items': {
        delete: {
          responses: {
            '204': { description: 'No content' },
            '200': {
              description: 'OK',
              content: { 'text/plain': { schema: { type: 'string' } } },
            },
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_PATTERN_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('accepts required string arrays and boolean additionalProperties on object schemas', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { status: str('^active$') },
              { required: ['status'], additionalProperties: false },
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
              { status: str() },
              { required: ['status'], additionalProperties: false },
            ),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'removed-response-pattern',
        path: '/a',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        property: 'status',
        beforePattern: '^active$',
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});

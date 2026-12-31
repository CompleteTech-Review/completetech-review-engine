import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_HEADER_BOUNDS_VERSION,
  compareOpenApiResponseHeaderBounds,
} from '../src/openapi-response-header-bounds.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', info: { title: 'API', version: '1' }, paths });
const schema = (minimum?: unknown, maximum?: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'integer',
  ...(minimum !== undefined ? { minimum } : {}),
  ...(maximum !== undefined ? { maximum } : {}),
  ...extra,
});
const headers = (value: unknown) => ({
  '/items': { get: { responses: { '200': { description: 'OK', headers: value } } } },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseHeaderBounds(before, after);
const expected = (status: 'complete' | 'inconclusive', diagnostics: unknown[]) => ({
  validatorVersion: OPENAPI_RESPONSE_HEADER_BOUNDS_VERSION,
  status,
  diagnostics,
});
const finding = (side: 'minimum' | 'maximum', previous: number, current: number | null) => ({
  code: 'widened-response-header-bound',
  path: '/items',
  method: 'get',
  status: '200',
  header: 'count',
  side,
  previous,
  current,
  evidenceLevel: 'static_tool',
});

describe('offline OpenAPI response header integer bound widening', () => {
  it('reports a widened lower bound, upper bound, and both sides', () => {
    expect(
      compare(
        doc(headers({ Count: { schema: schema(1, 10) } })),
        doc(headers({ count: { schema: schema(0, 10) } })),
      ),
    ).toEqual(expected('complete', [finding('minimum', 1, 0)]));
    expect(
      compare(
        doc(headers({ Count: { schema: schema(1, 10) } })),
        doc(headers({ Count: { schema: schema(1, 11) } })),
      ),
    ).toEqual(expected('complete', [finding('maximum', 10, 11)]));
    expect(
      compare(
        doc(headers({ Count: { schema: schema(1, 10) } })),
        doc(headers({ Count: { schema: schema(0, 11) } })),
      ),
    ).toEqual(expected('complete', [finding('minimum', 1, 0), finding('maximum', 10, 11)]));
  });

  it('reports removal of either bound and ignores narrowed or unchanged ranges', () => {
    expect(
      compare(
        doc(headers({ Count: { schema: schema(1, 10) } })),
        doc(headers({ Count: { schema: schema(undefined, 10) } })),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [finding('minimum', 1, null)] });
    expect(
      compare(
        doc(headers({ Count: { schema: schema(1, 10) } })),
        doc(headers({ Count: { schema: schema(1, undefined) } })),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [finding('maximum', 10, null)] });
    expect(
      compare(
        doc(headers({ Count: { schema: schema(1, 10) } })),
        doc(headers({ Count: { schema: schema(2, 9) } })),
      ),
    ).toEqual(expected('complete', []));
    expect(
      compare(
        doc(headers({ Count: { schema: schema(1, 10) } })),
        doc(headers({ count: { schema: schema(1, 10) } })),
      ),
    ).toEqual(expected('complete', []));
  });

  it('matches only the same operation and explicit success status', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': { headers: { Count: { schema: schema(1, 10) } } },
            '201': { headers: { Count: { schema: schema(1, 10) } } },
          },
        },
        post: { responses: { '200': { headers: { Count: { schema: schema(1, 10) } } } } },
      },
      '/b': { get: { responses: { '200': { headers: { Count: { schema: schema(1, 10) } } } } } },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': { headers: { Count: { schema: schema(0, 10) } } },
            '201': { headers: { Count: { schema: schema(1, 10) } } },
          },
        },
        post: { responses: { '200': { headers: { Count: { schema: schema(0, 10) } } } } },
      },
      '/b': { get: { responses: { '200': { headers: { Count: { schema: schema(0, 10) } } } } } },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        { path: '/a', method: 'get', status: '200' },
        { path: '/a', method: 'post', status: '200' },
        { path: '/b', method: 'get', status: '200' },
      ],
    });
  });

  it('leaves removed headers and inline non-integer schemas outside this comparison', () => {
    expect(compare(doc(headers({ Count: { schema: schema(1, 10) } })), doc(headers({})))).toEqual(
      expected('complete', []),
    );
    expect(
      compare(
        doc(headers({ Count: { schema: { type: 'string' } } })),
        doc(headers({ Count: { schema: { type: 'string' } } })),
      ),
    ).toEqual(expected('complete', []));
  });

  it('makes references, case aliases, invalid bounds and composition inconclusive', () => {
    const invalidPairs = [
      [
        headers({ Count: { schema: { $ref: '#/components/schemas/Count' } } }),
        headers({ Count: { schema: schema(1, 10) } }),
      ],
      [
        headers({ Count: { schema: schema(1, 10) } }),
        headers({ Count: { schema: { ...schema(1, 10), anyOf: [] } } }),
      ],
      [
        headers({ Count: { schema: schema(1.5, 10) } }),
        headers({ Count: { schema: schema(1, 10) } }),
      ],
      [
        headers({ Count: { schema: schema(1, Number.MAX_SAFE_INTEGER + 1) } }),
        headers({ Count: { schema: schema(1, 10) } }),
      ],
      [
        headers({ Count: { schema: schema(10, 1) } }),
        headers({ Count: { schema: schema(1, 10) } }),
      ],
      [
        headers({ Count: { schema: schema(1, 10) }, count: { schema: schema(1, 10) } }),
        headers({ Count: { schema: schema(1, 10) } }),
      ],
    ];
    for (const [before, after] of invalidPairs) {
      expect(compare(doc(before), doc(after))).toEqual(
        expected('inconclusive', [{ code: 'inconclusive' }]),
      );
    }
  });

  it('rejects malformed bounded inventories without echoing their contents', () => {
    expect(compare(doc({ '/bad path': {} }), doc({}))).toEqual(
      expected('inconclusive', [{ code: 'inconclusive' }]),
    );
  });
});

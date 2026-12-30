import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_UNIQUENESS_VERSION,
  compareOpenApiResponseUniqueness,
} from '../src/openapi-response-uniqueness.js';

const doc = (properties: Record<string, unknown>, status = '200') => ({
  openapi: '3.1.0',
  paths: {
    '/items': {
      get: {
        responses: {
          [status]: {
            description: 'OK',
            content: {
              'application/json': { schema: { type: 'object', properties } },
              'text/plain': { example: 'private' },
            },
          },
        },
      },
    },
  },
});
const array = (uniqueItems?: unknown, items: unknown = { type: 'string' }) => ({
  type: 'array',
  ...(uniqueItems === undefined ? {} : { uniqueItems }),
  items,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseUniqueness(before, after);
const complete = { validatorVersion: OPENAPI_RESPONSE_UNIQUENESS_VERSION, status: 'complete' };
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_UNIQUENESS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response uniqueness', () => {
  it('reports explicit and implicit uniqueness guarantees becoming false', () => {
    expect(
      compare(
        doc({ explicit: array(true), implicit: array(true) }),
        doc({ explicit: array(false), implicit: array() }),
      ),
    ).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'lost-response-array-uniqueness',
          path: '/items',
          method: 'get',
          status: '200',
          property: 'explicit',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'lost-response-array-uniqueness',
          path: '/items',
          method: 'get',
          status: '200',
          property: 'implicit',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not report reverse changes, item edits, or removed properties', () => {
    expect(
      compare(
        doc({
          reverse: array(false),
          itemEdit: array(true, { type: 'string', minLength: 1 }),
          removed: array(true),
        }),
        doc({ reverse: array(true), itemEdit: array(true, { type: 'number' }) }),
      ),
    ).toEqual({ ...complete, diagnostics: [] });
  });

  it('pairs exact operations and status codes only', () => {
    expect(compare(doc({ x: array(true) }, '200'), doc({ x: array(false) }, '201'))).toEqual({
      ...complete,
      diagnostics: [],
    });
  });

  it('is inconclusive for malformed booleans, changed property kinds, and references', () => {
    for (const candidate of [
      doc({ x: array('true') }),
      doc({ x: { type: 'array', uniqueItems: null } }),
      doc({ x: { $ref: '#/components/schemas/Items' } }),
      doc({ x: { type: 'string' } }),
    ]) {
      expect(compare(doc({ x: array(true) }), candidate)).toEqual(inconclusive);
      expect(compare(candidate, doc({ x: array(true) }))).toEqual(inconclusive);
    }
  });

  it('does not expose examples, descriptions, or schema bodies in diagnostics', () => {
    const result = compare(doc({ secretName: array(true) }), doc({ secretName: array(false) }));
    expect(result.diagnostics[0]).toEqual({
      code: 'lost-response-array-uniqueness',
      path: '/items',
      method: 'get',
      status: '200',
      property: 'secretName',
      evidenceLevel: 'static_tool',
    });
    expect(JSON.stringify(result)).not.toContain('private');
  });
});

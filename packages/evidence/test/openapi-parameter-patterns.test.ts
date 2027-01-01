import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_PATTERNS_VERSION,
  compareOpenApiParameterPatterns,
} from '../src/openapi-parameter-patterns.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', info: {}, paths });
const param = (name: string, location = 'query', schema: unknown = { type: 'string' }) => ({
  name,
  in: location,
  ...(location === 'path' ? { required: true } : {}),
  schema,
});
const pattern = (value: string) => ({ type: 'string', pattern: value });
const compare = (before: unknown, after: unknown) => compareOpenApiParameterPatterns(before, after);
const result = (diagnostics: unknown[]) => ({
  validatorVersion: OPENAPI_PARAMETER_PATTERNS_VERSION,
  status: 'complete',
  diagnostics,
});
const inconclusive = {
  validatorVersion: OPENAPI_PARAMETER_PATTERNS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI parameter pattern comparison', () => {
  it('reports new, changed, and removed expressions by retained parameter identity', () => {
    const before = doc({
      '/x': {
        get: {
          parameters: [
            param('added'),
            param('changed', 'header', pattern('a+')),
            param('removed', 'cookie', pattern('b+')),
          ],
        },
      },
    });
    const after = doc({
      '/x': {
        get: {
          parameters: [
            param('added', 'query', pattern('c+')),
            param('changed', 'header', pattern('d+')),
            param('removed', 'cookie'),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual(
      result([
        {
          code: 'removed-parameter-pattern',
          path: '/x',
          method: 'get',
          parameter: { name: 'removed', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-pattern',
          path: '/x',
          method: 'get',
          parameter: { name: 'changed', in: 'header' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'added-parameter-pattern',
          path: '/x',
          method: 'get',
          parameter: { name: 'added', in: 'query' },
          evidenceLevel: 'static_tool',
        },
      ]),
    );
  });

  it('resolves inherited declarations and operation overrides, including removal of an override', () => {
    const before = doc({
      '/x': {
        parameters: [param('q', 'query', pattern('base'))],
        get: { parameters: [param('q', 'query', pattern('local'))] },
        post: {},
      },
    });
    const after = doc({
      '/x': { parameters: [param('q', 'query', pattern('next'))], get: {}, post: {} },
    });
    expect(compare(before, after)).toEqual(
      result([
        {
          code: 'changed-parameter-pattern',
          path: '/x',
          method: 'get',
          parameter: { name: 'q', in: 'query' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-pattern',
          path: '/x',
          method: 'post',
          parameter: { name: 'q', in: 'query' },
          evidenceLevel: 'static_tool',
        },
      ]),
    );
  });

  it('uses header case-insensitive identity and location-specific names', () => {
    const before = doc({
      '/x': {
        get: {
          parameters: [
            param('X-Key', 'header', pattern('a')),
            param('same', 'query', pattern('a')),
            param('same', 'cookie'),
          ],
        },
      },
    });
    const after = doc({
      '/x': {
        get: {
          parameters: [
            param('x-key', 'header', pattern('b')),
            param('same', 'query', pattern('b')),
            param('same', 'cookie', pattern('a')),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual(
      result([
        {
          code: 'added-parameter-pattern',
          path: '/x',
          method: 'get',
          parameter: { name: 'same', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-pattern',
          path: '/x',
          method: 'get',
          parameter: { name: 'x-key', in: 'header' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-pattern',
          path: '/x',
          method: 'get',
          parameter: { name: 'same', in: 'query' },
          evidenceLevel: 'static_tool',
        },
      ]),
    );
  });

  it('ignores unchanged expressions, added or removed parameters and unmatched operations', () => {
    const before = doc({
      '/x': {
        get: {
          parameters: [
            param('same', 'query', pattern('^x$')),
            param('gone', 'query', pattern('x')),
          ],
        },
      },
      '/gone': { get: { parameters: [param('a', 'query', pattern('a'))] } },
    });
    const after = doc({
      '/x': {
        get: {
          parameters: [param('same', 'query', pattern('^x$')), param('new', 'query', pattern('n'))],
        },
      },
      '/new': { get: { parameters: [param('b', 'query', pattern('b'))] } },
    });
    expect(compare(before, after)).toEqual(result([]));
  });

  it('returns inconclusive for malformed, referenced, composed, and non-string schemas on retained parameters', () => {
    const valid = doc({ '/x': { get: { parameters: [param('p', 'query', pattern('x'))] } } });
    for (const schema of [
      null,
      { $ref: '#/components/schemas/X' },
      { type: 'string', pattern: 'x', allOf: [] },
      { type: 'integer', pattern: 'x' },
      { type: 'string', pattern: 3 },
    ]) {
      expect(
        compare(valid, doc({ '/x': { get: { parameters: [param('p', 'query', schema)] } } })),
      ).toEqual(inconclusive);
    }
  });

  it('does not report expressions as static tool context', () => {
    const output = compare(
      doc({ '/x': { get: { parameters: [param('p')] } } }),
      doc({ '/x': { get: { parameters: [param('p', 'query', pattern('secret-pattern'))] } } }),
    );
    expect(JSON.stringify(output)).not.toContain('secret-pattern');
  });
});

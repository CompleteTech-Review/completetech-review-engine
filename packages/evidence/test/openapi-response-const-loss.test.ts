import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_CONST_LOSS_VERSION,
  compareOpenApiResponseConstLoss,
} from '../src/openapi-response-const-loss.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const response = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  description: 'OK',
  content: { 'application/json': { schema: { type: 'object', properties, required } } },
});
const operation = (responses: Record<string, unknown>) => ({ responses });
const compare = (a: unknown, b: unknown) => compareOpenApiResponseConstLoss(a, b);
const result = (diagnostics: unknown[]) => ({
  validatorVersion: OPENAPI_RESPONSE_CONST_LOSS_VERSION,
  status: 'complete',
  diagnostics,
});
const finding = (
  reason: string,
  status = '200',
  path = '/items',
  method = 'get',
  property = 'state',
) => ({
  code: 'lost-response-const',
  reason,
  path,
  method,
  status,
  property,
  evidenceLevel: 'static_tool',
});
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_CONST_LOSS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response scalar const loss', () => {
  it('recognizes singleton enums and preserves scalar identity without emitting values', () => {
    const before = doc({
      '/items': {
        get: operation({
          '200': response({
            nil: { type: 'null', const: null },
            no: { type: 'boolean', const: false },
            zero: { type: 'integer', const: 0 },
            label: { type: 'string', const: 'x' },
          }),
        }),
      },
    });
    const after = doc({
      '/items': {
        get: operation({
          '200': response({
            nil: { type: 'null', enum: [null] },
            no: { type: 'boolean', enum: [false] },
            zero: { type: 'integer', enum: [0] },
            label: { type: 'string', enum: ['x'] },
          }),
        }),
      },
    });
    expect(compare(before, after)).toEqual(result([]));
  });

  it('reports a different constant and an expanded domain at exact locations', () => {
    const before = doc({
      '/items': {
        get: operation({
          '200': response({
            state: { type: 'string', const: 'ok' },
            count: { type: 'integer', const: 0 },
          }),
          '404': response({ state: { type: 'string', const: 'missing' } }),
        }),
      },
      '/other': {
        post: operation({ '200': response({ state: { type: 'string', const: 'ready' } }) }),
      },
    });
    const after = doc({
      '/items': {
        get: operation({
          '200': response({
            state: { type: 'string', const: 'queued' },
            count: { type: 'integer', enum: [0, 1] },
          }),
          '404': response({ state: { type: 'string', const: 'missing' } }),
        }),
      },
      '/other': {
        post: operation({ '200': response({ state: { type: 'string', const: 'ready' } }) }),
      },
    });
    expect(compare(before, after)).toEqual(
      result([
        finding('expanded-domain', '200', '/items', 'get', 'count'),
        finding('different-const'),
      ]),
    );
  });

  it('matches properties within exact operation and response status, and ignores removals', () => {
    const before = doc({
      '/items': {
        get: operation({
          '200': response({ state: { const: 'ok' }, removed: { const: false } }),
          '201': response({ state: { const: 'created' } }),
        }),
      },
      '/other': { get: operation({ '200': response({ state: { const: 'ok' } }) }) },
    });
    const after = doc({
      '/items': {
        get: operation({
          '200': response({ state: { enum: ['ok', 'partial'] } }),
          '202': response({ state: { const: 'new' } }),
        }),
      },
      '/other': { get: operation({ '200': response({ state: { const: 'ok' } }) }) },
    });
    expect(compare(before, after)).toEqual(result([finding('expanded-domain')]));
  });

  it('ignores properties that are not required on both sides or lack a base const', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: operation({
              '200': response({ optional: { const: 'a' }, plain: { type: 'string' } }),
            }),
          },
        }),
        doc({
          '/items': {
            get: operation({
              '200': response({ optional: { enum: ['a', 'b'] }, plain: { type: 'string' } }, [
                'plain',
              ]),
            }),
          },
        }),
      ),
    ).toEqual(result([]));
  });

  it('is inconclusive for contradictions, composites and malformed enum constraints', () => {
    const before = doc({
      '/items': { get: operation({ '200': response({ state: { type: 'string', const: 'ok' } }) }) },
    });
    for (const schema of [
      { type: 'string', const: 'bad', enum: ['ok'] },
      { type: 'string', enum: ['ok', 0] },
      { allOf: [] },
    ]) {
      const after = doc({ '/items': { get: operation({ '200': response({ state: schema }) }) } });
      expect(compare(before, after)).toEqual(inconclusive);
    }
    const duplicated = doc({
      '/items': {
        get: operation({ '200': response({ state: { type: 'string', enum: ['ok', 'ok'] } }) }),
      },
    });
    expect(compare(before, duplicated)).toEqual(inconclusive);
  });

  it('bounds inputs and produces stable ordering', () => {
    expect(() => compare({}, { note: 'x'.repeat(513) })).toThrow('invalid or oversized input');
    const make = (reverse: boolean) =>
      doc(
        Object.fromEntries(
          (reverse ? ['/z', '/a'] : ['/a', '/z']).map((path) => [
            path,
            {
              get: operation({
                '200': response({ zed: { const: 'old' }, alpha: { const: 'old' } }),
              }),
            },
          ]),
        ),
      );
    const head = doc({
      '/a': { get: operation({ '200': response({ zed: {}, alpha: {} }) }) },
      '/z': { get: operation({ '200': response({ zed: {}, alpha: {} }) }) },
    });
    expect(compare(make(true), head)).toEqual(compare(make(false), head));
  });
});

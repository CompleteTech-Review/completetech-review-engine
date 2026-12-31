import { describe, expect, it } from 'vitest';
import {
  OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION,
  compareOpenApiLinkBodySourceLoss,
} from '../src/openapi-link-body-source-loss.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const param = (name: string, required = true, location = 'query') => ({
  name,
  in: location,
  required,
});
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
});
const str = () => ({ type: 'string' });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiLinkBodySourceLoss(before, after);
const lossDiagnostic = (details: Record<string, unknown>) => ({
  code: 'lost-link-body-source',
  ...details,
  evidenceLevel: 'static_tool',
});

const withTarget = (sourceResponses: unknown, targetParams: unknown[] = [param('id')]) =>
  doc({
    '/orders': {
      post: {
        responses: sourceResponses,
      },
    },
    '/orders/{id}': {
      get: {
        operationId: 'getOrder',
        parameters: targetParams,
      },
    },
  });

describe('offline OpenAPI link body source loss', () => {
  it('distinguishes absence from lost requiredness for a direct field', () => {
    const make = (schema: unknown) =>
      withTarget({
        '201': {
          description: 'Created',
          content: { 'application/json': { schema } },
          links: {
            self: {
              operationId: 'getOrder',
              parameters: { id: '$response.body#/id' },
            },
          },
        },
      });
    const before = make(obj({ id: str() }, ['id']));
    const optionalAfter = make(obj({ id: str() }, []));
    const absentAfter = make(obj({ other: str() }, ['other']));

    expect(compare(before, optionalAfter)).toEqual({
      validatorVersion: OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        lossDiagnostic({
          source: { path: '/orders', method: 'post' },
          status: '201',
          link: 'self',
          parameter: 'id',
          mediaType: 'application/json',
          pointer: '/id',
          segments: ['id'],
          reason: 'optional',
          atPath: ['id'],
          segment: 'id',
          segmentIndex: 0,
        }),
      ],
    });

    expect(compare(before, absentAfter)).toEqual({
      validatorVersion: OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        lossDiagnostic({
          source: { path: '/orders', method: 'post' },
          status: '201',
          link: 'self',
          parameter: 'id',
          mediaType: 'application/json',
          pointer: '/id',
          segments: ['id'],
          reason: 'absent',
          atPath: ['id'],
          segment: 'id',
          segmentIndex: 0,
        }),
      ],
    });
  });

  it('distinguishes removed parent from optional parent along a nested path', () => {
    const make = (schema: unknown) =>
      withTarget({
        '200': {
          description: 'OK',
          content: { 'application/json': { schema } },
          links: {
            detail: {
              operationId: 'getOrder',
              parameters: { id: '$response.body#/data/order/id' },
            },
          },
        },
      });
    const before = make(
      obj({ data: obj({ order: obj({ id: str() }, ['id']) }, ['order']) }, ['data']),
    );
    const removedParent = make(obj({ other: str() }, ['other']));
    const optionalParent = make(
      obj({ data: obj({ order: obj({ id: str() }, ['id']) }, ['order']) }, []),
    );
    const optionalMiddle = make(
      obj({ data: obj({ order: obj({ id: str() }, ['id']) }, []) }, ['data']),
    );

    expect(compare(before, removedParent).diagnostics).toEqual([
      lossDiagnostic({
        source: { path: '/orders', method: 'post' },
        status: '200',
        link: 'detail',
        parameter: 'id',
        mediaType: 'application/json',
        pointer: '/data/order/id',
        segments: ['data', 'order', 'id'],
        reason: 'absent',
        atPath: ['data'],
        segment: 'data',
        segmentIndex: 0,
      }),
    ]);

    expect(compare(before, optionalParent).diagnostics).toEqual([
      lossDiagnostic({
        source: { path: '/orders', method: 'post' },
        status: '200',
        link: 'detail',
        parameter: 'id',
        mediaType: 'application/json',
        pointer: '/data/order/id',
        segments: ['data', 'order', 'id'],
        reason: 'optional',
        atPath: ['data'],
        segment: 'data',
        segmentIndex: 0,
      }),
    ]);

    expect(compare(before, optionalMiddle).diagnostics).toEqual([
      lossDiagnostic({
        source: { path: '/orders', method: 'post' },
        status: '200',
        link: 'detail',
        parameter: 'id',
        mediaType: 'application/json',
        pointer: '/data/order/id',
        segments: ['data', 'order', 'id'],
        reason: 'optional',
        atPath: ['data', 'order'],
        segment: 'order',
        segmentIndex: 1,
      }),
    ]);
  });

  it('handles escaped JSON Pointer segments and property names containing slashes', () => {
    const make = (schema: unknown) =>
      withTarget({
        '200': {
          description: 'OK',
          content: { 'application/json': { schema } },
          links: {
            detail: {
              operationId: 'getOrder',
              parameters: { id: '$response.body#/meta~1info/a~0b/c~01d' },
            },
          },
        },
      });
    const before = make(
      obj({ 'meta/info': obj({ 'a~b': obj({ 'c~1d': str() }, ['c~1d']) }, ['a~b']) }, [
        'meta/info',
      ]),
    );
    const after = make(
      obj({ 'meta/info': obj({ 'a~b': obj({ 'c~1d': str() }, []) }, ['a~b']) }, ['meta/info']),
    );

    expect(compare(before, after).diagnostics).toEqual([
      lossDiagnostic({
        source: { path: '/orders', method: 'post' },
        status: '200',
        link: 'detail',
        parameter: 'id',
        mediaType: 'application/json',
        pointer: '/meta~1info/a~0b/c~01d',
        segments: ['meta/info', 'a~b', 'c~1d'],
        reason: 'optional',
        atPath: ['meta/info', 'a~b', 'c~1d'],
        segment: 'c~1d',
        segmentIndex: 2,
      }),
    ]);
  });

  it('accepts a replacement valid expression when the previous source disappears', () => {
    const make = (schema: unknown, expression: string) =>
      withTarget({
        '200': {
          description: 'OK',
          content: { 'application/json': { schema } },
          links: {
            self: {
              operationId: 'getOrder',
              parameters: { id: expression },
            },
          },
        },
      });
    const before = make(obj({ oldId: str() }, ['oldId']), '$response.body#/oldId');
    const after = make(obj({ newId: str() }, ['newId']), '$response.body#/newId');

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const afterOptional = make(obj({ newId: str() }, []), '$response.body#/newId');
    expect(compare(before, afterOptional).diagnostics).toEqual([
      lossDiagnostic({
        source: { path: '/orders', method: 'post' },
        status: '200',
        link: 'self',
        parameter: 'id',
        mediaType: 'application/json',
        pointer: '/newId',
        segments: ['newId'],
        reason: 'optional',
        atPath: ['newId'],
        segment: 'newId',
        segmentIndex: 0,
      }),
    ]);
  });

  it('ignores unrelated response media and compares matching media types independently', () => {
    const before = withTarget({
      '200': {
        description: 'OK',
        content: {
          'application/json': { schema: obj({ id: str() }, ['id']) },
          'application/vnd.custom+json': { schema: obj({ id: str() }, []) },
          'text/plain': { schema: { type: 'string' } },
        },
        links: {
          self: {
            operationId: 'getOrder',
            parameters: { id: '$response.body#/id' },
          },
        },
      },
    });
    const after = withTarget({
      '200': {
        description: 'OK',
        content: {
          'application/json': { schema: obj({ id: str() }, ['id']) },
          'application/vnd.custom+json': { schema: obj({ other: str() }, ['other']) },
          'text/plain': { schema: { type: 'integer' } },
          'application/xml': { schema: { type: 'string' } },
        },
        links: {
          self: {
            operationId: 'getOrder',
            parameters: { id: '$response.body#/id' },
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports loss when a media type carrying a guaranteed source is removed', () => {
    const before = withTarget({
      '200': {
        description: 'OK',
        content: {
          'application/json': { schema: obj({ id: str() }, ['id']) },
          'text/plain': { schema: { type: 'string' } },
        },
        links: {
          self: {
            operationId: 'getOrder',
            parameters: { id: '$response.body#/id' },
          },
        },
      },
    });
    const after = withTarget({
      '200': {
        description: 'OK',
        content: {
          'text/plain': { schema: { type: 'string' } },
        },
        links: {
          self: {
            operationId: 'getOrder',
            parameters: { id: '$response.body#/id' },
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      lossDiagnostic({
        source: { path: '/orders', method: 'post' },
        status: '200',
        link: 'self',
        parameter: 'id',
        mediaType: 'application/json',
        pointer: '/id',
        segments: ['id'],
        reason: 'absent',
        atPath: ['id'],
        segment: 'id',
        segmentIndex: 0,
      }),
    ]);
  });

  it('returns inconclusive for malformed pointers, unsupported unions, and external refs', () => {
    const valid = withTarget({
      '200': {
        description: 'OK',
        content: { 'application/json': { schema: obj({ id: str() }, ['id']) } },
        links: {
          self: {
            operationId: 'getOrder',
            parameters: { id: '$response.body#/id' },
          },
        },
      },
    });
    const withExpr = (expr: string) =>
      withTarget({
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: obj({ id: str() }, ['id']) } },
          links: {
            self: {
              operationId: 'getOrder',
              parameters: { id: expr },
            },
          },
        },
      });
    const withSchema = (schema: unknown) =>
      withTarget({
        '200': {
          description: 'OK',
          content: { 'application/json': { schema } },
          links: {
            self: {
              operationId: 'getOrder',
              parameters: { id: '$response.body#/id' },
            },
          },
        },
      });

    const cases = [
      withExpr('$response.body#id'),
      withExpr('$response.body#/bad~2escape'),
      withExpr('$response.body#/trailing~'),
      withExpr('$response.body.id'),
      withSchema({ oneOf: [obj({ id: str() }, ['id']), obj({ name: str() }, ['name'])] }),
      withSchema({ anyOf: [obj({ id: str() }, ['id']), { type: 'null' }] }),
      withSchema({ allOf: [obj({ id: str() }, ['id'])] }),
      withSchema({ $ref: 'https://example.com/order.json#/components/schemas/Order' }),
      withSchema({ $ref: '#/components/schemas/Order' }),
      withSchema({ type: ['object', 'null'], properties: { id: str() }, required: ['id'] }),
      withSchema({
        type: 'object',
        properties: { id: { anyOf: [str(), { type: 'integer' }] } },
        required: ['id'],
      }),
    ];

    for (const invalid of cases) {
      expect(compare(invalid, valid)).toEqual({
        validatorVersion: OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(valid, invalid)).toEqual({
        validatorVersion: OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('produces deterministic output across key permutations and enforces input bounds', () => {
    const make = (statusOrder: string[], mediaOrder: string[]) =>
      withTarget(
        Object.fromEntries(
          statusOrder.map((status) => [
            status,
            {
              description: 'OK',
              content: Object.fromEntries(
                mediaOrder.map((mt) => [mt, { schema: obj({ id: str() }, []) }]),
              ),
              links: {
                self: {
                  operationId: 'getOrder',
                  parameters: { id: '$response.body#/id' },
                },
              },
            },
          ]),
        ),
      );
    const before = withTarget(
      Object.fromEntries(
        ['200', '201'].map((status) => [
          status,
          {
            description: 'OK',
            content: {
              'application/json': { schema: obj({ id: str() }, ['id']) },
              'application/vnd.api+json': { schema: obj({ id: str() }, ['id']) },
            },
            links: {
              self: {
                operationId: 'getOrder',
                parameters: { id: '$response.body#/id' },
              },
            },
          },
        ]),
      ),
    );
    const first = compare(
      before,
      make(['200', '201'], ['application/json', 'application/vnd.api+json']),
    );
    const second = compare(
      before,
      make(['201', '200'], ['application/vnd.api+json', 'application/json']),
    );
    expect(first).toEqual(second);
    expect(first.diagnostics).toHaveLength(4);

    const cyclic: Record<string, unknown> = { openapi: '3.1.0', paths: {} };
    cyclic.self = cyclic;
    expect(() => compare(cyclic, before)).toThrow('invalid or oversized input');
    expect(() => compare({ openapi: '3.1.0', paths: {}, extra: 'x'.repeat(513) }, before)).toThrow(
      'invalid or oversized input',
    );
    expect(() =>
      compare({ openapi: '3.1.0', paths: {}, extra: new Array(1001).fill(null) }, before),
    ).toThrow('invalid or oversized input');
    const nested = (levels: number): unknown =>
      levels === 0 ? null : { child: nested(levels - 1) };
    expect(compare({ openapi: '3.1.0', paths: {}, extra: nested(14) }, before).status).toBe(
      'inconclusive',
    );
    expect(() => compare({ openapi: '3.1.0', paths: {}, extra: nested(16) }, before)).toThrow(
      'invalid or oversized input',
    );
    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(() => compare({ openapi: '3.1.0', paths: {}, extra: sparse }, before)).toThrow(
      'invalid or oversized input',
    );
  });

  it('ignores non-body expressions, removed links, and changed link targets', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '200': {
              description: 'OK',
              content: { 'application/json': { schema: obj({ id: str() }, ['id']) } },
              links: {
                self: {
                  operationId: 'getOrder',
                  parameters: { id: '$request.header.X-Order-Id' },
                },
                removed: {
                  operationId: 'getOrder',
                  parameters: { id: '$response.body#/id' },
                },
                retargeted: {
                  operationId: 'getOrder',
                  parameters: { id: '$response.body#/id' },
                },
              },
            },
          },
        },
      },
      '/orders/{id}': {
        get: {
          operationId: 'getOrder',
          parameters: [param('id')],
        },
      },
      '/other/{id}': {
        get: {
          operationId: 'getOther',
          parameters: [param('id')],
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          responses: {
            '200': {
              description: 'OK',
              content: { 'application/json': { schema: obj({}, []) } },
              links: {
                self: {
                  operationId: 'getOrder',
                  parameters: { id: '$request.header.X-Order-Id' },
                },
                retargeted: {
                  operationId: 'getOther',
                  parameters: { id: '$response.body#/id' },
                },
              },
            },
          },
        },
      },
      '/orders/{id}': {
        get: {
          operationId: 'getOrder',
          parameters: [param('id')],
        },
      },
      '/other/{id}': {
        get: {
          operationId: 'getOther',
          parameters: [param('id')],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_LINK_BODY_SOURCE_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('supports local operationRef with escaped slashes and case-insensitive media types', () => {
    const make = (mediaType: string, schema: unknown) =>
      doc({
        '/orders': {
          post: {
            responses: {
              '200': {
                description: 'OK',
                content: { [mediaType]: { schema } },
                links: {
                  self: {
                    operationRef: '#/paths/~1orders~1{id}/get',
                    parameters: { id: '$response.body#/id' },
                  },
                },
              },
            },
          },
        },
        '/orders/{id}': {
          get: {
            parameters: [param('id', true, 'path')],
          },
        },
      });
    const before = make('Application/JSON', obj({ id: str() }, ['id']));
    const after = make('application/json', obj({ id: str() }, []));
    expect(compare(before, after).diagnostics).toEqual([
      lossDiagnostic({
        source: { path: '/orders', method: 'post' },
        status: '200',
        link: 'self',
        parameter: 'id',
        mediaType: 'application/json',
        pointer: '/id',
        segments: ['id'],
        reason: 'optional',
        atPath: ['id'],
        segment: 'id',
        segmentIndex: 0,
      }),
    ]);
  });
});

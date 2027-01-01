import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION,
  compareOpenApiResponseLinkPathValues,
} from '../src/openapi-response-link-path-values.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const param = (
  name: string,
  location: 'query' | 'header' | 'path' | 'cookie',
  required = location === 'path',
) => ({
  name,
  in: location,
  required,
});
const response = (links: unknown) => ({ '200': { description: 'OK', links } });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseLinkPathValues(before, after);
const missingDiagnostic = (details: Record<string, unknown>) => ({
  code: 'missing-response-link-request-path-parameter',
  ...details,
  evidenceLevel: 'static_tool',
});

describe('offline OpenAPI response link $request.path value resolution', () => {
  it('reports a retained link whose source path parameter disappears even when target stays valid', () => {
    const before = doc({
      '/orders/{orderId}': {
        parameters: [param('orderId', 'path', true)],
        get: {
          responses: response({
            next: {
              operationId: 'getItem',
              parameters: { id: '$request.path.orderId' },
            },
          }),
        },
      },
      '/items/{id}': {
        get: {
          operationId: 'getItem',
          parameters: [param('id', 'path', true)],
        },
      },
    });
    const after = doc({
      '/orders/{orderId}': {
        get: {
          responses: response({
            next: {
              operationId: 'getItem',
              parameters: { id: '$request.path.orderId' },
            },
          }),
        },
      },
      '/items/{id}': {
        get: {
          operationId: 'getItem',
          parameters: [param('id', 'path', true)],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION,
      status: 'complete',
      diagnostics: [
        missingDiagnostic({
          source: { path: '/orders/{orderId}', method: 'get' },
          status: '200',
          link: 'next',
          target: { path: '/items/{id}', method: 'get' },
          targetArgument: 'id',
          sourceParameter: 'orderId',
          expression: '$request.path.orderId',
        }),
      ],
    });
  });

  it('reports a renamed source path parameter while allowing valid simultaneous expression edits', () => {
    const before = doc({
      '/orders/{orderId}': {
        get: {
          parameters: [param('orderId', 'path', true)],
          responses: response({
            next: {
              operationId: 'getItem',
              parameters: { id: '$request.path.orderId' },
            },
          }),
        },
      },
      '/items/{id}': {
        get: {
          operationId: 'getItem',
          parameters: [param('id', 'path', true)],
        },
      },
    });
    const staleLink = doc({
      '/orders/{orderId}': {
        get: {
          parameters: [param('orderKey', 'path', true)],
          responses: response({
            next: {
              operationId: 'getItem',
              parameters: { id: '$request.path.orderId' },
            },
          }),
        },
      },
      '/items/{id}': {
        get: {
          operationId: 'getItem',
          parameters: [param('id', 'path', true)],
        },
      },
    });
    const updatedLink = doc({
      '/orders/{orderId}': {
        get: {
          parameters: [param('orderKey', 'path', true)],
          responses: response({
            next: {
              operationId: 'getItem',
              parameters: { id: '$request.path.orderKey' },
            },
          }),
        },
      },
      '/items/{id}': {
        get: {
          operationId: 'getItem',
          parameters: [param('id', 'path', true)],
        },
      },
    });

    expect(compare(before, staleLink)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION,
      status: 'complete',
      diagnostics: [
        missingDiagnostic({
          source: { path: '/orders/{orderId}', method: 'get' },
          status: '200',
          link: 'next',
          target: { path: '/items/{id}', method: 'get' },
          targetArgument: 'id',
          sourceParameter: 'orderId',
          expression: '$request.path.orderId',
        }),
      ],
    });
    expect(compare(before, updatedLink)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('resolves effective path parameters after operation overrides', () => {
    const base = doc({
      '/orders/{orderId}': {
        parameters: [{ name: 'orderId', in: 'path', required: true, schema: { type: 'string' } }],
        get: {
          parameters: [
            { name: 'orderId', in: 'path', required: true, schema: { type: 'integer' } },
          ],
          responses: response({
            next: {
              operationRef: '#/paths/~1items~1%7Bid%7D/get',
              parameters: { id: '$request.path.orderId' },
            },
          }),
        },
      },
      '/items/{id}': {
        get: {
          parameters: [param('id', 'path', true)],
        },
      },
    });
    const after = doc({
      '/orders/{orderId}': {
        parameters: [{ name: 'orderId', in: 'path', required: true, schema: { type: 'string' } }],
        get: {
          parameters: [
            {
              name: 'orderId',
              in: 'path',
              required: true,
              schema: { type: 'string', format: 'uuid' },
            },
          ],
          responses: response({
            next: {
              operationRef: '#/paths/~1items~1%7Bid%7D/get',
              parameters: { id: '$request.path.orderId' },
            },
          }),
        },
      },
      '/items/{id}': {
        get: {
          parameters: [param('id', 'path', true)],
        },
      },
    });

    expect(compare(base, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('does not treat a query parameter with the same name as a path parameter', () => {
    const before = doc({
      '/orders/{orderId}': {
        get: {
          parameters: [param('orderId', 'path', true), param('orderId', 'query', false)],
          responses: response({
            next: {
              operationId: 'getItem',
              parameters: { id: '$request.path.orderId' },
            },
          }),
        },
      },
      '/items/{id}': {
        get: {
          operationId: 'getItem',
          parameters: [param('id', 'path', true)],
        },
      },
    });
    const after = doc({
      '/orders/{orderId}': {
        get: {
          parameters: [param('orderId', 'query', true)],
          responses: response({
            next: {
              operationId: 'getItem',
              parameters: { id: '$request.path.orderId' },
            },
          }),
        },
      },
      '/items/{id}': {
        get: {
          operationId: 'getItem',
          parameters: [param('id', 'path', true)],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION,
      status: 'complete',
      diagnostics: [
        missingDiagnostic({
          source: { path: '/orders/{orderId}', method: 'get' },
          status: '200',
          link: 'next',
          target: { path: '/items/{id}', method: 'get' },
          targetArgument: 'id',
          sourceParameter: 'orderId',
          expression: '$request.path.orderId',
        }),
      ],
    });
  });

  it('evaluates methods and response statuses independently', () => {
    const make = (getHasParam: boolean, deleteHasParam: boolean) =>
      doc({
        '/orders/{orderId}': {
          get: {
            ...(getHasParam ? { parameters: [param('orderId', 'path', true)] } : {}),
            responses: {
              '200': {
                description: 'OK',
                links: {
                  next: {
                    operationId: 'getItem',
                    parameters: { id: '$request.path.orderId' },
                  },
                },
              },
              '202': {
                description: 'Accepted',
                links: {
                  next: {
                    operationId: 'getItem',
                    parameters: { id: '$request.path.orderId' },
                  },
                },
              },
            },
          },
          delete: {
            ...(deleteHasParam ? { parameters: [param('orderId', 'path', true)] } : {}),
            responses: response({
              next: {
                operationId: 'getItem',
                parameters: { id: '$request.path.orderId' },
              },
            }),
          },
        },
        '/items/{id}': {
          get: {
            operationId: 'getItem',
            parameters: [param('id', 'path', true)],
          },
        },
      });

    const result = compare(make(true, true), make(true, false));
    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION,
      status: 'complete',
      diagnostics: [
        missingDiagnostic({
          source: { path: '/orders/{orderId}', method: 'delete' },
          status: '200',
          link: 'next',
          target: { path: '/items/{id}', method: 'get' },
          targetArgument: 'id',
          sourceParameter: 'orderId',
          expression: '$request.path.orderId',
        }),
      ],
    });
  });

  it('ignores non-path expressions while reporting missing $request.path arguments', () => {
    const make = (hasPathParam: boolean) =>
      doc({
        '/orders/{orderId}': {
          ...(hasPathParam ? { parameters: [param('orderId', 'path', true)] } : {}),
          get: {
            responses: response({
              next: {
                operationId: 'getItem',
                parameters: {
                  id: '$request.path.orderId',
                  cursor: '$response.body#/nextCursor',
                  mode: '$request.query.mode',
                  'x-trace-id': '$request.header.x-trace-id',
                },
              },
            }),
          },
        },
        '/items/{id}': {
          get: {
            operationId: 'getItem',
            parameters: [
              param('id', 'path', true),
              param('cursor', 'query', false),
              param('mode', 'query', false),
              param('x-trace-id', 'header', false),
            ],
          },
        },
      });

    expect(compare(make(true), make(false))).toEqual({
      validatorVersion: OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION,
      status: 'complete',
      diagnostics: [
        missingDiagnostic({
          source: { path: '/orders/{orderId}', method: 'get' },
          status: '200',
          link: 'next',
          target: { path: '/items/{id}', method: 'get' },
          targetArgument: 'id',
          sourceParameter: 'orderId',
          expression: '$request.path.orderId',
        }),
      ],
    });
  });

  it('returns inconclusive for unresolved references and unsupported expressions', () => {
    const valid = doc({
      '/orders/{orderId}': {
        parameters: [param('orderId', 'path', true)],
        get: {
          responses: response({
            next: {
              operationId: 'getItem',
              parameters: { id: '$request.path.orderId' },
            },
          }),
        },
      },
      '/items/{id}': {
        get: {
          operationId: 'getItem',
          parameters: [param('id', 'path', true)],
        },
      },
    });
    const withExpr = (expr: string) =>
      doc({
        '/orders/{orderId}': {
          parameters: [param('orderId', 'path', true)],
          get: {
            responses: response({
              next: {
                operationId: 'getItem',
                parameters: { id: expr },
              },
            }),
          },
        },
        '/items/{id}': {
          get: {
            operationId: 'getItem',
            parameters: [param('id', 'path', true)],
          },
        },
      });

    const inconclusives = [
      withExpr('$request.path'),
      withExpr('$request.path.'),
      withExpr('$request.path.orderId/extra'),
      withExpr('$request.path.orderId#/nested'),
      withExpr('prefix-{$request.path.orderId}'),
      withExpr('{$request.path.orderId}'),
      withExpr('$request.cookie.session'),
      withExpr('$unknown.field'),
      doc({
        '/orders/{orderId}': {
          parameters: [{ $ref: '#/components/parameters/OrderId' }],
          get: { responses: response({}) },
        },
      }),
      doc({
        '/orders/{orderId}': {
          parameters: [param('orderId', 'path', true)],
          get: {
            responses: response({
              next: { operationId: 'missing', parameters: { id: '$request.path.orderId' } },
            }),
          },
        },
      }),
      doc({
        '/orders/{orderId}': {
          parameters: [param('orderId', 'path', true)],
          get: {
            responses: response({
              next: {
                operationRef: '#/paths/~1missing/get',
                parameters: { id: '$request.path.orderId' },
              },
            }),
          },
        },
      }),
      doc({
        '/orders/{orderId}': {
          parameters: [param('orderId', 'path', true)],
          get: {
            responses: response({
              next: {
                operationId: 'getItem',
                parameters: { unknownArg: '$request.path.orderId' },
              },
            }),
          },
        },
        '/items/{id}': {
          get: {
            operationId: 'getItem',
            parameters: [param('id', 'path', true)],
          },
        },
      }),
      doc({
        '/orders/{orderId}': {
          parameters: [param('orderId', 'path', true)],
          get: {
            responses: response({
              next: {
                operationId: 'getItem',
                parameters: { id: '$request.path.absentInBefore' },
              },
            }),
          },
        },
        '/items/{id}': {
          get: {
            operationId: 'getItem',
            parameters: [param('id', 'path', true)],
          },
        },
      }),
    ];

    for (const candidate of inconclusives) {
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_RESPONSE_LINK_PATH_VALUES_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('is deterministic across input ordering and enforces document bounds', () => {
    const make = (order: string[], hasParam: boolean) =>
      doc({
        '/orders/{orderId}': {
          ...(hasParam ? { parameters: [param('orderId', 'path', true)] } : {}),
          get: {
            responses: Object.fromEntries(
              order.map((status) => [
                status,
                {
                  description: 'OK',
                  links: {
                    next: {
                      operationId: 'getItem',
                      parameters: {
                        b: '$request.path.orderId',
                        a: '$request.path.orderId',
                      },
                    },
                  },
                },
              ]),
            ),
          },
        },
        '/items/{id}': {
          get: {
            operationId: 'getItem',
            parameters: [param('b', 'query', true), param('a', 'query', true)],
          },
        },
      });

    expect(compare(make(['200', '201'], true), make(['200', '201'], false)).diagnostics).toEqual(
      compare(make(['201', '200'], true), make(['201', '200'], false)).diagnostics,
    );

    const maxArray = doc({
      '/target': {
        get: { parameters: Array.from({ length: 1000 }, (_, i) => param(`p${i}`, 'query')) },
      },
    });
    expect(compare(maxArray, maxArray).status).toBe('complete');
    expect(() =>
      compare({ openapi: '3.1.0', paths: {}, extra: 'x'.repeat(513) }, maxArray),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare({ openapi: '3.1.0', paths: {}, extra: new Array(1001).fill(null) }, maxArray),
    ).toThrow('invalid or oversized input');
    const nested = (levels: number): unknown =>
      levels === 0 ? null : { child: nested(levels - 1) };
    expect(() => compare({ openapi: '3.1.0', paths: {}, extra: nested(12) }, maxArray)).toThrow(
      'invalid or oversized input',
    );
    const cyclic: Record<string, unknown> = { openapi: '3.1.0', paths: {} };
    cyclic.self = cyclic;
    expect(() => compare(cyclic, maxArray)).toThrow('invalid or oversized input');
    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(() => compare({ openapi: '3.1.0', paths: {}, extra: sparse }, maxArray)).toThrow(
      'invalid or oversized input',
    );
  });
});

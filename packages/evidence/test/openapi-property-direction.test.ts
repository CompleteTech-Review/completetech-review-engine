import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_READONLY_FLIP_VERSION,
  compareOpenApiRequestReadOnlyFlips,
} from '../src/openapi-request-readonly-flip.js';
import {
  OPENAPI_RESPONSE_WRITEONLY_FLIP_VERSION,
  compareOpenApiResponseWriteOnlyFlips,
} from '../src/openapi-response-writeonly-flip.js';

function doc(
  paths: Record<string, unknown>,
  schemas?: Record<string, unknown>,
  openapi = '3.1.0',
): Record<string, unknown> {
  return {
    openapi,
    info: { title: 'Test API', version: '1.0.0' },
    paths,
    ...(schemas ? { components: { schemas } } : {}),
  };
}

describe('openapi-property-direction', () => {
  it('exports validator versions and matches static_tool evidence conventions', () => {
    expect(OPENAPI_REQUEST_READONLY_FLIP_VERSION).toBe('1.0.0');
    expect(OPENAPI_RESPONSE_WRITEONLY_FLIP_VERSION).toBe('1.0.0');
  });

  it('reports writable request fields becoming readOnly even when required lists are unchanged', () => {
    const before = doc({
      '/users': {
        post: {
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email'],
                  properties: {
                    email: { type: 'string' },
                    role: { type: 'string', readOnly: false },
                  },
                },
              },
            },
          },
          responses: { '201': { description: 'Created' } },
        },
      },
    });
    const after = doc({
      '/users': {
        post: {
          requestBody: {
            required: true,
            content: {
              'Application/JSON': {
                schema: {
                  type: 'object',
                  required: ['email'],
                  properties: {
                    email: { type: 'string', readOnly: true },
                    role: { type: 'string', readOnly: true },
                  },
                },
              },
            },
          },
          responses: { '201': { description: 'Created' } },
        },
      },
    });

    const result = compareOpenApiRequestReadOnlyFlips(before, after);
    expect(result.status).toBe('complete');
    expect(result.unresolved).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'request-property-readonly-flip',
        path: '/users',
        method: 'post',
        mediaType: 'application/json',
        propertyPath: ['email'],
        beforeLocation:
          '#/paths/~1users/post/requestBody/content/application~1json/schema/properties/email',
        afterLocation:
          '#/paths/~1users/post/requestBody/content/Application~1JSON/schema/properties/email',
        beforeRequired: true,
        afterRequired: true,
        hasOptionalParentBefore: false,
        hasOptionalParentAfter: false,
        optionalParent: false,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'request-property-readonly-flip',
        path: '/users',
        method: 'post',
        mediaType: 'application/json',
        propertyPath: ['role'],
        beforeLocation:
          '#/paths/~1users/post/requestBody/content/application~1json/schema/properties/role',
        afterLocation:
          '#/paths/~1users/post/requestBody/content/Application~1JSON/schema/properties/role',
        beforeRequired: false,
        afterRequired: false,
        hasOptionalParentBefore: false,
        hasOptionalParentAfter: false,
        optionalParent: false,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('tracks optional parents for nested request properties and array items', () => {
    const before = doc({
      '/orders': {
        patch: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['lines'],
                  properties: {
                    profile: {
                      type: 'object',
                      required: ['tier'],
                      properties: {
                        tier: { type: 'string' },
                      },
                    },
                    lines: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['sku'],
                        properties: {
                          sku: { type: 'string' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'OK' } },
        },
      },
    });
    const after = doc({
      '/orders': {
        patch: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['lines'],
                  properties: {
                    profile: {
                      type: 'object',
                      required: ['tier'],
                      properties: {
                        tier: { type: 'string', readOnly: true },
                      },
                    },
                    lines: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['sku'],
                        properties: {
                          sku: { type: 'string', readOnly: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'OK' } },
        },
      },
    });

    const result = compareOpenApiRequestReadOnlyFlips(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics[0]).toMatchObject({
      propertyPath: ['lines', '[]', 'sku'],
      beforeRequired: true,
      afterRequired: true,
      hasOptionalParentBefore: false,
      hasOptionalParentAfter: false,
      optionalParent: false,
    });
    expect(result.diagnostics[1]).toMatchObject({
      propertyPath: ['profile', 'tier'],
      beforeRequired: true,
      afterRequired: true,
      hasOptionalParentBefore: true,
      hasOptionalParentAfter: true,
      optionalParent: true,
    });
  });

  it('reports guaranteed-readable response fields becoming writeOnly and skips optional ones', () => {
    const before = doc({
      '/accounts/{id}': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['token'],
                    properties: {
                      token: { type: 'string' },
                      hint: { type: 'string' },
                      meta: {
                        type: 'object',
                        required: ['secret'],
                        properties: {
                          secret: { type: 'string' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/accounts/{id}': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['token'],
                    properties: {
                      token: { type: 'string', writeOnly: true },
                      hint: { type: 'string', writeOnly: true },
                      meta: {
                        type: 'object',
                        required: ['secret'],
                        properties: {
                          secret: { type: 'string', writeOnly: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const result = compareOpenApiResponseWriteOnlyFlips(before, after);
    expect(result.status).toBe('complete');
    expect(result.unresolved).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'response-property-writeonly-flip',
        path: '/accounts/{id}',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        propertyPath: ['token'],
        beforeLocation:
          '#/paths/~1accounts~1{id}/get/responses/200/content/application~1json/schema/properties/token',
        afterLocation:
          '#/paths/~1accounts~1{id}/get/responses/200/content/application~1json/schema/properties/token',
        beforeRequired: true,
        afterRequired: true,
        hasOptionalParentBefore: false,
        hasOptionalParentAfter: false,
        optionalParent: false,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles shared component schemas in both directions with preserved component locations', () => {
    const sharedPaths = {
      '/accounts': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Account' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Created',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Account' },
                },
              },
            },
          },
        },
      },
    };
    const before = doc(sharedPaths, {
      Account: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string' },
          password: { type: 'string' },
        },
      },
    });
    const after = doc(sharedPaths, {
      Account: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', readOnly: true },
          password: { type: 'string', writeOnly: true },
        },
      },
    });

    const req = compareOpenApiRequestReadOnlyFlips(before, after);
    expect(req.status).toBe('complete');
    expect(req.diagnostics).toEqual([
      {
        code: 'request-property-readonly-flip',
        path: '/accounts',
        method: 'post',
        mediaType: 'application/json',
        propertyPath: ['email'],
        beforeLocation: '#/components/schemas/Account/properties/email',
        afterLocation: '#/components/schemas/Account/properties/email',
        beforeRequired: true,
        afterRequired: true,
        hasOptionalParentBefore: false,
        hasOptionalParentAfter: false,
        optionalParent: false,
        evidenceLevel: 'static_tool',
      },
    ]);

    const res = compareOpenApiResponseWriteOnlyFlips(before, after);
    expect(res.status).toBe('complete');
    expect(res.diagnostics).toEqual([
      {
        code: 'response-property-writeonly-flip',
        path: '/accounts',
        method: 'post',
        status: '201',
        mediaType: 'application/json',
        propertyPath: ['password'],
        beforeLocation: '#/components/schemas/Account/properties/password',
        afterLocation: '#/components/schemas/Account/properties/password',
        beforeRequired: true,
        afterRequired: true,
        hasOptionalParentBefore: false,
        hasOptionalParentAfter: false,
        optionalParent: false,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores reverse changes and newly added fields', () => {
    const before = doc({
      '/items': {
        put: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id'],
                  properties: {
                    id: { type: 'string', readOnly: true },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['secret'],
                    properties: {
                      secret: { type: 'string', writeOnly: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/items': {
        put: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id'],
                  properties: {
                    id: { type: 'string', readOnly: false },
                    createdAt: { type: 'string', readOnly: true },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['secret'],
                    properties: {
                      secret: { type: 'string' },
                      newSecret: { type: 'string', writeOnly: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    expect(compareOpenApiRequestReadOnlyFlips(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_READONLY_FLIP_VERSION,
      status: 'complete',
      diagnostics: [],
      unresolved: [],
    });
    expect(compareOpenApiResponseWriteOnlyFlips(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_WRITEONLY_FLIP_VERSION,
      status: 'complete',
      diagnostics: [],
      unresolved: [],
    });
  });

  it('compares multiple response status codes and ignores non-2xx responses', () => {
    const before = doc({
      '/widgets': {
        post: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['code'],
                    properties: { code: { type: 'string' } },
                  },
                },
              },
            },
            '201': {
              description: 'Created',
              content: {
                'application/vnd.api+json': {
                  schema: {
                    type: 'object',
                    required: ['key'],
                    properties: { key: { type: 'string' } },
                  },
                },
              },
            },
            '400': {
              description: 'Bad Request',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['detail'],
                    properties: { detail: { type: 'string' } },
                  },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/widgets': {
        post: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['code'],
                    properties: { code: { type: 'string', writeOnly: true } },
                  },
                },
              },
            },
            '201': {
              description: 'Created',
              content: {
                'application/vnd.api+json': {
                  schema: {
                    type: 'object',
                    required: ['key'],
                    properties: { key: { type: 'string', writeOnly: true } },
                  },
                },
              },
            },
            '400': {
              description: 'Bad Request',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['detail'],
                    properties: { detail: { type: 'string', writeOnly: true } },
                  },
                },
              },
            },
          },
        },
      },
    });

    const result = compareOpenApiResponseWriteOnlyFlips(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics.map((d) => (d.code === 'inconclusive' ? null : d.status))).toEqual([
      '200',
      '201',
    ]);
  });

  it('separates conflicting flags, unresolved composition, and unsupported references from confirmed changes', () => {
    const before = doc({
      '/mixed': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['clean', 'conflict', 'composed', 'external'],
                  properties: {
                    clean: { type: 'string' },
                    conflict: { type: 'string' },
                    composed: { type: 'string' },
                    external: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['clean', 'conflict', 'composed', 'external'],
                    properties: {
                      clean: { type: 'string' },
                      conflict: { type: 'string' },
                      composed: { type: 'string' },
                      external: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/mixed': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['clean', 'conflict', 'composed', 'external'],
                  properties: {
                    clean: { type: 'string', readOnly: true },
                    conflict: { type: 'string', readOnly: true, writeOnly: true },
                    composed: { allOf: [{ type: 'string', readOnly: true }] },
                    external: { $ref: 'https://example.invalid/schema.json' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['clean', 'conflict', 'composed', 'external'],
                    properties: {
                      clean: { type: 'string', writeOnly: true },
                      conflict: { type: 'string', readOnly: true, writeOnly: true },
                      composed: { oneOf: [{ type: 'string', writeOnly: true }] },
                      external: { $ref: '#/components/schemas/Missing' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const req = compareOpenApiRequestReadOnlyFlips(before, after);
    expect(req.status).toBe('inconclusive');
    expect(req.diagnostics).toHaveLength(1);
    expect(req.diagnostics[0]).toMatchObject({
      code: 'request-property-readonly-flip',
      propertyPath: ['clean'],
    });
    expect(req.unresolved.map((u) => [u.code, u.propertyPath])).toEqual([
      ['conflicting-access-flags', ['conflict']],
      ['unresolved-composition', ['composed']],
      ['unsupported-reference', ['external']],
    ]);

    const res = compareOpenApiResponseWriteOnlyFlips(before, after);
    expect(res.status).toBe('inconclusive');
    expect(res.diagnostics).toHaveLength(1);
    expect(res.diagnostics[0]).toMatchObject({
      code: 'response-property-writeonly-flip',
      propertyPath: ['clean'],
    });
    expect(res.unresolved.map((u) => [u.code, u.propertyPath])).toEqual([
      ['conflicting-access-flags', ['conflict']],
      ['unresolved-composition', ['composed']],
      ['unsupported-reference', ['external']],
    ]);
  });

  it('rejects cyclic references, invalid documents, and oversized or cyclic JS graphs', () => {
    const cyclicRefDoc = doc(
      {
        '/node': {
          post: {
            requestBody: {
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Node' },
                },
              },
            },
            responses: { '200': { description: 'OK' } },
          },
        },
      },
      {
        Node: {
          type: 'object',
          properties: {
            next: { $ref: '#/components/schemas/Node' },
          },
        },
      },
    );

    const cyclicResult = compareOpenApiRequestReadOnlyFlips(cyclicRefDoc, cyclicRefDoc);
    expect(cyclicResult.status).toBe('inconclusive');
    expect(cyclicResult.diagnostics).toEqual([]);
    expect(cyclicResult.unresolved[0]).toMatchObject({
      code: 'unsupported-reference',
      propertyPath: ['next'],
    });

    const invalidResult = compareOpenApiResponseWriteOnlyFlips({ openapi: '2.0' }, doc({}));
    expect(invalidResult).toEqual({
      validatorVersion: OPENAPI_RESPONSE_WRITEONLY_FLIP_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
      unresolved: [],
    });

    const cyclicGraph: Record<string, unknown> = {};
    cyclicGraph.self = cyclicGraph;
    expect(() => compareOpenApiRequestReadOnlyFlips(cyclicGraph, doc({}))).toThrow(
      'invalid or oversized input',
    );
    expect(() => compareOpenApiResponseWriteOnlyFlips(doc({}), cyclicGraph)).toThrow(
      'invalid or oversized input',
    );
  });
});

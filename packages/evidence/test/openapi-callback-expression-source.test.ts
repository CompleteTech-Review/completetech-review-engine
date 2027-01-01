import { describe, expect, it } from 'vitest';
import {
  OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION,
  compareOpenApiCallbackExpressionSource,
} from '../src/openapi-callback-expression-source.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const jsonBody = (schema: unknown, extraContent: Record<string, unknown> = {}) => ({
  required: true,
  content: {
    ...extraContent,
    'application/json': { schema },
  },
});
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  ...(required.length > 0 ? { required } : {}),
});
const str = { type: 'string' };
const compare = (before: unknown, after: unknown) =>
  compareOpenApiCallbackExpressionSource(before, after);
const deletedDiagnostic = (details: Record<string, unknown>) => ({
  code: 'callback-expression-source-deleted',
  ...details,
  evidenceLevel: 'static_tool',
});
const optionalDiagnostic = (details: Record<string, unknown>) => ({
  code: 'callback-expression-source-optional',
  ...details,
  evidenceLevel: 'static_tool',
});

describe('offline OpenAPI callback expression source loss', () => {
  it('distinguishes a deleted property from a newly optional property through nested objects', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonBody(
            obj(
              {
                hooks: obj({ notify: str, audit: str }, ['notify', 'audit']),
              },
              ['hooks'],
            ),
          ),
          callbacks: {
            onNotify: {
              '{$request.body#/hooks/notify}': { post: {} },
            },
            onAudit: {
              '{$request.body#/hooks/audit}': { post: {} },
            },
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody(
            obj(
              {
                hooks: obj({ audit: str }, []),
              },
              ['hooks'],
            ),
          ),
          callbacks: {
            onNotify: {
              '{$request.body#/hooks/notify}': { post: {} },
            },
            onAudit: {
              '{$request.body#/hooks/audit}': { post: {} },
            },
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION,
      status: 'complete',
      diagnostics: [
        optionalDiagnostic({
          path: '/orders',
          method: 'post',
          callback: 'onAudit',
          expression: '{$request.body#/hooks/audit}',
          pointer: '/hooks/audit',
        }),
        deletedDiagnostic({
          path: '/orders',
          method: 'post',
          callback: 'onNotify',
          expression: '{$request.body#/hooks/notify}',
          pointer: '/hooks/notify',
        }),
      ],
    });
  });

  it('reports newly optional when a parent object becomes optional while the leaf stays required', () => {
    const make = (rootRequired: string[]) =>
      doc({
        '/jobs': {
          post: {
            requestBody: jsonBody(obj({ hook: obj({ url: str }, ['url']) }, rootRequired)),
            callbacks: {
              onDone: { '{$request.body#/hook/url}': { post: {} } },
            },
          },
        },
      });

    expect(compare(make(['hook']), make([]))).toEqual({
      validatorVersion: OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION,
      status: 'complete',
      diagnostics: [
        optionalDiagnostic({
          path: '/jobs',
          method: 'post',
          callback: 'onDone',
          expression: '{$request.body#/hook/url}',
          pointer: '/hook/url',
        }),
      ],
    });
  });

  it('unescapes JSON Pointer slashes (~1) and tildes (~0 and ~01) in RFC 6901 order', () => {
    const before = doc({
      '/events': {
        post: {
          requestBody: jsonBody(
            obj(
              {
                'a/b': str,
                'm~n': str,
                '~1': str,
              },
              ['a/b', 'm~n', '~1'],
            ),
          ),
          callbacks: {
            slash: { '{$request.body#/a~1b}': { post: {} } },
            tilde: { '{$request.body#/m~0n}': { post: {} } },
            tildeOne: { '{$request.body#/~01}': { post: {} } },
          },
        },
      },
    });
    const after = doc({
      '/events': {
        post: {
          requestBody: jsonBody(obj({ 'm~n': str }, [])),
          callbacks: {
            slash: { '{$request.body#/a~1b}': { post: {} } },
            tilde: { '{$request.body#/m~0n}': { post: {} } },
            tildeOne: { '{$request.body#/~01}': { post: {} } },
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION,
      status: 'complete',
      diagnostics: [
        deletedDiagnostic({
          path: '/events',
          method: 'post',
          callback: 'slash',
          expression: '{$request.body#/a~1b}',
          pointer: '/a~1b',
        }),
        optionalDiagnostic({
          path: '/events',
          method: 'post',
          callback: 'tilde',
          expression: '{$request.body#/m~0n}',
          pointer: '/m~0n',
        }),
        deletedDiagnostic({
          path: '/events',
          method: 'post',
          callback: 'tildeOne',
          expression: '{$request.body#/~01}',
          pointer: '/~01',
        }),
      ],
    });
  });

  it('scopes comparisons by path, method, callback, and expression for siblings sharing names', () => {
    const baseOp = (urlRequired: boolean) => ({
      requestBody: jsonBody(obj({ url: str }, urlRequired ? ['url'] : [])),
      callbacks: {
        hook: {
          '{$request.body#/url}': { post: {} },
        },
      },
    });
    const before = doc({
      '/a': { post: baseOp(true), put: baseOp(true) },
      '/b': { post: baseOp(true) },
    });
    const after = doc({
      '/a': { post: baseOp(false), put: baseOp(true) },
      '/b': { post: { ...baseOp(false), callbacks: {} } },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION,
      status: 'complete',
      diagnostics: [
        optionalDiagnostic({
          path: '/a',
          method: 'post',
          callback: 'hook',
          expression: '{$request.body#/url}',
          pointer: '/url',
        }),
      ],
    });
  });

  it('restricts diagnostics to previously resolved paths and unchanged expressions', () => {
    const before = doc({
      '/a': {
        post: {
          requestBody: jsonBody(obj({ kept: str }, ['kept'])),
          callbacks: {
            unresolved: { '{$request.body#/missing}': { post: {} } },
            changed: { '{$request.body#/kept}': { post: {} } },
          },
        },
      },
      '/removed': {
        post: {
          requestBody: jsonBody(obj({ url: str }, ['url'])),
          callbacks: { hook: { '{$request.body#/url}': { post: {} } } },
        },
      },
    });
    const after = doc({
      '/a': {
        post: {
          requestBody: jsonBody(obj({})),
          callbacks: {
            unresolved: { '{$request.body#/missing}': { post: {} } },
            changed: { 'https://example.com/{$request.body#/kept}': { post: {} } },
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores unrelated media types while checking application/json', () => {
    const make = (schema: unknown) =>
      doc({
        '/upload': {
          post: {
            requestBody: jsonBody(schema, {
              'text/plain': { schema: { type: 'string' } },
              'multipart/form-data': { schema: { $ref: '#/components/schemas/Ignored' } },
            }),
            callbacks: {
              done: { '{$request.body#/url}': { post: {} } },
            },
          },
        },
      });

    expect(compare(make(obj({ url: str }, ['url'])), make(obj({})))).toEqual({
      validatorVersion: OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION,
      status: 'complete',
      diagnostics: [
        deletedDiagnostic({
          path: '/upload',
          method: 'post',
          callback: 'done',
          expression: '{$request.body#/url}',
          pointer: '/url',
        }),
      ],
    });
  });

  it('does not evaluate URLs or invoke callback operations', () => {
    const before = doc({
      '/hooks': {
        post: {
          requestBody: jsonBody(obj({ host: str, path: str }, ['host', 'path'])),
          callbacks: {
            event: {
              'https://{$request.body#/host}/v1/{$request.body#/path}': {
                post: { summary: 'never invoked' },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/hooks': {
        post: {
          requestBody: jsonBody(obj({ host: str }, ['host'])),
          callbacks: {
            event: {
              'https://{$request.body#/host}/v1/{$request.body#/path}': {
                post: { summary: 'never invoked' },
              },
            },
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION,
      status: 'complete',
      diagnostics: [
        deletedDiagnostic({
          path: '/hooks',
          method: 'post',
          callback: 'event',
          expression: 'https://{$request.body#/host}/v1/{$request.body#/path}',
          pointer: '/path',
        }),
      ],
    });
  });

  it('returns inconclusive for malformed pointers, external references, and composed schemas', () => {
    const valid = doc({
      '/ok': {
        post: {
          requestBody: jsonBody(obj({ url: str }, ['url'])),
          callbacks: { hook: { '{$request.body#/url}': { post: {} } } },
        },
      },
    });
    const malformedPointers = [
      '{$request.body#/bad~2escape}',
      '{$request.body#/trailing~}',
      '{$request.body#missing-slash}',
      '{$request.body#}',
      '{$request.body#/unclosed',
    ];
    for (const expression of malformedPointers) {
      const bad = doc({
        '/ok': {
          post: {
            requestBody: jsonBody(obj({ url: str }, ['url'])),
            callbacks: { hook: { [expression]: { post: {} } } },
          },
        },
      });
      expect(compare(bad, valid)).toEqual({
        validatorVersion: OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }

    const unsupported = [
      doc({
        '/ok': {
          post: {
            requestBody: { $ref: 'https://example.com/body.json' },
            callbacks: { hook: { '{$request.body#/url}': { post: {} } } },
          },
        },
      }),
      doc({
        '/ok': {
          post: {
            requestBody: jsonBody({ $ref: '#/components/schemas/Body' }),
            callbacks: { hook: { '{$request.body#/url}': { post: {} } } },
          },
        },
      }),
      doc({
        '/ok': {
          post: {
            requestBody: jsonBody({ allOf: [obj({ url: str }, ['url'])] }),
            callbacks: { hook: { '{$request.body#/url}': { post: {} } } },
          },
        },
      }),
      doc({
        '/ok': {
          post: {
            requestBody: jsonBody({ oneOf: [obj({ url: str }, ['url'])] }),
            callbacks: { hook: { '{$request.body#/url}': { post: {} } } },
          },
        },
      }),
      doc({
        '/ok': {
          post: {
            requestBody: jsonBody({ anyOf: [obj({ url: str }, ['url'])] }),
            callbacks: { hook: { '{$request.body#/url}': { post: {} } } },
          },
        },
      }),
      doc({
        '/ok': {
          post: {
            requestBody: jsonBody(obj({ nested: { $ref: 'https://example.com/nested.json' } })),
            callbacks: { hook: { '{$request.body#/nested/url}': { post: {} } } },
          },
        },
      }),
      doc({
        '/ok': {
          post: {
            requestBody: jsonBody(obj({ url: str }, ['url'])),
            callbacks: { hook: { $ref: 'https://example.com/callback.json' } },
          },
        },
      }),
    ];
    for (const candidate of unsupported) {
      expect(compare(candidate, valid).status).toBe('inconclusive');
      expect(compare(valid, candidate).status).toBe('inconclusive');
    }
  });

  it('produces deterministic diagnostic ordering across key permutations and enforces bounds', () => {
    const make = (pathOrder: string[], callbackOrder: string[], required: boolean) => {
      const paths: Record<string, unknown> = {};
      for (const path of pathOrder) {
        const callbacks: Record<string, unknown> = {};
        for (const name of callbackOrder) {
          callbacks[name] = { '{$request.body#/url}': { post: {} } };
        }
        paths[path] = {
          post: {
            requestBody: jsonBody(obj({ url: str }, required ? ['url'] : [])),
            callbacks,
          },
        };
      }
      return doc(paths);
    };

    const forward = compare(
      make(['/a', '/b'], ['one', 'two'], true),
      make(['/a', '/b'], ['one', 'two'], false),
    );
    const reversed = compare(
      make(['/b', '/a'], ['two', 'one'], true),
      make(['/b', '/a'], ['two', 'one'], false),
    );
    expect(forward).toEqual(reversed);
    expect(
      forward.diagnostics.map((d) => ('path' in d ? `${d.path}:${d.callback}` : d.code)),
    ).toEqual(['/a:one', '/a:two', '/b:one', '/b:two']);

    const cyclic: Record<string, unknown> = { openapi: '3.1.0', paths: {} };
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    expect(() => compare({ openapi: '3.1.0', paths: {}, extra: 'x'.repeat(513) }, doc({}))).toThrow(
      'invalid or oversized input',
    );
  });
});

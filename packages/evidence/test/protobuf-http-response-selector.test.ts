import { describe, expect, it } from 'vitest';
import {
  diffProtobufHttpResponseSelectors,
  PROTOBUF_HTTP_RESPONSE_SELECTOR_VERSION,
  type ProtobufHttpResponseBinding,
  type ProtobufHttpResponseMethod,
} from '../src/protobuf-http-response-selector.js';

const source = (line: number, file = 'proto/service.proto') => ({ file, line });
const binding = (
  verb: string,
  path: string,
  line: number,
  options: { body?: string; responseBody?: string; file?: string } = {},
): ProtobufHttpResponseBinding => ({
  verb,
  path,
  ...(options.body !== undefined ? { body: options.body } : {}),
  ...(options.responseBody !== undefined ? { responseBody: options.responseBody } : {}),
  source: source(line, options.file),
});
const method = (
  name: string,
  primaryHttpBinding?: ProtobufHttpResponseBinding,
  additionalHttpBindings: ProtobufHttpResponseBinding[] = [],
  extra: Partial<ProtobufHttpResponseMethod> = {},
): ProtobufHttpResponseMethod => ({
  name,
  requestType: 'acme.v1.Request',
  responseType: 'acme.v1.Response',
  ...(primaryHttpBinding !== undefined ? { primaryHttpBinding } : {}),
  additionalHttpBindings,
  source: source(1),
  ...extra,
});
const service = (fullName: string, methods: object[], extra: object = {}) => ({
  fullName,
  methods,
  ...extra,
});
const inventory = (
  services: object[],
  status: 'complete' | 'incomplete' | 'unknown' = 'complete',
) => ({
  status,
  services,
});
const diff = (before: unknown, after: unknown) =>
  diffProtobufHttpResponseSelectors({ before, after } as never);

describe('protobuf HTTP response_body selector comparison', () => {
  it('matches bindings across primary and additional positions and ignores reorder and primary promotion', () => {
    const a = binding('GET', '/v1/items/{id}', 10, { responseBody: 'item' });
    const b = binding('POST', '/v1/items:lookup', 11, { body: 'query', responseBody: 'items' });
    const c = binding('GET', '/v1/items/{id}:raw', 12, { responseBody: '' });
    const before = inventory([service('acme.v1.Items', [method('Get', a, [b, c])])]);
    const after = inventory([
      service('acme.v1.Items', [
        method(
          'Get',
          binding('POST', '/v1/items:lookup', 21, { body: 'query', responseBody: 'items' }),
          [
            binding('GET', '/v1/items/{id}:raw', 22, { responseBody: '' }),
            binding('GET', '/v1/items/{id}', 20, { responseBody: 'item' }),
          ],
        ),
      ]),
    ]);

    expect(diff(before, after)).toEqual({
      validatorVersion: PROTOBUF_HTTP_RESPONSE_SELECTOR_VERSION,
      status: 'compared',
      diagnostics: [],
    });
  });

  it('reports whole-to-field, field-to-whole, and field-to-field changes even when request body is unchanged', () => {
    const before = inventory([
      service('acme.v1.Items', [
        method(
          'Update',
          binding('PATCH', '/v1/items/{id}', 10, { body: 'item', responseBody: '' }),
          [
            binding('PUT', '/v1/items/{id}', 11, { body: 'item', responseBody: 'item' }),
            binding('POST', '/v1/items/{id}:apply', 12, { body: '*', responseBody: 'result' }),
          ],
        ),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method(
          'Update',
          binding('PATCH', '/v1/items/{id}', 20, { body: 'item', responseBody: 'item' }),
          [
            binding('PUT', '/v1/items/{id}', 21, { body: 'item', responseBody: '' }),
            binding('POST', '/v1/items/{id}:apply', 22, { body: '*', responseBody: 'payload' }),
          ],
        ),
      ]),
    ]);

    expect(diff(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [
        {
          code: 'changed-response-body-selector',
          changeKind: 'whole-to-field',
          fullName: 'acme.v1.Items',
          methodName: 'Update',
          verb: 'PATCH',
          path: '/v1/items/{id}',
          beforeResponseBody: '',
          afterResponseBody: 'item',
          beforeSource: source(10),
          afterSource: source(20),
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-response-body-selector',
          changeKind: 'field-to-field',
          fullName: 'acme.v1.Items',
          methodName: 'Update',
          verb: 'POST',
          path: '/v1/items/{id}:apply',
          beforeResponseBody: 'result',
          afterResponseBody: 'payload',
          beforeSource: source(12),
          afterSource: source(22),
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-response-body-selector',
          changeKind: 'field-to-whole',
          fullName: 'acme.v1.Items',
          methodName: 'Update',
          verb: 'PUT',
          path: '/v1/items/{id}',
          beforeResponseBody: 'item',
          afterResponseBody: '',
          beforeSource: source(11),
          afterSource: source(21),
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats omitted responseBody and explicitly empty responseBody as equivalent whole-response projection', () => {
    const before = inventory([
      service('acme.v1.Items', [
        method('Get', binding('GET', '/v1/items/{id}', 10), [
          binding('GET', '/v1/items/{id}:detail', 11, { responseBody: '' }),
        ]),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method('Get', binding('GET', '/v1/items/{id}', 20, { responseBody: '' }), [
          binding('GET', '/v1/items/{id}:detail', 21),
        ]),
      ]),
    ]);

    expect(diff(before, after).diagnostics).toEqual([]);
  });

  it('reports movement between omitted responseBody and a selected field with source refs on both sides', () => {
    const before = inventory([
      service('acme.v1.Items', [
        method('Get', binding('GET', '/v1/items/{id}', 10, { file: 'proto/before.proto' }), [
          binding('GET', '/v1/items/{id}:alt', 11, {
            responseBody: 'item',
            file: 'proto/before.proto',
          }),
        ]),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method(
          'Get',
          binding('GET', '/v1/items/{id}', 20, {
            responseBody: 'item',
            file: 'proto/after.proto',
          }),
          [binding('GET', '/v1/items/{id}:alt', 21, { file: 'proto/after.proto' })],
        ),
      ]),
    ]);

    expect(diff(before, after).diagnostics).toEqual([
      {
        code: 'changed-response-body-selector',
        changeKind: 'whole-to-field',
        fullName: 'acme.v1.Items',
        methodName: 'Get',
        verb: 'GET',
        path: '/v1/items/{id}',
        beforeResponseBody: '',
        afterResponseBody: 'item',
        beforeSource: source(10, 'proto/before.proto'),
        afterSource: source(20, 'proto/after.proto'),
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-response-body-selector',
        changeKind: 'field-to-whole',
        fullName: 'acme.v1.Items',
        methodName: 'Get',
        verb: 'GET',
        path: '/v1/items/{id}:alt',
        beforeResponseBody: 'item',
        afterResponseBody: '',
        beforeSource: source(11, 'proto/before.proto'),
        afterSource: source(21, 'proto/after.proto'),
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('distinguishes identical method names in different services and skips changed RPC signatures', () => {
    const before = inventory([
      service('alpha.v1.Items', [
        method('Get', binding('GET', '/v1/items/{id}', 2, { responseBody: 'item' })),
      ]),
      service('beta.v1.Items', [
        method('Get', binding('GET', '/v1/items/{id}', 3, { responseBody: 'item' })),
      ]),
      service('gamma.v1.Items', [
        method('Get', binding('GET', '/v1/items/{id}', 4, { responseBody: 'item' })),
      ]),
    ]);
    const after = inventory([
      service('beta.v1.Items', [
        method('Get', binding('GET', '/v1/items/{id}', 13, { responseBody: 'data' })),
      ]),
      service('alpha.v1.Items', [
        method('Get', binding('GET', '/v1/items/{id}', 12, { responseBody: 'item' })),
      ]),
      service('gamma.v1.Items', [
        method('Get', binding('GET', '/v1/items/{id}', 14, { responseBody: 'data' }), [], {
          responseType: 'acme.v2.Response',
        }),
      ]),
    ]);

    expect(diff(before, after).diagnostics).toEqual([
      {
        code: 'changed-response-body-selector',
        changeKind: 'field-to-field',
        fullName: 'beta.v1.Items',
        methodName: 'Get',
        verb: 'GET',
        path: '/v1/items/{id}',
        beforeResponseBody: 'item',
        afterResponseBody: 'data',
        beforeSource: source(3),
        afterSource: source(13),
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports omitted source references cleanly when callers do not supply them', () => {
    const before = inventory([
      service('acme.v1.Items', [
        method('Get', { verb: 'GET', path: '/v1/items/{id}', responseBody: 'item' }),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method('Get', { verb: 'GET', path: '/v1/items/{id}', responseBody: 'payload' }),
      ]),
    ]);

    expect(diff(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [
        {
          code: 'changed-response-body-selector',
          changeKind: 'field-to-field',
          fullName: 'acme.v1.Items',
          methodName: 'Get',
          verb: 'GET',
          path: '/v1/items/{id}',
          beforeResponseBody: 'item',
          afterResponseBody: 'payload',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('marks incomplete and unknown descriptor inventories inconclusive while preserving observed selector changes', () => {
    const beforeService = service('acme.v1.Items', [
      method('Get', binding('GET', '/v1/items/{id}', 10, { responseBody: 'item' })),
    ]);
    const afterService = service('acme.v1.Items', [
      method('Get', binding('GET', '/v1/items/{id}', 20, { responseBody: 'data' })),
    ]);
    const expectedChange = {
      code: 'changed-response-body-selector',
      changeKind: 'field-to-field',
      fullName: 'acme.v1.Items',
      methodName: 'Get',
      verb: 'GET',
      path: '/v1/items/{id}',
      beforeResponseBody: 'item',
      afterResponseBody: 'data',
      beforeSource: source(10),
      afterSource: source(20),
      evidenceLevel: 'static_tool',
    };

    const incompleteBefore = diff(
      inventory([beforeService], 'incomplete'),
      inventory([afterService], 'complete'),
    );
    expect(incompleteBefore.status).toBe('inconclusive');
    expect(incompleteBefore.diagnostics).toEqual([
      { code: 'inventory-incomplete', side: 'before', evidenceLevel: 'static_tool' },
      expectedChange,
    ]);

    const unknownAfter = diff(
      inventory([beforeService], 'complete'),
      inventory([afterService], 'unknown'),
    );
    expect(unknownAfter.status).toBe('inconclusive');
    expect(unknownAfter.diagnostics).toEqual([
      { code: 'inventory-unknown', side: 'after', evidenceLevel: 'static_tool' },
      expectedChange,
    ]);

    const incompleteSvc = diff(
      inventory([service('acme.v1.Items', beforeService.methods, { incomplete: true })]),
      inventory([afterService]),
    );
    expect(incompleteSvc.status).toBe('inconclusive');
    expect(incompleteSvc.diagnostics).toEqual([
      {
        code: 'incomplete-service',
        fullName: 'acme.v1.Items',
        side: 'before',
        evidenceLevel: 'static_tool',
      },
      expectedChange,
    ]);
  });

  it('rejects duplicate verb/path routes within a method as ambiguous', () => {
    const duplicatePrimary = inventory([
      service('acme.v1.Items', [
        method('Get', binding('GET', '/v1/items/{id}', 10, { responseBody: 'a' }), [
          binding('GET', '/v1/items/{id}', 11, { responseBody: 'b' }),
        ]),
      ]),
    ]);
    const duplicateAdditional = inventory([
      service('acme.v1.Items', [
        method('Get', binding('POST', '/v1/items', 10), [
          binding('GET', '/v1/items/{id}', 11, { responseBody: 'a' }),
          binding('GET', '/v1/items/{id}', 12, { responseBody: 'b' }),
        ]),
      ]),
    ]);
    const clean = inventory([
      service('acme.v1.Items', [method('Get', binding('GET', '/v1/items/{id}', 10))]),
    ]);

    expect(() => diff(duplicatePrimary, clean)).toThrow('invalid normalized input');
    expect(() => diff(clean, duplicateAdditional)).toThrow('invalid normalized input');
  });

  it('bounds and validates bindings, selectors, sparse arrays, and source references', () => {
    const invalidBindings: unknown[] = [
      { verb: 'get', path: '/v1/items', responseBody: '' },
      { verb: 'GET', path: 'v1/items', responseBody: '' },
      { verb: 'GET', path: '/v1/items?a=1', responseBody: '' },
      { verb: 'GET', path: '/v1/items', body: 4 },
      { verb: 'GET', path: '/v1/items', responseBody: 4 },
      { verb: 'GET', path: '/v1/items', responseBody: 'a'.repeat(257) },
      { verb: 'GET', path: '/v1/items', responseBody: 'bad\nselector' },
      { verb: 'GET', path: '/v1/items', responseBody: '', source: { file: '../x.proto', line: 1 } },
      { verb: 'GET', path: '/v1/items', responseBody: '', source: { file: 'x.proto', line: 0 } },
    ];
    for (const bad of invalidBindings) {
      expect(() =>
        diff(inventory([service('acme.v1.S', [method('Call', bad as never)])]), inventory([])),
      ).toThrow('invalid normalized input');
    }

    const sparse = new Array<ProtobufHttpResponseBinding>(2);
    sparse[1] = binding('GET', '/v1/items', 10);
    expect(() =>
      diff(inventory([service('acme.v1.S', [method('Call', undefined, sparse)])]), inventory([])),
    ).toThrow('invalid normalized input');
  });
});

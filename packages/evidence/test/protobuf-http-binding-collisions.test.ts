import { describe, expect, it } from 'vitest';
import {
  diffProtobufHttpBindingCollisions,
  PROTOBUF_HTTP_BINDING_COLLISIONS_VERSION,
  type ProtobufRpcHttpBinding,
  type ProtobufRpcHttpMethod,
} from '../src/protobuf-http-binding-collisions.js';

const source = (file: string, line: number) => ({ file, line });
const binding = (
  verb: string,
  path: string,
  body: string,
  file: string,
  line: number,
): ProtobufRpcHttpBinding => ({
  verb,
  path,
  body,
  source: source(file, line),
});
const method = (
  name: string,
  primaryHttpBinding?: ProtobufRpcHttpBinding,
  additionalHttpBindings: ProtobufRpcHttpBinding[] = [],
  extra: Partial<ProtobufRpcHttpMethod> = {},
): ProtobufRpcHttpMethod => ({
  name,
  requestType: 'acme.v1.Request',
  responseType: 'acme.v1.Response',
  ...(primaryHttpBinding ? { primaryHttpBinding } : {}),
  additionalHttpBindings,
  source: source('proto/service.proto', 1),
  ...extra,
});
const service = (fullName: string, methods: ProtobufRpcHttpMethod[], extra: object = {}) => ({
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
const compare = (before: unknown, after: unknown) =>
  diffProtobufHttpBindingCollisions({ before, after } as never);

describe('protobuf HTTP binding collisions', () => {
  it('reports newly shared routes across services when placeholders are renamed', () => {
    const before = inventory([
      service('acme.v1.Items', [
        method('GetItem', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10)),
      ]),
      service('acme.v1.Assets', [
        method('GetAsset', binding('GET', '/v1/assets/{asset_id}', '', 'proto/assets.proto', 20)),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method('GetItem', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10)),
      ]),
      service('acme.v1.Assets', [
        method('GetAsset', binding('GET', '/v1/items/{item_id}', '', 'proto/assets.proto', 25)),
      ]),
    ]);

    expect(compare(before, after)).toEqual({
      validatorVersion: PROTOBUF_HTTP_BINDING_COLLISIONS_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'http-binding-collision',
          verb: 'GET',
          normalizedPath: '/v1/items/{}',
          bindings: [
            {
              fullName: 'acme.v1.Assets',
              methodName: 'GetAsset',
              position: 'primary',
              path: '/v1/items/{item_id}',
              body: '',
              source: source('proto/assets.proto', 25),
            },
            {
              fullName: 'acme.v1.Items',
              methodName: 'GetItem',
              position: 'primary',
              path: '/v1/items/{id}',
              body: '',
              source: source('proto/items.proto', 10),
            },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not report collisions between renamed placeholder duplicates on the same RPC', () => {
    const before = inventory([
      service('acme.v1.Items', [
        method('GetItem', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10)),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method('GetItem', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10), [
          binding('GET', '/v1/items/{item_id}', '', 'proto/items.proto', 11),
        ]),
      ]),
    ]);

    expect(compare(before, after)).toEqual({
      validatorVersion: PROTOBUF_HTTP_BINDING_COLLISIONS_VERSION,
      status: 'compared',
      diagnostics: [],
    });
  });

  it('detects collisions between additional and primary bindings across distinct RPCs', () => {
    const before = inventory([
      service('acme.v1.Items', [
        method('GetItem', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10)),
        method('FindItem', binding('GET', '/v1/search/{q}', '', 'proto/items.proto', 20)),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method('GetItem', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10)),
        method('FindItem', binding('GET', '/v1/search/{q}', '', 'proto/items.proto', 20), [
          binding('GET', '/v1/items/{lookup_id}', '', 'proto/items.proto', 22),
        ]),
      ]),
    ]);

    const result = compare(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'http-binding-collision',
        verb: 'GET',
        normalizedPath: '/v1/items/{}',
        bindings: [
          {
            fullName: 'acme.v1.Items',
            methodName: 'FindItem',
            position: 'additional',
            path: '/v1/items/{lookup_id}',
            body: '',
            source: source('proto/items.proto', 22),
          },
          {
            fullName: 'acme.v1.Items',
            methodName: 'GetItem',
            position: 'primary',
            path: '/v1/items/{id}',
            body: '',
            source: source('proto/items.proto', 10),
          },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('preserves verb, literal case, and path boundaries', () => {
    const before = inventory([]);
    const after = inventory([
      service('acme.v1.Items', [
        method('GetItem', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10)),
        method('DeleteItem', binding('DELETE', '/v1/items/{id}', '', 'proto/items.proto', 11)),
        method('GetItemsUpper', binding('GET', '/v1/Items/{id}', '', 'proto/items.proto', 12)),
        method(
          'GetItemTrailingSlash',
          binding('GET', '/v1/items/{id}/', '', 'proto/items.proto', 13),
        ),
        method(
          'GetItemDoubleSlash',
          binding('GET', '/v1//items/{id}', '', 'proto/items.proto', 14),
        ),
      ]),
    ]);

    expect(compare(before, after)).toEqual({
      validatorVersion: PROTOBUF_HTTP_BINDING_COLLISIONS_VERSION,
      status: 'compared',
      diagnostics: [],
    });
  });

  it('ignores pre-existing collisions and reports only newly introduced collisions', () => {
    const before = inventory([
      service('acme.v1.Items', [
        method('GetA', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10)),
        method('GetB', binding('GET', '/v1/items/{item_id}', '', 'proto/items.proto', 11)),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method('GetA', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10)),
        method('GetB', binding('GET', '/v1/items/{item_id}', '', 'proto/items.proto', 11)),
        method('GetC', binding('GET', '/v1/items/{key}', '', 'proto/items.proto', 12)),
      ]),
    ]);

    const result = compare(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toHaveLength(2);
    expect(
      result.diagnostics.map((d) =>
        d.code === 'http-binding-collision'
          ? d.bindings.map((b) => `${b.fullName}.${b.methodName}`)
          : [],
      ),
    ).toEqual([
      ['acme.v1.Items.GetA', 'acme.v1.Items.GetC'],
      ['acme.v1.Items.GetB', 'acme.v1.Items.GetC'],
    ]);
  });

  it('leaves custom verbs and wildcard templates inconclusive', () => {
    const before = inventory([
      service('acme.v1.Items', [
        method('Archive', binding('POST', '/v1/items/{id}:archive', '*', 'proto/items.proto', 10)),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method('Archive', binding('POST', '/v1/items/{id}:archive', '*', 'proto/items.proto', 10)),
        method('CatchAll', binding('GET', '/v1/{name=items/*}', '', 'proto/items.proto', 15), [
          binding('GET', '/v1/{path=**}', '', 'proto/items.proto', 16),
        ]),
      ]),
    ]);

    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'unsupported-binding-template',
          reason: 'custom-verb',
          side: 'before',
          fullName: 'acme.v1.Items',
          methodName: 'Archive',
          path: '/v1/items/{id}:archive',
          evidenceLevel: 'static_tool',
        }),
        expect.objectContaining({
          code: 'unsupported-binding-template',
          reason: 'wildcard-template',
          side: 'after',
          fullName: 'acme.v1.Items',
          methodName: 'CatchAll',
          position: 'primary',
          path: '/v1/{name=items/*}',
          evidenceLevel: 'static_tool',
        }),
        expect.objectContaining({
          code: 'unsupported-binding-template',
          reason: 'wildcard-template',
          side: 'after',
          fullName: 'acme.v1.Items',
          methodName: 'CatchAll',
          position: 'additional',
          path: '/v1/{path=**}',
          evidenceLevel: 'static_tool',
        }),
      ]),
    );
  });

  it('leaves incomplete or unknown inventories inconclusive and suppresses unprovable new claims', () => {
    const beforeServices = [
      service('acme.v1.Items', [
        method('GetA', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10)),
      ]),
    ];
    const afterServices = [
      service('acme.v1.Items', [
        method('GetA', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10)),
        method('GetB', binding('GET', '/v1/items/{item_id}', '', 'proto/items.proto', 11)),
      ]),
    ];

    const incompleteBefore = compare(
      inventory(beforeServices, 'incomplete'),
      inventory(afterServices, 'complete'),
    );
    expect(incompleteBefore.status).toBe('inconclusive');
    expect(incompleteBefore.diagnostics).toEqual([
      { code: 'inventory-incomplete', side: 'before', evidenceLevel: 'static_tool' },
    ]);

    const unknownAfter = compare(
      inventory(beforeServices, 'complete'),
      inventory(afterServices, 'unknown'),
    );
    expect(unknownAfter.status).toBe('inconclusive');
    expect(unknownAfter.diagnostics).toEqual(
      expect.arrayContaining([
        { code: 'inventory-unknown', side: 'after', evidenceLevel: 'static_tool' },
        expect.objectContaining({
          code: 'http-binding-collision',
          verb: 'GET',
          normalizedPath: '/v1/items/{}',
        }),
      ]),
    );
  });

  it('suppresses new collision claims involving an incomplete service in before', () => {
    const before = inventory([
      service(
        'acme.v1.Items',
        [method('GetA', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10))],
        { incomplete: true },
      ),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method('GetA', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10)),
        method('GetB', binding('GET', '/v1/items/{item_id}', '', 'proto/items.proto', 11)),
      ]),
    ]);

    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-service',
        fullName: 'acme.v1.Items',
        side: 'before',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('validates input shape and rejects duplicate exact routes on the same RPC', () => {
    const duplicate = inventory([
      service('acme.v1.Items', [
        method('GetA', binding('GET', '/v1/items/{id}', '', 'proto/items.proto', 10), [
          binding('GET', '/v1/items/{id}', 'body', 'proto/items.proto', 11),
        ]),
      ]),
    ]);
    expect(() => compare(duplicate, inventory([]))).toThrow('invalid normalized input');

    const badVerb = inventory([
      service('acme.v1.Items', [
        method('GetA', binding('get', '/v1/items/{id}', '', 'proto/items.proto', 10)),
      ]),
    ]);
    expect(() => compare(badVerb, inventory([]))).toThrow('invalid normalized input');

    const badSource = inventory([
      service('acme.v1.Items', [
        method('GetA', {
          verb: 'GET',
          path: '/v1/items/{id}',
          body: '',
          source: { file: '../escape.proto', line: 1 },
        }),
      ]),
    ]);
    expect(() => compare(badSource, inventory([]))).toThrow('invalid normalized input');
  });

  it('keeps unsupported nested-field or malformed placeholder syntax inconclusive', () => {
    const after = inventory([
      service('acme.v1.Items', [
        method('Weird', binding('GET', '/v1/items/prefix-{id}', '', 'proto/items.proto', 10)),
      ]),
    ]);
    const result = compare(inventory([]), after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-binding-template',
        reason: 'unsupported-template',
        side: 'after',
        fullName: 'acme.v1.Items',
        methodName: 'Weird',
        position: 'primary',
        verb: 'GET',
        path: '/v1/items/prefix-{id}',
        source: source('proto/items.proto', 10),
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});

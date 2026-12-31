import { describe, expect, it } from 'vitest';
import type {
  ProtobufFieldMaskField,
  ProtobufFieldMaskInventory,
  ProtobufFieldMaskMessage,
} from '../src/protobuf-field-mask-paths.js';
import { diffProtobufHttpSelectorReach } from '../src/protobuf-http-selector-reach.js';
import type {
  ProtobufRpcHttpBinding,
  ProtobufRpcHttpInventory,
  ProtobufRpcHttpMethod,
} from '../src/protobuf-rpc-http-binding-loss.js';

const requestType = 'shop.Request';
const source = (line: number) => ({ file: 'proto/shop.proto', line });
const binding = (
  body = 'item.display_name',
  path = '/items',
  line = 10,
): ProtobufRpcHttpBinding => ({
  verb: 'POST',
  path,
  body,
  source: source(line),
});
const method = (extra: Partial<ProtobufRpcHttpMethod> = {}): ProtobufRpcHttpMethod => ({
  name: 'Save',
  requestType,
  responseType: 'shop.Response',
  primaryHttpBinding: binding(),
  ...extra,
});
const rpcs = (...methods: ProtobufRpcHttpMethod[]): ProtobufRpcHttpInventory => ({
  status: 'complete',
  services: [{ fullName: 'shop.Items', methods }],
});
const messages = (...entries: ProtobufFieldMaskMessage[]): ProtobufFieldMaskInventory => ({
  status: 'complete',
  messages: entries,
});
const item: ProtobufFieldMaskField = {
  name: 'item',
  number: 1,
  kind: 'message',
  messageType: 'common.Item',
  repeated: false,
};
const request = { fullName: requestType, fields: [item] };
const detail = (name: string): ProtobufFieldMaskMessage => ({
  fullName: 'common.Item',
  fields: [{ name, number: 7, kind: 'scalar', repeated: false }],
});
const original = messages(request, detail('display_name'));
const renamed = messages(request, detail('title'));
const input = {
  beforeRpcs: rpcs(method()),
  afterRpcs: rpcs(method({ primaryHttpBinding: binding('item.display_name', '/items', 20) })),
  beforeMessages: original,
  afterMessages: renamed,
};
const compare = (changes: Partial<typeof input> = {}) =>
  diffProtobufHttpSelectorReach({ ...input, ...changes });

describe('offline protobuf HTTP body selector reachability', () => {
  it('reports a nested rename at the same tag with both annotation locations', () => {
    expect(compare()).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [
        {
          code: 'broken-body-selector',
          fullName: 'shop.Items',
          methodName: 'Save',
          requestType,
          beforeBinding: 'primary',
          afterBinding: 'primary',
          verb: 'POST',
          path: '/items',
          body: 'item.display_name',
          beforeSource: source(10),
          afterSource: source(20),
          reason: 'missing-field',
          parentMessage: 'common.Item',
          segment: 'display_name',
          segmentIndex: 1,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('stops at the first scalar intermediate and keeps its source separate from the binding', () => {
    const scalar = {
      name: 'item',
      number: 1,
      kind: 'scalar',
      repeated: false,
      source: source(40),
    } as const;
    expect(
      compare({ afterMessages: messages({ ...request, fields: [scalar] }) }).diagnostics,
    ).toMatchObject([
      {
        code: 'broken-body-selector',
        reason: 'non-message-intermediate',
        parentMessage: requestType,
        segment: 'item',
        segmentIndex: 0,
        afterSource: source(20),
        afterFieldSource: source(40),
      },
    ]);
  });

  it('attributes a shared path to each retained route across promotions and reordering', () => {
    const a = binding('item.display_name', '/a', 12);
    const z = binding('item.display_name', '/z', 13);
    const save = method({ additionalHttpBindings: [z, a] });
    const promoted = method({ primaryHttpBinding: a, additionalHttpBindings: [binding(), z] });
    const copy = method({ name: 'Copy' });
    const other = { fullName: 'other.Items', methods: [method()] };
    const services = [other, ...rpcs(save, copy).services];
    const beforeRpcs = { status: 'complete', services } as const;
    const afterRpcs = { ...beforeRpcs, services: [...rpcs(copy, promoted).services, other] };
    const result = compare({ beforeRpcs, afterRpcs });
    expect(result.diagnostics).toMatchObject([
      { fullName: 'other.Items', methodName: 'Save', path: '/items' },
      { fullName: 'shop.Items', methodName: 'Copy', path: '/items' },
      {
        methodName: 'Save',
        path: '/a',
        beforeBinding: 'additional',
        afterBinding: 'primary',
        beforeSource: source(12),
      },
      { methodName: 'Save', path: '/items', beforeBinding: 'primary', afterBinding: 'additional' },
      { methodName: 'Save', path: '/z', beforeBinding: 'additional', afterBinding: 'additional' },
    ]);
    expect(
      compare({
        beforeRpcs: {
          ...beforeRpcs,
          services: [...rpcs(copy, method({ additionalHttpBindings: [a, z] })).services, other],
        },
        afterRpcs,
        afterMessages: messages(detail('title'), request),
      }),
    ).toEqual(result);
  });

  it('keeps different request roots and different selectors independent', () => {
    const save = method({
      primaryHttpBinding: binding('item'),
      additionalHttpBindings: [{ verb: 'POST', path: '/save', body: 'item.display_name' }],
    });
    const routes = rpcs(save, method({ name: 'Copy', requestType: 'other.Request' }));
    const other = { fullName: 'other.Request', fields: [{ ...item, messageType: 'other.Item' }] };
    const otherItem = { ...detail('display_name'), fullName: 'other.Item' };
    const result = compare({
      beforeRpcs: routes,
      afterRpcs: routes,
      beforeMessages: messages(...original.messages, other, otherItem),
      afterMessages: messages(...renamed.messages, other, otherItem),
    });
    expect(result.diagnostics).toMatchObject([
      {
        methodName: 'Save',
        path: '/save',
        code: 'broken-body-selector',
        afterBinding: 'additional',
      },
    ]);
    expect(result.diagnostics[0]).not.toHaveProperty('beforeSource');
    expect(result.diagnostics[0]).not.toHaveProperty('afterSource');
  });

  it('retains only validated source coordinates and marks incomplete services', () => {
    const location = { ...source(42), extra: 'ignored' };
    const beforeRpcs = rpcs(method({ primaryHttpBinding: { ...binding(), source: location } }));
    const afterRpcs = {
      ...input.afterRpcs,
      services: [{ fullName: 'shop.Items', incomplete: true, methods: [method()] }],
    };
    const result = compare({ beforeRpcs, afterRpcs });
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        { code: 'incomplete-service', fullName: 'shop.Items', side: 'after' },
        { code: 'broken-body-selector' },
      ],
    });
    location.line = 99;
    expect(result.diagnostics[1]).toHaveProperty('beforeSource', source(42));
  });

  it('needs no descriptors for wildcard and empty selectors', () => {
    const routes = rpcs(
      method({ primaryHttpBinding: binding('*'), additionalHttpBindings: [binding('', '/empty')] }),
    );
    expect(
      compare({
        beforeRpcs: routes,
        afterRpcs: routes,
        beforeMessages: messages(),
        afterMessages: messages(),
      }),
    ).toMatchObject({ status: 'compared', diagnostics: [] });
  });

  it('ignores previously invalid selectors and accepts a repeated terminal field', () => {
    expect(compare({ beforeMessages: renamed }).diagnostics).toEqual([]);
    const routes = rpcs(method({ primaryHttpBinding: binding('item') }));
    const repeated = messages({ ...request, fields: [{ ...item, repeated: true }] });
    expect(
      compare({ beforeRpcs: routes, afterRpcs: routes, afterMessages: repeated }),
    ).toMatchObject({ status: 'compared', diagnostics: [] });
    expect(compare({ afterMessages: repeated }).diagnostics).toMatchObject([
      { reason: 'repeated-intermediate', segment: 'item' },
    ]);
  });

  it('skips changed signatures, methods, services, routes and selector text', () => {
    for (const afterRpcs of [
      rpcs(),
      rpcs(method({ name: 'Replace' })),
      rpcs(method({ requestType: 'other.Request' })),
      rpcs(method({ responseType: 'other.Response' })),
      rpcs(method({ clientStreaming: true })),
      rpcs(method({ serverStreaming: true })),
      rpcs(method({ primaryHttpBinding: binding('item.missing') })),
      rpcs(method({ primaryHttpBinding: binding('item.display_name', '/new') })),
      rpcs(method({ primaryHttpBinding: { ...binding(), verb: 'PUT' } })),
      { ...input.afterRpcs, services: [{ fullName: 'other.Items', methods: [method()] }] },
    ]) {
      expect(compare({ afterRpcs, afterMessages: messages() })).toMatchObject({
        status: 'compared',
        diagnostics: [],
      });
    }
  });

  it('walks a recursive message only as far as the explicit path', () => {
    const recursive = { ...item, name: 'next', number: 2, messageType: requestType };
    const root = { ...request, fields: [item, recursive] };
    const routes = rpcs(
      method({ primaryHttpBinding: binding('next.'.repeat(30) + 'item.display_name') }),
    );
    expect(
      compare({
        beforeRpcs: routes,
        afterRpcs: routes,
        beforeMessages: messages(root, detail('display_name')),
        afterMessages: messages(root, detail('title')),
      }).diagnostics,
    ).toMatchObject([{ segmentIndex: 31, segment: 'display_name', reason: 'missing-field' }]);
  });

  it.each(['before', 'after'] as const)(
    'treats an unavailable %s import as inconclusive',
    (side) => {
      const partial = messages(request, { ...detail('display_name'), fullName: 'other.Item' });
      expect(
        compare(side === 'before' ? { beforeMessages: partial } : { afterMessages: partial }),
      ).toMatchObject({
        status: 'inconclusive',
        diagnostics: [
          {
            code: 'missing-descriptor',
            side,
            messageFullName: 'common.Item',
            segment: 'display_name',
            fullName: 'shop.Items',
            methodName: 'Save',
            path: '/items',
            body: 'item.display_name',
            beforeSource: source(10),
            afterSource: source(20),
            evidenceLevel: 'static_tool',
          },
        ],
      });
    },
  );

  it('separates inventory and descriptor gaps from lost selectors', () => {
    expect(
      compare({
        beforeRpcs: { ...input.beforeRpcs, status: 'unknown' },
        afterMessages: { ...renamed, status: 'incomplete' },
      }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        { code: 'inventory-unknown', inventory: 'rpcs', side: 'before' },
        { code: 'inventory-incomplete', inventory: 'messages', side: 'after' },
        { code: 'incomplete-message', side: 'after', messageFullName: 'common.Item' },
      ],
    });
    expect(compare({ afterMessages: messages() })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'missing-root-message', side: 'after', requestType }],
    });
    expect(compare({ beforeMessages: messages({ ...request, incomplete: true }) })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-message', side: 'before', messageFullName: requestType }],
    });
  });

  it('rejects malformed or ambiguous inputs even for unmatched routes', () => {
    for (const bad of [
      ...['.item', 'item..id', 'item.*', 'x'.repeat(257), 'x.'.repeat(32) + 'x'].map((body) =>
        binding(body),
      ),
      { ...binding(), source: { file: '../outside.proto', line: 2 } },
      { ...binding(), verb: 'post' },
      { ...binding(), path: '/items?query' },
    ]) {
      expect(() =>
        compare({ beforeRpcs: rpcs(method({ name: 'Old', primaryHttpBinding: bad })) }),
      ).toThrow('invalid normalized input');
    }
    for (const additionalHttpBindings of [
      [binding()],
      null as never,
      new Array<ProtobufRpcHttpBinding>(1),
      Array.from({ length: 1001 }, (_, i) => binding('*', '/extra/' + i)),
    ]) {
      expect(() => compare({ afterRpcs: rpcs(method({ additionalHttpBindings })) })).toThrow(
        'invalid normalized input',
      );
    }
    expect(() =>
      compare({ afterMessages: messages({ ...request, fields: [item, item] }) }),
    ).toThrow('invalid normalized input');
  });
});

import { describe, expect, it } from 'vitest';
import {
  diffProtobufRpcHttpBindingLoss,
  type ProtobufRpcHttpBinding,
  type ProtobufRpcHttpMethod,
} from '../src/protobuf-rpc-http-binding-loss.js';

const source = (line: number) => ({ file: 'proto/service.proto', line });
const binding = (
  verb: string,
  path: string,
  body: string,
  line: number,
): ProtobufRpcHttpBinding => ({
  verb,
  path,
  body,
  source: source(line),
});
const method = (
  name: string,
  primaryHttpBinding: ProtobufRpcHttpBinding,
  additionalHttpBindings: ProtobufRpcHttpBinding[] = [],
  extra: Partial<ProtobufRpcHttpMethod> = {},
): ProtobufRpcHttpMethod => ({
  name,
  requestType: 'acme.v1.Request',
  responseType: 'acme.v1.Response',
  primaryHttpBinding,
  additionalHttpBindings,
  source: source(1),
  ...extra,
});
const methodWithoutSource = (
  name: string,
  primaryHttpBinding: ProtobufRpcHttpBinding,
  additionalHttpBindings: ProtobufRpcHttpBinding[] = [],
): ProtobufRpcHttpMethod => {
  const { source: _source, ...withoutSource } = method(
    name,
    primaryHttpBinding,
    additionalHttpBindings,
  );
  return withoutSource;
};
const inventory = (
  services: object[],
  status: 'complete' | 'incomplete' | 'unknown' = 'complete',
) => ({
  status,
  services,
});
const service = (fullName: string, methods: object[], extra: object = {}) => ({
  fullName,
  methods,
  ...extra,
});
const diff = (before: unknown, after: unknown) =>
  diffProtobufRpcHttpBindingLoss({ before, after } as never);

describe('protobuf RPC HTTP binding loss', () => {
  it('matches bindings across primary and additional positions and ignores reordering and promotion', () => {
    const a = binding('GET', '/v1/items/{id}', '', 10);
    const b = binding('POST', '/v1/items:lookup', 'query', 11);
    const before = inventory([service('acme.v1.Items', [method('Get', a, [b])])]);
    const after = inventory([service('acme.v1.Items', [method('Get', b, [a])])]);
    expect(diff(before, after).diagnostics).toEqual([]);
  });

  it('reports changed body selectors and removed routes with both locations', () => {
    const before = inventory([
      service('acme.v1.Items', [
        method('Update', binding('PATCH', '/v1/items/{id}', 'item', 20), [
          binding('POST', '/v1/items/{id}:replace', '*', 21),
          binding('GET', '/v1/items/{id}', '', 22),
        ]),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method(
          'Update',
          binding('PATCH', '/v1/items/{id}', 'item.data', 30),
          [binding('GET', '/v1/items/{id}', '', 31)],
          { source: source(29) },
        ),
      ]),
    ]);
    expect(diff(before, after).diagnostics).toEqual([
      {
        code: 'changed-body-selector',
        fullName: 'acme.v1.Items',
        methodName: 'Update',
        verb: 'PATCH',
        path: '/v1/items/{id}',
        beforeBody: 'item',
        afterBody: 'item.data',
        beforeSource: source(20),
        afterSource: source(30),
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-binding',
        fullName: 'acme.v1.Items',
        methodName: 'Update',
        verb: 'POST',
        path: '/v1/items/{id}:replace',
        body: '*',
        beforeSource: source(21),
        afterSource: source(29),
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports binding losses when source locations are unavailable', () => {
    const before = inventory([
      service('acme.v1.Items', [
        methodWithoutSource('Update', { verb: 'PATCH', path: '/v1/items/{id}', body: 'item' }, [
          { verb: 'POST', path: '/v1/items/{id}:replace', body: '*' },
        ]),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        methodWithoutSource('Update', {
          verb: 'PATCH',
          path: '/v1/items/{id}',
          body: 'item.data',
        }),
      ]),
    ]);

    expect(diff(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [
        {
          code: 'changed-body-selector',
          fullName: 'acme.v1.Items',
          methodName: 'Update',
          verb: 'PATCH',
          path: '/v1/items/{id}',
          beforeBody: 'item',
          afterBody: 'item.data',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-binding',
          fullName: 'acme.v1.Items',
          methodName: 'Update',
          verb: 'POST',
          path: '/v1/items/{id}:replace',
          body: '*',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports changed body selectors from observed bindings in incomplete before inventories', () => {
    const beforeService = service('acme.v1.Items', [
      method('Update', binding('PATCH', '/v1/items/{id}', 'item', 20)),
    ]);
    const after = inventory([
      service('acme.v1.Items', [
        method('Update', binding('PATCH', '/v1/items/{id}', 'item.data', 30)),
      ]),
    ]);
    const expected = {
      code: 'changed-body-selector',
      fullName: 'acme.v1.Items',
      methodName: 'Update',
      verb: 'PATCH',
      path: '/v1/items/{id}',
      beforeBody: 'item',
      afterBody: 'item.data',
      beforeSource: source(20),
      afterSource: source(30),
      evidenceLevel: 'static_tool',
    };

    expect(diff(inventory([beforeService], 'incomplete'), after).diagnostics).toContainEqual(
      expected,
    );
    expect(
      diff(
        inventory([service('acme.v1.Items', beforeService.methods, { incomplete: true })]),
        after,
      ).diagnostics,
    ).toContainEqual(expected);
  });

  it('matches method identity by full service name and unchanged RPC signature', () => {
    const before = inventory([
      service('alpha.v1.S', [method('Call', binding('GET', '/a', '', 2))]),
      service('beta.v1.S', [method('Call', binding('GET', '/b', '', 3))]),
    ]);
    const after = inventory([
      service('beta.v1.S', [method('Call', binding('GET', '/b2', '', 4))]),
      service('alpha.v1.S', [
        method('Call', binding('GET', '/a', '', 5), [], { responseType: 'acme.v2.Response' }),
      ]),
    ]);
    expect(diff(before, after).diagnostics).toEqual([
      {
        code: 'removed-binding',
        fullName: 'beta.v1.S',
        methodName: 'Call',
        verb: 'GET',
        path: '/b',
        body: '',
        beforeSource: source(3),
        afterSource: source(1),
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports only a removed route among several and suppresses removals for incomplete annotation inventory', () => {
    const before = inventory([
      service('acme.v1.S', [
        method('Call', binding('GET', '/a', '', 2), [
          binding('POST', '/b', '*', 3),
          binding('PUT', '/c', 'item', 4),
        ]),
      ]),
    ]);
    const afterServices = [
      service('acme.v1.S', [
        method('Call', binding('GET', '/a', '', 5), [binding('PUT', '/c', 'item', 6)], {
          source: source(7),
        }),
      ]),
    ];
    expect(diff(before, inventory(afterServices)).diagnostics).toMatchObject([
      {
        code: 'removed-binding',
        verb: 'POST',
        path: '/b',
        beforeSource: source(3),
        afterSource: source(7),
      },
    ]);
    expect(diff(before, inventory(afterServices, 'incomplete')).diagnostics).toEqual([
      { code: 'inventory-incomplete', side: 'after', evidenceLevel: 'static_tool' },
    ]);
  });

  it('bounds and validates binding inventories', () => {
    const invalid = [
      { verb: 'get', path: '/x', body: '' },
      { verb: 'GET', path: '', body: '' },
      { verb: 'GET', path: '/x', body: 4 },
      { verb: 'GET', path: '/x', body: '', source: { file: '../x', line: 1 } },
    ];
    for (const b of invalid) {
      expect(() =>
        diff(inventory([service('acme.v1.S', [method('Call', b as never)])]), inventory([])),
      ).toThrow('invalid normalized input');
    }
  });
});

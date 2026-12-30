import { describe, expect, it } from 'vitest';
import { diffProtobufRpcTypeLoss } from '../src/protobuf-rpc-type-loss.js';
import type { ProtobufInventory, ProtobufMessage } from '../src/protobuf-field-delta.js';
import type { ProtobufService, ProtobufServiceInventory } from '../src/protobuf-rpc-delta.js';

const rpc = (
  services: ProtobufService[],
  status: ProtobufServiceInventory['status'] = 'complete',
) => ({
  status,
  services,
});
const service = (fullName: string, methods: ProtobufService['methods']): ProtobufService => ({
  fullName,
  methods,
});
const message = (fullName: string): ProtobufMessage => ({ fullName, fields: [] });
const msgs = (messages: ProtobufMessage[], status: ProtobufInventory['status'] = 'complete') => ({
  status,
  messages,
});
const input = (
  beforeRpcs: ProtobufService[],
  afterRpcs: ProtobufService[],
  beforeMessages: ProtobufMessage[],
  afterMessages: ProtobufMessage[],
  extra: { beforeExternal?: string[]; afterExternal?: string[] } = {},
) =>
  diffProtobufRpcTypeLoss({
    before: {
      rpcs: rpc(beforeRpcs),
      messages: msgs(beforeMessages),
      ...(extra.beforeExternal ? { externalTypes: extra.beforeExternal } : {}),
    },
    after: {
      rpcs: rpc(afterRpcs),
      messages: msgs(afterMessages),
      ...(extra.afterExternal ? { externalTypes: extra.afterExternal } : {}),
    },
  });

describe('protobuf rpc type loss', () => {
  it('reports each lost direction for unchanged retained RPCs, including nested types and shared types', () => {
    const before = [
      service('acme.v1.First', [
        { name: 'Fetch', requestType: 'acme.v1.Box.Query', responseType: 'acme.v1.Box.Query' },
      ]),
      service('acme.v1.Second', [
        { name: 'Fetch', requestType: 'acme.v1.Box.Query', responseType: 'acme.v1.Box.Query' },
      ]),
    ];
    const result = input(before, before, [message('acme.v1.Box.Query')], []);
    expect(
      result.diagnostics.map(({ fullName, methodName, direction, messageType }) => [
        fullName,
        methodName,
        direction,
        messageType,
      ]),
    ).toEqual([
      ['acme.v1.First', 'Fetch', 'request', 'acme.v1.Box.Query'],
      ['acme.v1.First', 'Fetch', 'response', 'acme.v1.Box.Query'],
      ['acme.v1.Second', 'Fetch', 'request', 'acme.v1.Box.Query'],
      ['acme.v1.Second', 'Fetch', 'response', 'acme.v1.Box.Query'],
    ]);
    expect(result.diagnostics.every((entry) => entry.code === 'removed-message-type')).toBe(true);
  });

  it('matches exact qualified names and separates pre-existing omissions and external imports', () => {
    const methods = [
      { name: 'Acme', requestType: 'acme.v1.Record', responseType: 'acme.v1.Missing' },
      { name: 'Beta', requestType: 'beta.v1.Record', responseType: 'shared.v1.Remote' },
    ];
    const services = [service('acme.v1.Store', methods)];
    const result = input(
      services,
      services,
      [message('acme.v1.Record')],
      [message('acme.v1.Record')],
      {
        beforeExternal: ['shared.v1.Remote'],
        afterExternal: ['shared.v1.Remote'],
      },
    );
    expect(result.diagnostics.map(({ code, messageType }) => [code, messageType])).toEqual([
      ['pre-existing-missing-message-type', 'acme.v1.Missing'],
      ['pre-existing-missing-message-type', 'beta.v1.Record'],
      ['unresolved-external-import', 'shared.v1.Remote'],
    ]);
  });

  it('ignores changed signatures and RPCs removed with their message types', () => {
    const before = [
      service('acme.v1.Api', [
        { name: 'Changed', requestType: 'acme.v1.Old', responseType: 'acme.v1.Stable' },
        { name: 'Gone', requestType: 'acme.v1.Gone', responseType: 'acme.v1.Gone' },
      ]),
    ];
    const after = [
      service('acme.v1.Api', [
        { name: 'Changed', requestType: 'acme.v1.New', responseType: 'acme.v1.Stable' },
      ]),
    ];
    expect(
      input(
        before,
        after,
        [message('acme.v1.Old'), message('acme.v1.Gone'), message('acme.v1.Stable')],
        [message('acme.v1.New'), message('acme.v1.Stable')],
      ).diagnostics,
    ).toEqual([]);
  });

  it('is deterministic across reordered inventories and suppresses absence claims for incomplete head coverage', () => {
    const before = [
      service('zeta.v1.Api', [
        { name: 'Call', requestType: 'zeta.v1.Gone', responseType: 'zeta.v1.Gone' },
      ]),
      service('alpha.v1.Api', [
        { name: 'Call', requestType: 'alpha.v1.Gone', responseType: 'alpha.v1.Gone' },
      ]),
    ];
    const expected = input(before, before, [message('zeta.v1.Gone'), message('alpha.v1.Gone')], []);
    const reversed = input(
      [...before].reverse(),
      [...before].reverse(),
      [message('alpha.v1.Gone'), message('zeta.v1.Gone')],
      [],
    );
    expect(reversed).toEqual(expected);
    const partial = diffProtobufRpcTypeLoss({
      before: { rpcs: rpc(before), messages: msgs([message('zeta.v1.Gone')]) },
      after: { rpcs: rpc(before), messages: msgs([], 'incomplete') },
    });
    expect(partial.status).toBe('inconclusive');
    expect(partial.diagnostics).toEqual([]);
  });

  it('rejects ambiguous identities and oversized inventories', () => {
    const one = service('acme.v1.Api', [
      { name: 'Call', requestType: 'acme.v1.Req', responseType: 'acme.v1.Res' },
    ]);
    expect(() => input([one, one], [one], [], [])).toThrow('invalid normalized input');
    expect(() =>
      input([service('acme.v1.Api', [...one.methods, ...one.methods])], [], [], []),
    ).toThrow('invalid normalized input');
    expect(() =>
      diffProtobufRpcTypeLoss({
        before: {
          rpcs: rpc([]),
          messages: msgs([]),
          externalTypes: Array.from({ length: 10001 }, (_, i) => `ext.T${i}`),
        },
        after: { rpcs: rpc([]), messages: msgs([]) },
      }),
    ).toThrow('invalid normalized input');
  });
});

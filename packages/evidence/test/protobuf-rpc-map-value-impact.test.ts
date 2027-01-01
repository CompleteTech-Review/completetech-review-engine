import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_RPC_MAP_VALUE_IMPACT_VERSION,
  diffProtobufRpcMapValueImpact,
} from '../src/protobuf-rpc-map-value-impact.js';
import type { ProtobufInventory, ProtobufMessage } from '../src/protobuf-field-delta.js';
import type {
  ProtobufRpcMethod,
  ProtobufService,
  ProtobufServiceInventory,
} from '../src/protobuf-rpc-delta.js';

const method = (name: string, requestType: string, responseType: string): ProtobufRpcMethod => ({
  name,
  requestType,
  responseType,
});
const service = (fullName: string, methods: ProtobufRpcMethod[]): ProtobufService => ({
  fullName,
  methods,
});
const rpc = (services: ProtobufService[]): ProtobufServiceInventory => ({
  status: 'complete',
  services,
});
const message = (
  fullName: string,
  fields: ProtobufMessage['fields'],
  incomplete = false,
): ProtobufMessage => ({
  fullName,
  fields,
  ...(incomplete ? { incomplete: true, source: { file: 'proto/shared.proto', line: 2 } } : {}),
});
const schema = (
  messages: ProtobufMessage[],
  status: ProtobufInventory['status'] = 'complete',
): ProtobufInventory => ({
  status,
  messages,
});
const field = (number: number, name: string, type: string, file = 'proto/api.proto') => ({
  number,
  name,
  type,
  source: { file, line: number + 1 },
});

describe('protobuf RPC map value impact', () => {
  it('traces nested map value changes through referenced messages along the shortest field path', () => {
    const rpcs = rpc([
      service('acme.v1.Orders', [method('Create', 'acme.v1.CreateReq', 'acme.v1.CreateRes')]),
      service('acme.v1.Unrelated', [method('Ping', 'acme.v1.PingReq', 'acme.v1.PingRes')]),
    ]);
    const before = schema([
      message('acme.v1.CreateReq', [
        field(1, 'long_path', 'acme.v1.Wrapper'),
        field(2, 'direct', 'acme.v1.Leaf'),
      ]),
      message('acme.v1.CreateRes', []),
      message('acme.v1.Wrapper', [field(1, 'leaf', 'acme.v1.Leaf')]),
      message('acme.v1.Leaf', [field(4, 'labels', 'map<string, string>', 'proto/before.proto')]),
      message('acme.v1.PingReq', []),
      message('acme.v1.PingRes', []),
    ]);
    const after = schema([
      message('acme.v1.CreateReq', [
        field(1, 'long_path', 'acme.v1.Wrapper'),
        field(2, 'direct', 'acme.v1.Leaf'),
      ]),
      message('acme.v1.CreateRes', []),
      message('acme.v1.Wrapper', [field(1, 'leaf', 'acme.v1.Leaf')]),
      message('acme.v1.Leaf', [field(4, 'labels', 'map<string, int32>', 'proto/after.proto')]),
      message('acme.v1.PingReq', []),
      message('acme.v1.PingRes', []),
    ]);

    const result = diffProtobufRpcMapValueImpact({
      beforeRpcs: rpcs,
      afterRpcs: rpcs,
      beforeMessages: before,
      afterMessages: after,
    });

    expect(result.validatorVersion).toBe(PROTOBUF_RPC_MAP_VALUE_IMPACT_VERSION);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-map-value-type',
        fullName: 'acme.v1.Orders',
        methodName: 'Create',
        direction: 'request',
        rootMessageType: 'acme.v1.CreateReq',
        messageType: 'acme.v1.Leaf',
        fieldNumber: 4,
        fieldPath: [
          { fieldNumber: 2, fieldName: 'direct' },
          { fieldNumber: 4, fieldName: 'labels' },
        ],
        beforeName: 'labels',
        afterName: 'labels',
        fieldRenamed: false,
        beforeValueType: { kind: 'scalar', identity: 'string' },
        afterValueType: { kind: 'scalar', identity: 'int32' },
        beforeSource: { file: 'proto/before.proto', line: 5 },
        afterSource: { file: 'proto/after.proto', line: 5 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('fans shared request types out deterministically across retained services and directions', () => {
    const rpcs = rpc([
      service('acme.v1.Second', [method('Write', 'acme.v1.Shared', 'acme.v1.Empty')]),
      service('acme.v1.First', [method('Read', 'acme.v1.Shared', 'acme.v1.Shared')]),
    ]);
    const before = schema([
      message('acme.v1.Shared', [field(3, 'attrs', 'map<string, acme.v1.Outer>')]),
      message('acme.v1.Outer', [field(1, 'counts', 'map<string, int32>')]),
      message('acme.v1.Empty', []),
    ]);
    const after = schema([
      message('acme.v1.Shared', [field(3, 'attrs', 'map<string, acme.v1.Outer>')]),
      message('acme.v1.Outer', [field(1, 'counts', 'map<string, int64>')]),
      message('acme.v1.Empty', []),
    ]);

    const result = diffProtobufRpcMapValueImpact({
      beforeRpcs: rpcs,
      afterRpcs: rpcs,
      beforeMessages: before,
      afterMessages: after,
    });

    expect(result.status).toBe('compared');
    expect(
      result.diagnostics.map((d) =>
        d.code === 'changed-map-value-type'
          ? [d.fullName, d.methodName, d.direction, d.fieldPath.map((s) => s.fieldNumber)]
          : null,
      ),
    ).toEqual([
      ['acme.v1.First', 'Read', 'request', [3, 1]],
      ['acme.v1.First', 'Read', 'response', [3, 1]],
      ['acme.v1.Second', 'Write', 'request', [3, 1]],
    ]);
  });

  it('terminates on recursive message descriptors and uses the shortest path', () => {
    const rpcs = rpc([service('acme.v1.Tree', [method('Walk', 'acme.v1.Node', 'acme.v1.Empty')])]);
    const before = schema([
      message('acme.v1.Node', [
        field(1, 'child', 'acme.v1.Node'),
        field(2, 'meta', 'map<string, string>'),
      ]),
      message('acme.v1.Empty', []),
    ]);
    const after = schema([
      message('acme.v1.Node', [
        field(1, 'child', 'acme.v1.Node'),
        field(2, 'meta', 'map<string, bytes>'),
      ]),
      message('acme.v1.Empty', []),
    ]);

    const result = diffProtobufRpcMapValueImpact({
      beforeRpcs: rpcs,
      afterRpcs: rpcs,
      beforeMessages: before,
      afterMessages: after,
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toMatchObject([
      {
        code: 'changed-map-value-type',
        messageType: 'acme.v1.Node',
        fieldNumber: 2,
        fieldPath: [{ fieldNumber: 2, fieldName: 'meta' }],
      },
    ]);
  });

  it('ignores unchanged map values and renamed fields that retain their number', () => {
    const rpcs = rpc([service('acme.v1.Items', [method('Get', 'acme.v1.Req', 'acme.v1.Res')])]);
    const before = schema([
      message('acme.v1.Req', [field(5, 'old_tags', 'map<string, string>')]),
      message('acme.v1.Res', [field(1, 'stable', 'map<int32, bool>')]),
    ]);
    const after = schema([
      message('acme.v1.Req', [field(5, 'new_tags', 'map<string, string>')]),
      message('acme.v1.Res', [field(1, 'stable', 'map<int32, bool>')]),
    ]);

    const result = diffProtobufRpcMapValueImpact({
      beforeRpcs: rpcs,
      afterRpcs: rpcs,
      beforeMessages: before,
      afterMessages: after,
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports scalar-to-message transitions and flags simultaneous field renames', () => {
    const rpcs = rpc([
      service('acme.v1.Config', [method('Set', 'acme.v1.SetReq', 'acme.v1.Empty')]),
    ]);
    const before = schema([
      message('acme.v1.SetReq', [field(9, 'entries', 'map<string, string>')]),
      message('acme.v1.EntryVal', []),
      message('acme.v1.Empty', []),
    ]);
    const after = schema([
      message('acme.v1.SetReq', [field(9, 'typed_entries', 'map<string, acme.v1.EntryVal>')]),
      message('acme.v1.EntryVal', []),
      message('acme.v1.Empty', []),
    ]);

    const result = diffProtobufRpcMapValueImpact({
      beforeRpcs: rpcs,
      afterRpcs: rpcs,
      beforeMessages: before,
      afterMessages: after,
    });

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toMatchObject([
      {
        code: 'changed-map-value-type',
        fieldNumber: 9,
        beforeName: 'entries',
        afterName: 'typed_entries',
        fieldRenamed: true,
        beforeValueType: { kind: 'scalar', identity: 'string' },
        afterValueType: { kind: 'message', identity: 'acme.v1.EntryVal' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('marks comparisons inconclusive when a referenced message is missing or inventory is incomplete', () => {
    const rpcs = rpc([
      service('acme.v1.Lookup', [method('Fetch', 'acme.v1.Req', 'acme.v1.Empty')]),
    ]);
    const before = schema([
      message('acme.v1.Req', [field(1, 'missing_ref', 'acme.v1.Ghost')]),
      message('acme.v1.Empty', []),
    ]);
    const after = schema([
      message('acme.v1.Req', [field(1, 'missing_ref', 'acme.v1.Ghost')]),
      message('acme.v1.Empty', []),
    ]);

    const missingResult = diffProtobufRpcMapValueImpact({
      beforeRpcs: rpcs,
      afterRpcs: rpcs,
      beforeMessages: before,
      afterMessages: after,
    });

    expect(missingResult.status).toBe('inconclusive');
    expect(missingResult.diagnostics).toEqual([
      {
        code: 'message-missing',
        fullName: 'acme.v1.Lookup',
        methodName: 'Fetch',
        direction: 'request',
        rootMessageType: 'acme.v1.Req',
        messageType: 'acme.v1.Ghost',
        fieldPath: [{ fieldNumber: 1, fieldName: 'missing_ref' }],
        side: 'before',
        evidenceLevel: 'static_tool',
      },
    ]);

    const incompleteResult = diffProtobufRpcMapValueImpact({
      beforeRpcs: rpcs,
      afterRpcs: rpcs,
      beforeMessages: schema(
        [message('acme.v1.Req', []), message('acme.v1.Empty', [])],
        'incomplete',
      ),
      afterMessages: schema([message('acme.v1.Req', [], true), message('acme.v1.Empty', [])]),
    });

    expect(incompleteResult.status).toBe('inconclusive');
    expect(incompleteResult.diagnostics).toEqual([
      { code: 'inventory-incomplete', side: 'before', evidenceLevel: 'static_tool' },
      {
        code: 'incomplete-message',
        fullName: 'acme.v1.Lookup',
        methodName: 'Fetch',
        direction: 'request',
        rootMessageType: 'acme.v1.Req',
        messageType: 'acme.v1.Req',
        fieldPath: [],
        side: 'after',
        source: { file: 'proto/shared.proto', line: 2 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed map key types and keeps unrelated services out', () => {
    const rpcs = rpc([
      service('acme.v1.A', [method('Call', 'acme.v1.A', 'acme.v1.A')]),
      service('acme.v1.B', [method('Call', 'acme.v1.B', 'acme.v1.B')]),
    ]);
    const bad = schema([
      message('acme.v1.A', [field(1, 'bad', 'map<float, string>')]),
      message('acme.v1.B', []),
    ]);

    expect(() =>
      diffProtobufRpcMapValueImpact({
        beforeRpcs: rpcs,
        afterRpcs: rpcs,
        beforeMessages: bad,
        afterMessages: bad,
      }),
    ).toThrow('invalid normalized input');
  });

  it('ignores removed methods and changed RPC direction signatures', () => {
    const beforeRpcs = rpc([
      service('acme.v1.S', [
        method('Removed', 'acme.v1.Msg', 'acme.v1.Msg'),
        method('Changed', 'acme.v1.Msg', 'acme.v1.Msg'),
      ]),
      service('acme.v1.GoneSvc', [method('Call', 'acme.v1.Msg', 'acme.v1.Msg')]),
    ]);
    const afterRpcs = rpc([
      service('acme.v1.S', [method('Changed', 'acme.v2.Msg', 'acme.v1.Msg')]),
    ]);
    const before = schema([
      message('acme.v1.Msg', [field(1, 'm', 'map<string, string>')]),
      message('acme.v2.Msg', []),
    ]);
    const after = schema([
      message('acme.v1.Msg', [field(1, 'm', 'map<string, int32>')]),
      message('acme.v2.Msg', []),
    ]);

    const result = diffProtobufRpcMapValueImpact({
      beforeRpcs,
      afterRpcs,
      beforeMessages: before,
      afterMessages: after,
    });

    expect(result.status).toBe('compared');
    expect(
      result.diagnostics.map((d) =>
        'methodName' in d ? [d.fullName, d.methodName, d.direction] : null,
      ),
    ).toEqual([['acme.v1.S', 'Changed', 'response']]);
  });
});

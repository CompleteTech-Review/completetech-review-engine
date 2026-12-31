import { describe, expect, it } from 'vitest';
import { diffProtobufRpcFieldImpact } from '../src/protobuf-rpc-field-impact.js';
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
const field = (number: number, name: string, type: string, file: string) => ({
  number,
  name,
  type,
  source: { file, line: number + 1 },
});
const diff = (
  beforeRpcs: ProtobufServiceInventory,
  afterRpcs: ProtobufServiceInventory,
  beforeMessages: ProtobufInventory,
  afterMessages: ProtobufInventory,
) =>
  diffProtobufRpcFieldImpact({
    beforeRpcs,
    afterRpcs,
    beforeMessages,
    afterMessages,
  });

describe('protobuf RPC field impact', () => {
  it('fans shared request and response messages out to every retained method direction', () => {
    const rpcs = rpc([
      service('acme.v1.First', [method('Read', 'acme.v1.Shared', 'acme.v1.Shared')]),
      service('acme.v1.Second', [method('Write', 'acme.v1.Shared', 'acme.v1.Shared')]),
    ]);
    const before = schema([
      message('acme.v1.Shared', [field(3, 'old_name', 'string', 'proto/before.proto')]),
    ]);
    const after = schema([message('acme.v1.Shared', [])]);

    const result = diff(rpcs, rpcs, before, after);
    expect(result.diagnostics).toHaveLength(4);
    expect(
      result.diagnostics.map((item) => [
        item.fullName,
        item.methodName,
        item.direction,
        'fieldNumber' in item ? item.fieldNumber : null,
      ]),
    ).toEqual([
      ['acme.v1.First', 'Read', 'request', 3],
      ['acme.v1.First', 'Read', 'response', 3],
      ['acme.v1.Second', 'Write', 'request', 3],
      ['acme.v1.Second', 'Write', 'response', 3],
    ]);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'removed-field',
      messageType: 'acme.v1.Shared',
      beforeSource: { file: 'proto/before.proto', line: 4 },
      evidenceLevel: 'static_tool',
    });
  });

  it('matches full names across package collisions, and includes same-number field type changes after renames', () => {
    const beforeRpcs = rpc([
      service('acme.v1.S', [method('Call', 'acme.v1.Payload', 'beta.v1.Payload')]),
    ]);
    const afterRpcs = rpc([
      service('acme.v1.S', [method('Call', 'acme.v1.Payload', 'beta.v1.Payload')]),
    ]);
    const before = schema([
      message('acme.v1.Payload', [field(7, 'value', 'string', 'proto/acme.proto')]),
      message('beta.v1.Payload', [field(7, 'value', 'string', 'proto/beta.proto')]),
    ]);
    const after = schema([
      message('acme.v1.Payload', [field(7, 'renamed', 'int32', 'proto/acme.proto')]),
      message('beta.v1.Payload', [field(7, 'value', 'bool', 'proto/beta.proto')]),
    ]);
    const result = diff(beforeRpcs, afterRpcs, before, after);
    expect(result.diagnostics).toMatchObject([
      {
        fullName: 'acme.v1.S',
        methodName: 'Call',
        direction: 'request',
        messageType: 'acme.v1.Payload',
        code: 'changed-field-type',
        fieldNumber: 7,
      },
      {
        fullName: 'acme.v1.S',
        methodName: 'Call',
        direction: 'response',
        messageType: 'beta.v1.Payload',
        code: 'changed-field-type',
        fieldNumber: 7,
      },
    ]);
  });

  it('ignores removed methods and changed message signatures, reporting only retained unchanged directions', () => {
    const before = rpc([
      service('acme.v1.S', [
        method('Gone', 'acme.v1.Msg', 'acme.v1.Msg'),
        method('Changed', 'acme.v1.Msg', 'acme.v1.Msg'),
        method('Kept', 'acme.v1.Msg', 'acme.v1.Msg'),
      ]),
    ]);
    const after = rpc([
      service('acme.v1.S', [
        method('Changed', 'acme.v2.Msg', 'acme.v1.Msg'),
        method('Kept', 'acme.v1.Msg', 'acme.v1.Msg'),
      ]),
    ]);
    const result = diff(
      before,
      after,
      schema([message('acme.v1.Msg', [field(1, 'gone', 'string', 'proto/a.proto')])]),
      schema([message('acme.v1.Msg', [])]),
    );
    expect(result.diagnostics.map(({ methodName, direction }) => [methodName, direction])).toEqual([
      ['Changed', 'response'],
      ['Kept', 'request'],
      ['Kept', 'response'],
    ]);
  });

  it('preserves inconclusive descriptor diagnostics and suppresses removals with incomplete after data', () => {
    const rpcs = rpc([service('acme.v1.S', [method('Call', 'acme.v1.Msg', 'acme.v1.Msg')])]);
    const result = diff(
      rpcs,
      rpcs,
      schema([message('acme.v1.Msg', [field(1, 'gone', 'string', 'proto/a.proto')])]),
      schema([message('acme.v1.Msg', [], true)]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-message',
        fullName: 'acme.v1.S',
        methodName: 'Call',
        direction: 'request',
        messageType: 'acme.v1.Msg',
        side: 'after',
        source: { file: 'proto/shared.proto', line: 2 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'incomplete-message',
        fullName: 'acme.v1.S',
        methodName: 'Call',
        direction: 'response',
        messageType: 'acme.v1.Msg',
        side: 'after',
        source: { file: 'proto/shared.proto', line: 2 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports each incomplete inventory once without charging it to the observation cap', () => {
    const methods = Array.from({ length: 2_501 }, (_, index) =>
      method(`Call${index}`, 'acme.v1.Msg', 'acme.v1.Msg'),
    );
    const rpcs = rpc([service('acme.v1.S', methods)]);
    const result = diff(
      rpcs,
      rpcs,
      schema([message('acme.v1.Msg', [])], 'incomplete'),
      schema([message('acme.v1.Msg', [])], 'unknown'),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      { code: 'inventory-incomplete', side: 'before', evidenceLevel: 'static_tool' },
      { code: 'inventory-unknown', side: 'after', evidenceLevel: 'static_tool' },
    ]);
  });

  it('allows exactly 10,000 field observations alongside an incomplete inventory diagnostic', () => {
    const methods = Array.from({ length: 5_000 }, (_, index) =>
      method(`Call${index}`, 'acme.v1.Msg', 'acme.v1.Msg'),
    );
    const rpcs = rpc([service('acme.v1.S', methods)]);
    const result = diff(
      rpcs,
      rpcs,
      schema([message('acme.v1.Msg', [field(1, 'gone', 'string', 'proto/a.proto')])], 'incomplete'),
      schema([message('acme.v1.Msg', [])]),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toHaveLength(10_001);
    expect(result.diagnostics[0]).toEqual({
      code: 'inventory-incomplete',
      side: 'before',
      evidenceLevel: 'static_tool',
    });
    expect(result.diagnostics.slice(1)).toHaveLength(10_000);
    expect(result.diagnostics.slice(1).every((item) => item.code === 'removed-field')).toBe(true);
  });
});

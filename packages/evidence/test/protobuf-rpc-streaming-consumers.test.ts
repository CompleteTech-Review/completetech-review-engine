import { describe, expect, it } from 'vitest';
import {
  diffProtobufRpcStreamingConsumers,
  type ProtobufRpcConsumer,
} from '../src/protobuf-rpc-streaming-consumers.js';
import type {
  ProtobufRpcMethod,
  ProtobufService,
  ProtobufServiceInventory,
} from '../src/protobuf-rpc-delta.js';

const method = (name: string, extra: Partial<ProtobufRpcMethod> = {}): ProtobufRpcMethod => ({
  name,
  requestType: 'acme.v1.Request',
  responseType: 'acme.v1.Response',
  ...extra,
});
const service = (fullName: string, methods: ProtobufRpcMethod[]): ProtobufService => ({
  fullName,
  methods,
});
const inventory = (services: ProtobufService[]): ProtobufServiceInventory => ({
  status: 'complete',
  services,
});
const call = (
  fullName: string,
  methodName: string,
  extra: Partial<ProtobufRpcConsumer> = {},
): ProtobufRpcConsumer => ({
  fullName,
  methodName,
  requestType: 'acme.v1.Request',
  responseType: 'acme.v1.Response',
  clientStreaming: false,
  serverStreaming: false,
  source: { file: 'generated/client.ts', line: 8 },
  ...extra,
});

describe('protobuf RPC streaming consumers', () => {
  it('attaches unary call sites to a unary to server streaming change with both sources', () => {
    const before = inventory([service('acme.v1.Files', [method('Watch')])]);
    const after = inventory([
      service('acme.v1.Files', [
        method('Watch', {
          serverStreaming: true,
          source: { file: 'proto/files.proto', line: 14 },
        }),
      ]),
    ]);
    const result = diffProtobufRpcStreamingConsumers({
      beforeRpcs: before,
      afterRpcs: after,
      consumers: { status: 'complete', consumers: [call('acme.v1.Files', 'Watch')] },
    });
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'response-cardinality-mismatch',
        fullName: 'acme.v1.Files',
        methodName: 'Watch',
        consumerSource: { file: 'generated/client.ts', line: 8 },
        methodSource: { file: 'proto/files.proto', line: 14 },
        recordedStreaming: false,
        requiredStreaming: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports client streaming to bidirectional request and response mismatches per site', () => {
    const before = inventory([
      service('acme.v1.Chat', [method('Connect', { clientStreaming: true })]),
    ]);
    const after = inventory([
      service('acme.v1.Chat', [
        method('Connect', {
          clientStreaming: true,
          serverStreaming: true,
        }),
      ]),
    ]);
    const calls = [8, 9].map((line) =>
      call('acme.v1.Chat', 'Connect', {
        clientStreaming: true,
        source: { file: 'generated/chat.ts', line },
      }),
    );
    const result = diffProtobufRpcStreamingConsumers({
      beforeRpcs: before,
      afterRpcs: after,
      consumers: { status: 'complete', consumers: calls },
    });
    expect(result.diagnostics).toHaveLength(2);
    expect(
      result.diagnostics.map((item) => [
        item.code,
        'consumerSource' in item ? item.consumerSource.line : null,
      ]),
    ).toEqual([
      ['response-cardinality-mismatch', 8],
      ['response-cardinality-mismatch', 9],
    ]);
  });

  it('does not collide methods by short name across services and reports changed methods without consumers', () => {
    const before = inventory([
      service('acme.v1.Read', [method('Open')]),
      service('beta.v1.Read', [method('Open')]),
    ]);
    const after = inventory([
      service('acme.v1.Read', [method('Open', { serverStreaming: true })]),
      service('beta.v1.Read', [method('Open')]),
    ]);
    const result = diffProtobufRpcStreamingConsumers({
      beforeRpcs: before,
      afterRpcs: after,
      consumers: { status: 'complete', consumers: [call('beta.v1.Read', 'Open')] },
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'uncovered-method',
        fullName: 'acme.v1.Read',
        methodName: 'Open',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps stale descriptor bindings separate and marks an incomplete consumer inventory inconclusive', () => {
    const before = inventory([service('acme.v1.Files', [method('Watch')])]);
    const after = inventory([
      service('acme.v1.Files', [method('Watch', { serverStreaming: true })]),
    ]);
    const result = diffProtobufRpcStreamingConsumers({
      beforeRpcs: before,
      afterRpcs: after,
      consumers: {
        status: 'incomplete',
        consumers: [call('acme.v1.Files', 'Watch', { responseType: 'acme.v1.OldResponse' })],
      },
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      { code: 'consumer-inventory-incomplete', evidenceLevel: 'static_tool' },
      {
        code: 'stale-descriptor-binding',
        fullName: 'acme.v1.Files',
        methodName: 'Watch',
        consumerSource: { file: 'generated/client.ts', line: 8 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'uncovered-method',
        fullName: 'acme.v1.Files',
        methodName: 'Watch',
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});

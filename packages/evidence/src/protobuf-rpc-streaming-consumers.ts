import {
  diffProtobufRpcs,
  type ProtobufRpcMethod,
  type ProtobufServiceInventory,
  type ProtobufSourceRef,
} from './protobuf-rpc-delta.js';

export const PROTOBUF_RPC_STREAMING_CONSUMERS_VERSION = '1.0.0';

export interface ProtobufRpcConsumer {
  readonly fullName: string;
  readonly methodName: string;
  readonly requestType: string;
  readonly responseType: string;
  readonly clientStreaming: boolean;
  readonly serverStreaming: boolean;
  readonly source: ProtobufSourceRef;
}

export interface ProtobufRpcConsumerInventory {
  readonly status: 'complete' | 'incomplete' | 'unknown';
  readonly consumers: readonly ProtobufRpcConsumer[];
}

export type ProtobufRpcStreamingConsumerDiagnostic =
  | {
      readonly code: 'request-cardinality-mismatch' | 'response-cardinality-mismatch';
      readonly fullName: string;
      readonly methodName: string;
      readonly consumerSource: ProtobufSourceRef;
      readonly methodSource?: ProtobufSourceRef;
      readonly recordedStreaming: boolean;
      readonly requiredStreaming: boolean;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'stale-descriptor-binding';
      readonly fullName: string;
      readonly methodName: string;
      readonly consumerSource: ProtobufSourceRef;
      readonly methodSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'uncovered-method';
      readonly fullName: string;
      readonly methodName: string;
      readonly methodSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'consumer-inventory-incomplete' | 'consumer-inventory-unknown';
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufRpcStreamingConsumersResult {
  readonly validatorVersion: typeof PROTOBUF_RPC_STREAMING_CONSUMERS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufRpcStreamingConsumerDiagnostic[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (fullName: string, methodName: string): string => `${fullName}\0${methodName}`;

/** Joins caller-recorded generated-client call sites to exact retained RPC descriptors. */
export function diffProtobufRpcStreamingConsumers(input: {
  readonly beforeRpcs: ProtobufServiceInventory;
  readonly afterRpcs: ProtobufServiceInventory;
  readonly consumers: ProtobufRpcConsumerInventory;
}): ProtobufRpcStreamingConsumersResult {
  const delta = diffProtobufRpcs({ before: input.beforeRpcs, after: input.afterRpcs });
  const afterMethods = new Map<string, ProtobufRpcMethod & { fullName: string }>();
  const beforeKeys = new Set<string>();
  for (const service of input.afterRpcs.services)
    for (const method of service.methods)
      afterMethods.set(key(service.fullName, method.name), {
        ...method,
        fullName: service.fullName,
      });
  for (const service of input.beforeRpcs.services)
    for (const method of service.methods) beforeKeys.add(key(service.fullName, method.name));
  const diagnostics: ProtobufRpcStreamingConsumerDiagnostic[] = [];
  const attached = new Set<string>();
  const consumers = [...input.consumers.consumers].sort(
    (a, b) =>
      compare(a.fullName, b.fullName) ||
      compare(a.methodName, b.methodName) ||
      compare(a.source.file, b.source.file) ||
      a.source.line - b.source.line,
  );

  for (const consumer of consumers) {
    const id = key(consumer.fullName, consumer.methodName);
    const method = afterMethods.get(id);
    if (!method || !beforeKeys.has(id)) continue;
    if (
      consumer.requestType !== method.requestType ||
      consumer.responseType !== method.responseType
    ) {
      diagnostics.push({
        code: 'stale-descriptor-binding',
        fullName: consumer.fullName,
        methodName: consumer.methodName,
        consumerSource: consumer.source,
        ...(method.source ? { methodSource: method.source } : {}),
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    attached.add(id);
    if (consumer.clientStreaming !== (method.clientStreaming ?? false))
      diagnostics.push({
        code: 'request-cardinality-mismatch',
        fullName: consumer.fullName,
        methodName: consumer.methodName,
        consumerSource: consumer.source,
        ...(method.source ? { methodSource: method.source } : {}),
        recordedStreaming: consumer.clientStreaming,
        requiredStreaming: method.clientStreaming ?? false,
        evidenceLevel: 'static_tool',
      });
    if (consumer.serverStreaming !== (method.serverStreaming ?? false))
      diagnostics.push({
        code: 'response-cardinality-mismatch',
        fullName: consumer.fullName,
        methodName: consumer.methodName,
        consumerSource: consumer.source,
        ...(method.source ? { methodSource: method.source } : {}),
        recordedStreaming: consumer.serverStreaming,
        requiredStreaming: method.serverStreaming ?? false,
        evidenceLevel: 'static_tool',
      });
  }

  for (const change of delta.diagnostics) {
    if (change.code !== 'changed-client-streaming' && change.code !== 'changed-server-streaming')
      continue;
    const id = key(change.fullName, change.methodName);
    if (attached.has(id)) continue;
    const method = afterMethods.get(id);
    diagnostics.push({
      code: 'uncovered-method',
      fullName: change.fullName,
      methodName: change.methodName,
      ...(method?.source ? { methodSource: method.source } : {}),
      evidenceLevel: 'static_tool',
    });
  }

  if (input.consumers.status !== 'complete')
    diagnostics.unshift({
      code:
        input.consumers.status === 'unknown'
          ? 'consumer-inventory-unknown'
          : 'consumer-inventory-incomplete',
      evidenceLevel: 'static_tool',
    });

  return {
    validatorVersion: PROTOBUF_RPC_STREAMING_CONSUMERS_VERSION,
    status:
      delta.status === 'inconclusive' || input.consumers.status !== 'complete'
        ? 'inconclusive'
        : 'compared',
    diagnostics,
  };
}

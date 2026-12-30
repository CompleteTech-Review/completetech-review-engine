import {
  diffProtobufFields,
  type ProtobufInventory,
  type ProtobufSourceRef,
} from './protobuf-field-delta.js';
import { diffProtobufRpcs, type ProtobufServiceInventory } from './protobuf-rpc-delta.js';

/** Finds message references lost by retained RPCs in caller-normalized inventories. */
export const PROTOBUF_RPC_TYPE_LOSS_VERSION = '1.0.0';

export interface ProtobufRpcTypeInventory {
  readonly rpcs: ProtobufServiceInventory;
  readonly messages: ProtobufInventory;
  /** Qualified references known to come from imports outside the local descriptor set. */
  readonly externalTypes?: readonly string[];
}

export type ProtobufRpcTypeLossDiagnostic = {
  readonly code:
    'removed-message-type' | 'pre-existing-missing-message-type' | 'unresolved-external-import';
  readonly fullName: string;
  readonly methodName: string;
  readonly direction: 'request' | 'response';
  readonly messageType: string;
  readonly beforeSource?: ProtobufSourceRef;
  readonly afterSource?: ProtobufSourceRef;
  readonly evidenceLevel: 'static_tool';
};

export interface ProtobufRpcTypeLossResult {
  readonly validatorVersion: typeof PROTOBUF_RPC_TYPE_LOSS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufRpcTypeLossDiagnostic[];
}

const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};

/** Caller must authenticate and bind each inventory to its intended revision. */
export function diffProtobufRpcTypeLoss(input: {
  readonly before: ProtobufRpcTypeInventory;
  readonly after: ProtobufRpcTypeInventory;
}): ProtobufRpcTypeLossResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const { before, after } = input;
  // Reuse the neighboring comparators' complete validation and size limits.
  const rpcDelta = diffProtobufRpcs({ before: before?.rpcs, after: after?.rpcs } as never);
  diffProtobufFields({ before: before?.messages, after: after?.messages } as never);

  const normalizeExternal = (types: unknown): Set<string> => {
    if (types === undefined) return new Set();
    if (!Array.isArray(types) || types.length > 10000) return invalid();
    const result = new Set<string>();
    for (let i = 0; i < types.length; i++) {
      const type = types[i];
      if (
        !(i in types) ||
        typeof type !== 'string' ||
        type.length > 256 ||
        !FULL_NAME_RE.test(type)
      ) {
        return invalid();
      }
      if (result.has(type)) return invalid();
      result.add(type);
    }
    return result;
  };
  const beforeExternal = normalizeExternal(before?.externalTypes);
  const afterExternal = normalizeExternal(after?.externalTypes);
  const beforeMessages = new Map(
    before.messages.messages.map((message) => [message.fullName, message]),
  );
  const afterMessages = new Map(
    after.messages.messages.map((message) => [message.fullName, message]),
  );
  const diagnostics: ProtobufRpcTypeLossDiagnostic[] = [];
  for (const service of before.rpcs.services) {
    const afterService = after.rpcs.services.find(
      (candidate) => candidate.fullName === service.fullName,
    );
    if (!afterService) continue;
    for (const method of service.methods) {
      const retained = afterService.methods.find((candidate) => candidate.name === method.name);
      if (!retained) continue;
      for (const direction of ['request', 'response'] as const) {
        const messageType = method[direction === 'request' ? 'requestType' : 'responseType'];
        if (messageType !== retained[direction === 'request' ? 'requestType' : 'responseType'])
          continue;
        if (after.messages.status !== 'complete') continue;
        if (afterMessages.has(messageType)) continue;
        const code =
          afterExternal.has(messageType) || beforeExternal.has(messageType)
            ? 'unresolved-external-import'
            : before.messages.status !== 'complete'
              ? undefined
              : beforeMessages.has(messageType)
                ? 'removed-message-type'
                : 'pre-existing-missing-message-type';
        if (!code) continue;
        diagnostics.push({
          code,
          fullName: service.fullName,
          methodName: method.name,
          direction,
          messageType,
          ...(method.source ? { beforeSource: method.source } : {}),
          ...(retained.source ? { afterSource: retained.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareText(a.fullName, b.fullName) ||
      compareText(a.methodName, b.methodName) ||
      compareText(a.direction, b.direction) ||
      compareText(a.messageType, b.messageType),
  );
  return {
    validatorVersion: PROTOBUF_RPC_TYPE_LOSS_VERSION,
    status:
      rpcDelta.status === 'compared' &&
      before.messages.status === 'complete' &&
      after.messages.status === 'complete'
        ? 'compared'
        : 'inconclusive',
    diagnostics,
  };
}

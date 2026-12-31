import {
  diffProtobufFields,
  type ProtobufInventory,
  type ProtobufSourceRef,
} from './protobuf-field-delta.js';
import { diffProtobufRpcs, type ProtobufServiceInventory } from './protobuf-rpc-delta.js';

export const PROTOBUF_RPC_FIELD_IMPACT_VERSION = '1.0.0';
const MAX_IMPACTS = 10_000;

type Direction = 'request' | 'response';

export type ProtobufRpcFieldImpactDiagnostic =
  | {
      readonly code: 'removed-field';
      readonly fullName: string;
      readonly methodName: string;
      readonly direction: Direction;
      readonly messageType: string;
      readonly fieldNumber: number;
      readonly fieldName: string;
      readonly fieldType: string;
      readonly beforeSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'changed-field-type';
      readonly fullName: string;
      readonly methodName: string;
      readonly direction: Direction;
      readonly messageType: string;
      readonly fieldNumber: number;
      readonly beforeName: string;
      readonly afterName: string;
      readonly beforeType: string;
      readonly afterType: string;
      readonly beforeSource?: ProtobufSourceRef;
      readonly afterSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly fullName: string;
      readonly methodName: string;
      readonly direction: Direction;
      readonly messageType: string;
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'message-missing';
      readonly fullName: string;
      readonly methodName: string;
      readonly direction: Direction;
      readonly messageType: string;
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly methodName: string;
      readonly direction: Direction;
      readonly messageType: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufRpcFieldImpactResult {
  readonly validatorVersion: typeof PROTOBUF_RPC_FIELD_IMPACT_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufRpcFieldImpactDiagnostic[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function addImpact(
  output: ProtobufRpcFieldImpactDiagnostic[],
  diagnostic: ProtobufRpcFieldImpactDiagnostic,
): void {
  if (output.length >= MAX_IMPACTS) throw new Error('protobuf RPC field impact limit exceeded');
  output.push(diagnostic);
}

/** Compares field deltas only for retained methods with unchanged message types. */
export function diffProtobufRpcFieldImpact(input: {
  readonly beforeRpcs: ProtobufServiceInventory;
  readonly afterRpcs: ProtobufServiceInventory;
  readonly beforeMessages: ProtobufInventory;
  readonly afterMessages: ProtobufInventory;
}): ProtobufRpcFieldImpactResult {
  const rpcResult = diffProtobufRpcs({ before: input.beforeRpcs, after: input.afterRpcs });
  const validatedMessages = diffProtobufFields({
    before: input.beforeMessages,
    after: input.afterMessages,
  });
  const diagnostics: ProtobufRpcFieldImpactDiagnostic[] = [];
  let inconclusive =
    rpcResult.status === 'inconclusive' || validatedMessages.status === 'inconclusive';
  const oldServices = new Map(
    input.beforeRpcs.services.map((service) => [service.fullName, service]),
  );
  const newServices = new Map(
    input.afterRpcs.services.map((service) => [service.fullName, service]),
  );
  const afterMessages = new Map(
    input.afterMessages.messages.map((message) => [message.fullName, message]),
  );
  const beforeMessages = new Map(
    input.beforeMessages.messages.map((message) => [message.fullName, message]),
  );
  const pairs: {
    fullName: string;
    methodName: string;
    direction: Direction;
    messageType: string;
  }[] = [];

  for (const fullName of [...oldServices.keys()]
    .filter((name) => newServices.has(name))
    .sort(compare)) {
    const oldService = oldServices.get(fullName)!;
    const newService = newServices.get(fullName)!;
    const newMethods = new Map(newService.methods.map((method) => [method.name, method]));
    for (const oldMethod of [...oldService.methods].sort((a, b) => compare(a.name, b.name))) {
      const newMethod = newMethods.get(oldMethod.name);
      if (!newMethod) continue;
      for (const [direction, oldType, newType] of [
        ['request', oldMethod.requestType, newMethod.requestType],
        ['response', oldMethod.responseType, newMethod.responseType],
      ] as const) {
        if (oldType === newType)
          pairs.push({ fullName, methodName: oldMethod.name, direction, messageType: oldType });
      }
    }
  }
  if (pairs.length > MAX_IMPACTS) throw new Error('protobuf RPC field impact limit exceeded');

  const deltaCache = new Map<string, ReturnType<typeof diffProtobufFields>>();
  for (const pair of pairs) {
    const { fullName, methodName, direction, messageType } = pair;
    const oldMessage = beforeMessages.get(messageType);
    const newMessage = afterMessages.get(messageType);

    for (const [side, inventory] of [
      ['before', input.beforeMessages],
      ['after', input.afterMessages],
    ] as const) {
      if (inventory.status !== 'complete') {
        inconclusive = true;
        addImpact(diagnostics, {
          code: inventory.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
          fullName,
          methodName,
          direction,
          messageType,
          side,
          evidenceLevel: 'static_tool',
        });
      }
    }
    if (!oldMessage || !newMessage) {
      inconclusive = true;
      if (!oldMessage)
        addImpact(diagnostics, {
          code: 'message-missing',
          fullName,
          methodName,
          direction,
          messageType,
          side: 'before',
          evidenceLevel: 'static_tool',
        });
      if (!newMessage)
        addImpact(diagnostics, {
          code: 'message-missing',
          fullName,
          methodName,
          direction,
          messageType,
          side: 'after',
          evidenceLevel: 'static_tool',
        });
      continue;
    }
    const cacheKey = messageType;
    let delta = deltaCache.get(cacheKey);
    if (!delta) {
      delta = diffProtobufFields({
        before: { status: input.beforeMessages.status, messages: [oldMessage] },
        after: { status: input.afterMessages.status, messages: [newMessage] },
      });
      deltaCache.set(cacheKey, delta);
    }
    if (delta.status === 'inconclusive') inconclusive = true;
    for (const item of delta.diagnostics) {
      const base = {
        fullName,
        methodName,
        direction,
        messageType,
        evidenceLevel: 'static_tool' as const,
      };
      if (item.code === 'inventory-incomplete' || item.code === 'inventory-unknown') {
        // Inventory status was attached to the reference above.
        continue;
      }
      if (item.code === 'incomplete-message') {
        addImpact(diagnostics, {
          ...base,
          code: item.code,
          side: item.side,
          ...(item.source ? { source: item.source } : {}),
        });
      } else if (item.code === 'removed-field') {
        addImpact(diagnostics, {
          ...base,
          code: item.code,
          fieldNumber: item.fieldNumber,
          fieldName: item.fieldName,
          fieldType: item.fieldType,
          ...(item.beforeSource ? { beforeSource: item.beforeSource } : {}),
        });
      } else if (item.code === 'changed-field-type') {
        addImpact(diagnostics, {
          ...base,
          code: item.code,
          fieldNumber: item.fieldNumber,
          beforeName: item.beforeName,
          afterName: item.afterName,
          beforeType: item.beforeType,
          afterType: item.afterType,
          ...(item.beforeSource ? { beforeSource: item.beforeSource } : {}),
          ...(item.afterSource ? { afterSource: item.afterSource } : {}),
        });
      }
    }
  }

  return {
    validatorVersion: PROTOBUF_RPC_FIELD_IMPACT_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

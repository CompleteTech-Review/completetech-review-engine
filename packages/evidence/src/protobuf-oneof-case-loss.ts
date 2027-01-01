import {
  diffProtobufOneofMembership,
  type ProtobufOneofInventory,
  type ProtobufOneofMessage,
} from './protobuf-oneof-membership.js';
import {
  diffProtobufRpcs,
  type ProtobufRpcDiagnostic,
  type ProtobufServiceInventory,
  type ProtobufSourceRef,
} from './protobuf-rpc-delta.js';
import {
  diffProtobufRpcFieldImpact,
  type ProtobufRpcFieldImpactDiagnostic,
} from './protobuf-rpc-field-impact.js';

export const PROTOBUF_ONEOF_CASE_LOSS_VERSION = '1.0.0';

interface LostCase {
  readonly fieldNumber: number;
  readonly fieldName: string;
  readonly beforeSource?: ProtobufSourceRef;
}

export interface ProtobufOneofCaseLossObservation {
  readonly code: 'oneof-case-loss';
  readonly fullName: string;
  readonly methodName: string;
  readonly requestType: string;
  readonly beforeServiceSource?: ProtobufSourceRef;
  readonly afterServiceSource?: ProtobufSourceRef;
  readonly beforeMethodSource?: ProtobufSourceRef;
  readonly afterMethodSource?: ProtobufSourceRef;
  readonly beforeMessageSource?: ProtobufSourceRef;
  readonly afterMessageSource?: ProtobufSourceRef;
  readonly groups: readonly {
    readonly oneof: string;
    readonly loss: 'complete' | 'partial';
    readonly lostCases: readonly LostCase[];
  }[];
  readonly evidenceLevel: 'static_tool';
}

type IncompleteMessage = Extract<ProtobufRpcFieldImpactDiagnostic, { code: 'incomplete-message' }>;
export type ProtobufOneofCaseLossDiagnostic =
  | Extract<ProtobufRpcDiagnostic, { code: 'incomplete-service' }>
  | (Extract<ProtobufRpcDiagnostic, { code: 'inventory-incomplete' | 'inventory-unknown' }> & {
      readonly inventory: 'rpcs' | 'messages';
    })
  | Extract<ProtobufRpcFieldImpactDiagnostic, { code: 'message-missing' | 'incomplete-message' }>
  | (Omit<IncompleteMessage, 'code'> & { readonly code: 'unresolved-membership' });

export interface ProtobufOneofCaseLossResult {
  readonly validatorVersion: typeof PROTOBUF_ONEOF_CASE_LOSS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufOneofCaseLossDiagnostic[];
  readonly observations: readonly ProtobufOneofCaseLossObservation[];
}

type Side = 'before' | 'after';

function requestInventory(
  inventory: ProtobufServiceInventory,
  side: Side,
): ProtobufServiceInventory {
  // The impact comparator matches directions independently. Distinct response types
  // keep response-only fan-out and missing replies out of the request budget.
  return {
    status: inventory.status,
    services: inventory.services.map((service) => ({
      ...service,
      methods: service.methods.map((method) => ({ ...method, responseType: side })),
    })),
  };
}

function indexMessages(inventory: ProtobufOneofInventory) {
  // Validate one side at a time to avoid constructing peer lists for every retained field.
  diffProtobufOneofMembership({ before: inventory, after: { status: 'complete', messages: [] } });
  const byName = new Map<string, ProtobufOneofMessage>();
  const unresolved = new Set<string>();
  const messages = inventory.messages.map((message) => {
    byName.set(message.fullName, message);
    // Treat unknown membership as an incomplete descriptor for the bounded RPC join.
    if (!message.incomplete && message.fields.some((field) => field.unresolved)) {
      unresolved.add(message.fullName);
      return { ...message, incomplete: true };
    }
    return message;
  });
  return { byName, unresolved, inventory: { status: inventory.status, messages } };
}

function membership(message: ProtobufOneofMessage) {
  const byNumber = new Map<number, string>();
  const sizes = new Map<string, number>();
  for (const field of message.fields) {
    if (field.oneof === undefined || field.syntheticOptionalOneof || field.unresolved) continue;
    byNumber.set(field.number, field.oneof);
    sizes.set(field.oneof, (sizes.get(field.oneof) ?? 0) + 1);
  }
  return { byNumber, sizes };
}

function indexServices(inventory: ProtobufServiceInventory) {
  return new Map(
    inventory.services.map((service) => [
      service.fullName,
      {
        source: service.source,
        methods: new Map(service.methods.map((method) => [method.name, method])),
      },
    ]),
  );
}

const copySource = ({ file, line }: ProtobufSourceRef): ProtobufSourceRef => ({ file, line });

/** Compare declared cases on direct request types using caller-bound normalized inventories. */
export function diffProtobufOneofCaseLoss(input: {
  readonly beforeRpcs: ProtobufServiceInventory;
  readonly afterRpcs: ProtobufServiceInventory;
  readonly beforeMessages: ProtobufOneofInventory;
  readonly afterMessages: ProtobufOneofInventory;
}): ProtobufOneofCaseLossResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const rpc = diffProtobufRpcs({ before: input.beforeRpcs, after: input.afterRpcs });
  const before = indexMessages(input.beforeMessages);
  const after = indexMessages(input.afterMessages);
  const impact = diffProtobufRpcFieldImpact({
    beforeRpcs: requestInventory(input.beforeRpcs, 'before'),
    afterRpcs: requestInventory(input.afterRpcs, 'after'),
    beforeMessages: before.inventory,
    afterMessages: after.inventory,
  });

  const diagnostics: ProtobufOneofCaseLossDiagnostic[] = [];
  const incompleteServices = new Set<string>();
  for (const item of rpc.diagnostics) {
    if (item.code === 'inventory-incomplete' || item.code === 'inventory-unknown') {
      diagnostics.push({ ...item, inventory: 'rpcs' });
    } else if (item.code === 'incomplete-service') {
      incompleteServices.add(item.fullName);
      diagnostics.push(item);
    }
  }

  const inventoriesComplete = [
    input.beforeRpcs,
    input.afterRpcs,
    input.beforeMessages,
    input.afterMessages,
  ].every((inventory) => inventory.status === 'complete');
  // Only complete original groups give a reliable denominator for partial loss.
  const memberships = new Map(
    before.inventory.messages
      .filter((message) => !message.incomplete)
      .map((message) => [message.fullName, membership(message)]),
  );
  const losses = new Map<
    string,
    {
      fullName: string;
      methodName: string;
      requestType: string;
      groups: Map<string, LostCase[]>;
    }
  >();
  for (const item of impact.diagnostics) {
    if (item.code === 'inventory-incomplete' || item.code === 'inventory-unknown') {
      diagnostics.push({ ...item, inventory: 'messages' });
      continue;
    }
    if (item.direction !== 'request') continue;
    if (item.code === 'message-missing') {
      diagnostics.push(item);
      continue;
    }
    if (item.code === 'incomplete-message') {
      const revision = item.side === 'before' ? before : after;
      diagnostics.push(
        revision.unresolved.has(item.messageType)
          ? { ...item, code: 'unresolved-membership' }
          : item,
      );
      continue;
    }
    if (
      item.code !== 'removed-field' ||
      !inventoriesComplete ||
      incompleteServices.has(item.fullName)
    )
      continue;
    const { fullName, methodName, messageType, fieldNumber, fieldName, beforeSource } = item;
    const group = memberships.get(messageType)?.byNumber.get(fieldNumber);
    if (group === undefined) continue;

    const key = `${fullName}/${methodName}`;
    let rpcLoss = losses.get(key);
    if (!rpcLoss) {
      rpcLoss = { fullName, methodName, requestType: messageType, groups: new Map() };
      losses.set(key, rpcLoss);
    }
    const cases = rpcLoss.groups.get(group) ?? [];
    cases.push({ fieldNumber, fieldName, ...(beforeSource ? { beforeSource } : {}) });
    rpcLoss.groups.set(group, cases);
  }

  // Impact order is by full service name, method and numeric field number.
  const oldServices = indexServices(input.beforeRpcs);
  const newServices = indexServices(input.afterRpcs);
  const observations: ProtobufOneofCaseLossObservation[] = [];
  for (const { fullName, methodName, requestType, groups } of losses.values()) {
    const oldService = oldServices.get(fullName)!;
    const newService = newServices.get(fullName)!;
    const oldMethod = oldService.methods.get(methodName)!;
    const newMethod = newService.methods.get(methodName)!;
    const oldMessage = before.byName.get(requestType)!;
    const newMessage = after.byName.get(requestType)!;
    const { sizes } = memberships.get(requestType)!;
    observations.push({
      code: 'oneof-case-loss',
      fullName,
      methodName,
      requestType,
      ...(oldService.source ? { beforeServiceSource: copySource(oldService.source) } : {}),
      ...(newService.source ? { afterServiceSource: copySource(newService.source) } : {}),
      ...(oldMethod.source ? { beforeMethodSource: copySource(oldMethod.source) } : {}),
      ...(newMethod.source ? { afterMethodSource: copySource(newMethod.source) } : {}),
      ...(oldMessage.source ? { beforeMessageSource: copySource(oldMessage.source) } : {}),
      ...(newMessage.source ? { afterMessageSource: copySource(newMessage.source) } : {}),
      groups: [...groups.keys()].sort().map((oneof) => {
        const lostCases = groups.get(oneof)!;
        return {
          oneof,
          loss: lostCases.length === sizes.get(oneof) ? 'complete' : 'partial',
          lostCases,
        };
      }),
      evidenceLevel: 'static_tool',
    });
  }
  return {
    validatorVersion: PROTOBUF_ONEOF_CASE_LOSS_VERSION,
    status: diagnostics.length ? 'inconclusive' : 'compared',
    diagnostics,
    observations,
  };
}

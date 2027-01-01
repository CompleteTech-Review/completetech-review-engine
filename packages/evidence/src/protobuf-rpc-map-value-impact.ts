import {
  diffProtobufFields,
  type ProtobufInventory,
  type ProtobufMessage,
  type ProtobufSourceRef,
} from './protobuf-field-delta.js';
import { diffProtobufRpcs, type ProtobufServiceInventory } from './protobuf-rpc-delta.js';

/** Offline trace from changed protobuf map value types to retained RPC directions. */
export const PROTOBUF_RPC_MAP_VALUE_IMPACT_VERSION = '1.0.0';

const MAX_IMPACTS = 10_000;
const MAX_GRAPH_VISITS = 10_000;

const MAP_TYPE_RE =
  /^map<([A-Za-z0-9_]+),\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)>$/;
const MAP_KEY_TYPES = new Set([
  'int32',
  'int64',
  'uint32',
  'uint64',
  'sint32',
  'sint64',
  'fixed32',
  'fixed64',
  'sfixed32',
  'sfixed64',
  'bool',
  'string',
]);
const SCALAR_TYPES = new Set([...MAP_KEY_TYPES, 'double', 'float', 'bytes']);

type Direction = 'request' | 'response';

export interface ProtobufMapValueType {
  readonly kind: 'scalar' | 'message';
  readonly identity: string;
}

export interface ProtobufFieldPathStep {
  readonly fieldNumber: number;
  readonly fieldName: string;
}

export type ProtobufRpcMapValueImpactDiagnostic =
  | {
      readonly code: 'changed-map-value-type';
      readonly fullName: string;
      readonly methodName: string;
      readonly direction: Direction;
      readonly rootMessageType: string;
      readonly messageType: string;
      readonly fieldNumber: number;
      readonly fieldPath: readonly ProtobufFieldPathStep[];
      readonly beforeName: string;
      readonly afterName: string;
      readonly fieldRenamed: boolean;
      readonly beforeValueType: ProtobufMapValueType;
      readonly afterValueType: ProtobufMapValueType;
      readonly beforeSource?: ProtobufSourceRef;
      readonly afterSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'message-missing';
      readonly fullName: string;
      readonly methodName: string;
      readonly direction: Direction;
      readonly rootMessageType: string;
      readonly messageType: string;
      readonly fieldPath: readonly ProtobufFieldPathStep[];
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly methodName: string;
      readonly direction: Direction;
      readonly rootMessageType: string;
      readonly messageType: string;
      readonly fieldPath: readonly ProtobufFieldPathStep[];
      readonly side: 'before' | 'after';
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufRpcMapValueImpactResult {
  readonly validatorVersion: typeof PROTOBUF_RPC_MAP_VALUE_IMPACT_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufRpcMapValueImpactDiagnostic[];
}

interface ParsedMapType {
  readonly keyType: string;
  readonly valueType: ProtobufMapValueType;
}

interface MapValueChange {
  readonly messageType: string;
  readonly fieldNumber: number;
  readonly beforeName: string;
  readonly afterName: string;
  readonly fieldRenamed: boolean;
  readonly beforeValueType: ProtobufMapValueType;
  readonly afterValueType: ProtobufMapValueType;
  readonly beforeSource?: ProtobufSourceRef;
  readonly afterSource?: ProtobufSourceRef;
}

interface GraphFinding {
  readonly kind: 'change' | 'missing' | 'incomplete';
  readonly messageType: string;
  readonly fieldPath: readonly ProtobufFieldPathStep[];
  readonly change?: MapValueChange;
  readonly side?: 'before' | 'after';
  readonly source?: ProtobufSourceRef;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function invalid(): never {
  throw new Error('invalid normalized input');
}

function addDiagnostic(
  output: ProtobufRpcMapValueImpactDiagnostic[],
  diagnostic: ProtobufRpcMapValueImpactDiagnostic,
): void {
  if (output.length >= MAX_IMPACTS) throw new Error('protobuf RPC map value impact limit exceeded');
  output.push(diagnostic);
}

function parseMapType(type: string): ParsedMapType | undefined {
  if (!type.startsWith('map<')) return undefined;
  const match = MAP_TYPE_RE.exec(type);
  if (!match) return invalid();
  const keyType = match[1]!;
  const valueIdentity = match[2]!;
  if (!MAP_KEY_TYPES.has(keyType)) return invalid();
  return {
    keyType,
    valueType: {
      kind: SCALAR_TYPES.has(valueIdentity) ? 'scalar' : 'message',
      identity: valueIdentity,
    },
  };
}

function referencedMessageType(type: string): string | undefined {
  const parsed = parseMapType(type);
  if (parsed) return parsed.valueType.kind === 'message' ? parsed.valueType.identity : undefined;
  return SCALAR_TYPES.has(type) ? undefined : type;
}

function validateMapTypes(messages: readonly ProtobufMessage[]): void {
  for (const message of messages) {
    for (const field of message.fields) {
      parseMapType(field.type);
    }
  }
}

function collectMapValueChanges(
  beforeMessages: Map<string, ProtobufMessage>,
  afterMessages: Map<string, ProtobufMessage>,
): Map<string, MapValueChange[]> {
  const changesByMessage = new Map<string, MapValueChange[]>();

  for (const [fullName, oldMessage] of beforeMessages) {
    const newMessage = afterMessages.get(fullName);
    if (!newMessage) continue;
    const newFields = new Map(newMessage.fields.map((field) => [field.number, field]));
    const sortedOldFields = [...oldMessage.fields].sort((a, b) => a.number - b.number);
    const changes: MapValueChange[] = [];

    for (const oldField of sortedOldFields) {
      const newField = newFields.get(oldField.number);
      if (!newField) continue;
      const oldMap = parseMapType(oldField.type);
      const newMap = parseMapType(newField.type);
      if (!oldMap || !newMap) continue;
      if (
        oldMap.valueType.kind === newMap.valueType.kind &&
        oldMap.valueType.identity === newMap.valueType.identity
      ) {
        continue;
      }
      changes.push({
        messageType: fullName,
        fieldNumber: oldField.number,
        beforeName: oldField.name,
        afterName: newField.name,
        fieldRenamed: oldField.name !== newField.name,
        beforeValueType: oldMap.valueType,
        afterValueType: newMap.valueType,
        ...(oldField.source ? { beforeSource: oldField.source } : {}),
        ...(newField.source ? { afterSource: newField.source } : {}),
      });
    }

    if (changes.length > 0) changesByMessage.set(fullName, changes);
  }

  return changesByMessage;
}

function traceRootMessage(
  rootMessageType: string,
  beforeMessages: Map<string, ProtobufMessage>,
  afterMessages: Map<string, ProtobufMessage>,
  changesByMessage: Map<string, MapValueChange[]>,
): { findings: GraphFinding[]; inconclusive: boolean } {
  const findings: GraphFinding[] = [];
  const visited = new Set<string>();
  const reportedMissing = new Set<string>();
  let inconclusive = false;
  let visits = 0;

  if (!beforeMessages.has(rootMessageType)) {
    inconclusive = true;
    findings.push({
      kind: 'missing',
      messageType: rootMessageType,
      fieldPath: [],
      side: 'before',
    });
    if (!afterMessages.has(rootMessageType)) {
      findings.push({
        kind: 'missing',
        messageType: rootMessageType,
        fieldPath: [],
        side: 'after',
      });
    }
    return { findings, inconclusive };
  }

  const queue: { messageType: string; fieldPath: readonly ProtobufFieldPathStep[] }[] = [
    { messageType: rootMessageType, fieldPath: [] },
  ];
  visited.add(rootMessageType);

  let head = 0;
  while (head < queue.length) {
    const current = queue[head++]!;
    visits += 1;
    if (visits > MAX_GRAPH_VISITS) {
      throw new Error('protobuf RPC map value impact limit exceeded');
    }

    const oldMessage = beforeMessages.get(current.messageType)!;
    const newMessage = afterMessages.get(current.messageType);

    if (oldMessage.incomplete) {
      inconclusive = true;
      findings.push({
        kind: 'incomplete',
        messageType: current.messageType,
        fieldPath: current.fieldPath,
        side: 'before',
        ...(oldMessage.source ? { source: oldMessage.source } : {}),
      });
    }

    if (!newMessage) {
      const missingKey = `after\0${current.messageType}`;
      if (!reportedMissing.has(missingKey)) {
        reportedMissing.add(missingKey);
        inconclusive = true;
        findings.push({
          kind: 'missing',
          messageType: current.messageType,
          fieldPath: current.fieldPath,
          side: 'after',
        });
      }
    } else if (newMessage.incomplete) {
      inconclusive = true;
      findings.push({
        kind: 'incomplete',
        messageType: current.messageType,
        fieldPath: current.fieldPath,
        side: 'after',
        ...(newMessage.source ? { source: newMessage.source } : {}),
      });
    }

    const changes = changesByMessage.get(current.messageType);
    if (changes) {
      for (const change of changes) {
        findings.push({
          kind: 'change',
          messageType: current.messageType,
          fieldPath: [
            ...current.fieldPath,
            { fieldNumber: change.fieldNumber, fieldName: change.beforeName },
          ],
          change,
        });
      }
    }

    const sortedFields = [...oldMessage.fields].sort((a, b) => a.number - b.number);
    for (const field of sortedFields) {
      const target = referencedMessageType(field.type);
      if (!target) continue;
      const nextPath = [...current.fieldPath, { fieldNumber: field.number, fieldName: field.name }];
      if (!beforeMessages.has(target)) {
        const missingKey = `before\0${target}`;
        if (!reportedMissing.has(missingKey)) {
          reportedMissing.add(missingKey);
          inconclusive = true;
          findings.push({
            kind: 'missing',
            messageType: target,
            fieldPath: nextPath,
            side: 'before',
          });
        }
        continue;
      }
      if (!visited.has(target)) {
        visited.add(target);
        queue.push({ messageType: target, fieldPath: nextPath });
      }
    }
  }

  return { findings, inconclusive };
}

/**
 * Traces changed protobuf map value types (matched by message full name and stable field number)
 * to retained RPC request and response directions along the shortest reachable field path.
 */
export function diffProtobufRpcMapValueImpact(input: {
  readonly beforeRpcs: ProtobufServiceInventory;
  readonly afterRpcs: ProtobufServiceInventory;
  readonly beforeMessages: ProtobufInventory;
  readonly afterMessages: ProtobufInventory;
}): ProtobufRpcMapValueImpactResult {
  const rpcResult = diffProtobufRpcs({ before: input.beforeRpcs, after: input.afterRpcs });
  const fieldResult = diffProtobufFields({
    before: input.beforeMessages,
    after: input.afterMessages,
  });
  validateMapTypes(input.beforeMessages.messages);
  validateMapTypes(input.afterMessages.messages);

  const inventoryDiagnostics: ProtobufRpcMapValueImpactDiagnostic[] = [];
  const diagnostics: ProtobufRpcMapValueImpactDiagnostic[] = [];
  let inconclusive = rpcResult.status === 'inconclusive' || fieldResult.status === 'inconclusive';

  for (const [side, inventory] of [
    ['before', input.beforeMessages],
    ['after', input.afterMessages],
  ] as const) {
    if (inventory.status === 'complete') continue;
    inconclusive = true;
    inventoryDiagnostics.push({
      code: inventory.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      side,
      evidenceLevel: 'static_tool',
    });
  }

  const oldServices = new Map(
    input.beforeRpcs.services.map((service) => [service.fullName, service]),
  );
  const newServices = new Map(
    input.afterRpcs.services.map((service) => [service.fullName, service]),
  );
  const beforeMessages = new Map(
    input.beforeMessages.messages.map((message) => [message.fullName, message]),
  );
  const afterMessages = new Map(
    input.afterMessages.messages.map((message) => [message.fullName, message]),
  );
  const changesByMessage = collectMapValueChanges(beforeMessages, afterMessages);

  const pairs: {
    fullName: string;
    methodName: string;
    direction: Direction;
    rootMessageType: string;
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
        if (oldType === newType) {
          pairs.push({
            fullName,
            methodName: oldMethod.name,
            direction,
            rootMessageType: oldType,
          });
        }
      }
    }
  }
  if (pairs.length > MAX_IMPACTS) throw new Error('protobuf RPC map value impact limit exceeded');

  const traceCache = new Map<string, ReturnType<typeof traceRootMessage>>();
  for (const pair of pairs) {
    let trace = traceCache.get(pair.rootMessageType);
    if (!trace) {
      trace = traceRootMessage(
        pair.rootMessageType,
        beforeMessages,
        afterMessages,
        changesByMessage,
      );
      traceCache.set(pair.rootMessageType, trace);
    }
    if (trace.inconclusive) inconclusive = true;

    const base = {
      fullName: pair.fullName,
      methodName: pair.methodName,
      direction: pair.direction,
      rootMessageType: pair.rootMessageType,
      evidenceLevel: 'static_tool' as const,
    };

    for (const finding of trace.findings) {
      if (finding.kind === 'missing') {
        addDiagnostic(diagnostics, {
          ...base,
          code: 'message-missing',
          messageType: finding.messageType,
          fieldPath: finding.fieldPath,
          side: finding.side!,
        });
      } else if (finding.kind === 'incomplete') {
        addDiagnostic(diagnostics, {
          ...base,
          code: 'incomplete-message',
          messageType: finding.messageType,
          fieldPath: finding.fieldPath,
          side: finding.side!,
          ...(finding.source ? { source: finding.source } : {}),
        });
      } else {
        const change = finding.change!;
        addDiagnostic(diagnostics, {
          ...base,
          code: 'changed-map-value-type',
          messageType: change.messageType,
          fieldNumber: change.fieldNumber,
          fieldPath: finding.fieldPath,
          beforeName: change.beforeName,
          afterName: change.afterName,
          fieldRenamed: change.fieldRenamed,
          beforeValueType: change.beforeValueType,
          afterValueType: change.afterValueType,
          ...(change.beforeSource ? { beforeSource: change.beforeSource } : {}),
          ...(change.afterSource ? { afterSource: change.afterSource } : {}),
        });
      }
    }
  }

  return {
    validatorVersion: PROTOBUF_RPC_MAP_VALUE_IMPACT_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics: [...inventoryDiagnostics, ...diagnostics],
  };
}

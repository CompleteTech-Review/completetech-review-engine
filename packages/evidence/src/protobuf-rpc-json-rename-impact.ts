import { diffProtobufRpcs, type ProtobufServiceInventory } from './protobuf-rpc-delta.js';

/** Offline mapping of effective protobuf JSON-name changes to retained RPC methods. */
export const PROTOBUF_RPC_JSON_RENAME_IMPACT_VERSION = '1.0.0';

export interface ProtobufRpcJsonField {
  readonly number: number;
  readonly name: string;
  /** Effective name after applying an explicit json_name override. */
  readonly jsonName?: string;
  /** Fully qualified message identity for message-typed fields. */
  readonly messageType?: string;
  /** The field's import or target could not be resolved by the caller. */
  readonly unresolved?: boolean;
}
export interface ProtobufRpcJsonMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufRpcJsonField[];
  readonly incomplete?: boolean;
}
export interface ProtobufRpcJsonMessageInventory {
  readonly status: 'complete' | 'incomplete' | 'unknown';
  readonly messages: readonly ProtobufRpcJsonMessage[];
}
export interface ProtobufRpcJsonRenameImpact {
  readonly fullName: string;
  readonly methodName: string;
  readonly direction: 'request' | 'response';
  readonly messageName: string;
  readonly fieldNumber: number;
  /** Field numbers from the RPC root through the changed field, inclusive. */
  readonly fieldPath: readonly number[];
  readonly beforeJsonName: string;
  readonly afterJsonName: string;
  readonly evidenceLevel: 'static_tool';
}
export type ProtobufRpcJsonRenameDiagnostic =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message' | 'unresolved-message-reference' | 'missing-json-name';
      readonly side: 'before' | 'after';
      readonly fullName: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-service';
      readonly side: 'before' | 'after';
      readonly fullName: string;
      readonly evidenceLevel: 'static_tool';
    };
export interface ProtobufRpcJsonRenameImpactResult {
  readonly validatorVersion: typeof PROTOBUF_RPC_JSON_RENAME_IMPACT_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufRpcJsonRenameDiagnostic[];
  readonly impacts: readonly ProtobufRpcJsonRenameImpact[];
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

function normalize(raw: unknown): Map<string, ProtobufRpcJsonMessage> {
  if (
    !plain(raw) ||
    !['complete', 'incomplete', 'unknown'].includes(String(raw.status)) ||
    !Array.isArray(raw.messages) ||
    raw.messages.length > MAX_MESSAGES
  )
    return invalid();
  let count = 0;
  const result = new Map<string, ProtobufRpcJsonMessage>();
  for (const item of raw.messages) {
    if (
      !plain(item) ||
      typeof item.fullName !== 'string' ||
      item.fullName.length > 256 ||
      !FULL_NAME_RE.test(item.fullName) ||
      !Array.isArray(item.fields) ||
      (item.incomplete !== undefined && typeof item.incomplete !== 'boolean') ||
      result.has(item.fullName)
    )
      return invalid();
    count += item.fields.length;
    if (count > MAX_FIELDS) return invalid();
    const nums = new Set<number>();
    const fields: ProtobufRpcJsonField[] = [];
    for (const f of item.fields) {
      if (
        !plain(f) ||
        typeof f.number !== 'number' ||
        !Number.isSafeInteger(f.number) ||
        f.number < 1 ||
        f.number > 536870911 ||
        typeof f.name !== 'string' ||
        !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(f.name) ||
        (f.jsonName !== undefined &&
          (typeof f.jsonName !== 'string' || f.jsonName.length < 1 || f.jsonName.length > 256)) ||
        (f.messageType !== undefined &&
          (typeof f.messageType !== 'string' || !FULL_NAME_RE.test(f.messageType))) ||
        (f.unresolved !== undefined && typeof f.unresolved !== 'boolean') ||
        nums.has(f.number)
      )
        return invalid();
      nums.add(f.number);
      fields.push({
        number: f.number,
        name: f.name,
        ...(f.jsonName === undefined ? {} : { jsonName: f.jsonName }),
        ...(f.messageType === undefined ? {} : { messageType: f.messageType }),
        ...(f.unresolved ? { unresolved: true } : {}),
      });
    }
    result.set(item.fullName, {
      fullName: item.fullName,
      fields,
      ...(item.incomplete ? { incomplete: true } : {}),
    });
  }
  return result;
}

function shortestPath(
  root: string,
  target: string,
  messages: Map<string, ProtobufRpcJsonMessage>,
): number[] | undefined {
  const queue: { name: string; path: number[] }[] = [{ name: root, path: [] }];
  const visited = new Set([root]);
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    if (current.name === target) return current.path;
    const message = messages.get(current.name);
    if (!message) continue;
    const refs = message.fields
      .filter((f) => f.messageType && !f.unresolved)
      .slice()
      .sort((a, b) => a.number - b.number || cmp(a.messageType!, b.messageType!));
    for (const field of refs)
      if (!visited.has(field.messageType!)) {
        visited.add(field.messageType!);
        queue.push({ name: field.messageType!, path: [...current.path, field.number] });
      }
  }
  return undefined;
}

/** Caller authenticates and binds normalized RPC and message inventories to revisions. */
export function diffProtobufRpcJsonRenameImpact(input: {
  readonly beforeServices: ProtobufServiceInventory;
  readonly afterServices: ProtobufServiceInventory;
  readonly beforeMessages: ProtobufRpcJsonMessageInventory;
  readonly afterMessages: ProtobufRpcJsonMessageInventory;
}): ProtobufRpcJsonRenameImpactResult {
  if (!plain(input)) return invalid();
  const rpc = diffProtobufRpcs({ before: input.beforeServices, after: input.afterServices });
  const before = normalize(input.beforeMessages);
  const after = normalize(input.afterMessages);
  const diagnostics: ProtobufRpcJsonRenameDiagnostic[] = [];
  const impacts: ProtobufRpcJsonRenameImpact[] = [];
  let inconclusive = rpc.status === 'inconclusive';
  for (const diagnostic of rpc.diagnostics) {
    if (diagnostic.code === 'inventory-incomplete' || diagnostic.code === 'inventory-unknown')
      diagnostics.push({
        code: diagnostic.code,
        side: diagnostic.side,
        evidenceLevel: 'static_tool',
      });
    else if (diagnostic.code === 'incomplete-service')
      diagnostics.push({
        code: 'incomplete-service',
        side: diagnostic.side,
        fullName: diagnostic.fullName,
        evidenceLevel: 'static_tool',
      });
  }
  for (const [side, raw, messages] of [
    ['before', input.beforeMessages, before],
    ['after', input.afterMessages, after],
  ] as const) {
    if (raw.status !== 'complete') {
      inconclusive = true;
      diagnostics.push({
        code: raw.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
    for (const message of messages.values()) {
      if (message.incomplete) {
        inconclusive = true;
        diagnostics.push({
          code: 'incomplete-message',
          side,
          fullName: message.fullName,
          evidenceLevel: 'static_tool',
        });
      }
      if (
        message.fields.some(
          (f) => f.unresolved || (f.messageType !== undefined && !messages.has(f.messageType)),
        )
      ) {
        inconclusive = true;
        diagnostics.push({
          code: 'unresolved-message-reference',
          side,
          fullName: message.fullName,
          evidenceLevel: 'static_tool',
        });
      }
      if (message.fields.some((f) => f.jsonName === undefined)) {
        inconclusive = true;
        diagnostics.push({
          code: 'missing-json-name',
          side,
          fullName: message.fullName,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  const oldServices = new Map(input.beforeServices.services.map((s) => [s.fullName, s]));
  const newServices = new Map(input.afterServices.services.map((s) => [s.fullName, s]));
  const changed = [...before.keys()]
    .filter((name) => after.has(name))
    .sort(cmp)
    .flatMap((name) => {
      const a = new Map(before.get(name)!.fields.map((f) => [f.number, f]));
      const b = new Map(after.get(name)!.fields.map((f) => [f.number, f]));
      return [...a.keys()]
        .filter(
          (n) =>
            b.has(n) &&
            a.get(n)!.jsonName !== undefined &&
            b.get(n)!.jsonName !== undefined &&
            a.get(n)!.jsonName !== b.get(n)!.jsonName,
        )
        .sort((x, y) => x - y)
        .map((n) => ({ name, number: n, old: a.get(n)!, now: b.get(n)! }));
    });
  for (const serviceName of [...oldServices.keys()].filter((n) => newServices.has(n)).sort(cmp)) {
    const old = oldServices.get(serviceName)!;
    const now = newServices.get(serviceName)!;
    for (const method of old.methods
      .filter((m) => now.methods.some((x) => x.name === m.name))
      .slice()
      .sort((a, b) => cmp(a.name, b.name))) {
      const next = now.methods.find((m) => m.name === method.name)!;
      for (const [direction, root] of [
        ['request', next.requestType],
        ['response', next.responseType],
      ] as const) {
        for (const field of changed) {
          const path = shortestPath(root, field.name, after);
          if (path)
            impacts.push({
              fullName: serviceName,
              methodName: method.name,
              direction,
              messageName: field.name,
              fieldNumber: field.number,
              fieldPath: [...path, field.number],
              beforeJsonName: field.old.jsonName!,
              afterJsonName: field.now.jsonName!,
              evidenceLevel: 'static_tool',
            });
        }
      }
    }
  }
  impacts.sort(
    (a, b) =>
      cmp(a.fullName, b.fullName) ||
      cmp(a.methodName, b.methodName) ||
      cmp(a.direction, b.direction) ||
      cmp(a.messageName, b.messageName) ||
      a.fieldNumber - b.fieldNumber ||
      a.fieldPath.length - b.fieldPath.length ||
      cmp(a.fieldPath.join(','), b.fieldPath.join(',')),
  );
  diagnostics.sort(
    (a, b) =>
      cmp(a.side, b.side) ||
      cmp('fullName' in a ? a.fullName : '', 'fullName' in b ? b.fullName : '') ||
      cmp(a.code, b.code),
  );
  return {
    validatorVersion: PROTOBUF_RPC_JSON_RENAME_IMPACT_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
    impacts,
  };
}

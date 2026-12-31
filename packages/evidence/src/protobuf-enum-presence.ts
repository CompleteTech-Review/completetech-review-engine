import {
  diffProtobufFieldPresence,
  type ProtobufPresenceDiagnostic,
  type ProtobufPresenceField,
  type ProtobufPresenceInventory,
  type ProtobufPresenceMessage,
  type ProtobufPresenceSourceRef,
  type ProtobufPresenceSyntax,
  type ProtobufPresenceOneof,
} from './protobuf-field-presence.js';

/** Offline comparison of explicit presence for caller-resolved protobuf enums. */
export const PROTOBUF_ENUM_PRESENCE_VERSION = '1.0.0';

export interface ProtobufEnumPresenceField {
  readonly number: number;
  readonly name: string;
  /** Fully qualified enum identity, never a short or unresolved type name. */
  readonly type: string;
  readonly syntax?: ProtobufPresenceSyntax | undefined;
  readonly repeated: boolean;
  readonly oneof: ProtobufPresenceOneof;
  readonly source?: ProtobufPresenceSourceRef;
}

export interface ProtobufEnumPresenceMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufEnumPresenceField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufPresenceSourceRef;
}

export interface ProtobufEnumPresenceFieldInventory {
  readonly status: ProtobufPresenceInventory['status'];
  readonly messages: readonly ProtobufEnumPresenceMessage[];
}

/** Type identities only; enum values and reservations belong to other checks. */
export interface ProtobufEnumTypeInventory {
  readonly status: ProtobufPresenceInventory['status'];
  readonly types: readonly {
    readonly fullName: string;
    readonly incomplete?: boolean;
  }[];
}

export type ProtobufEnumPresenceDiagnostic =
  | {
      readonly code: 'lost-explicit-enum-presence';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly fieldName: string;
      readonly enumType: string;
      readonly beforePresence: 'explicit';
      readonly afterPresence: 'implicit';
      readonly beforeSource?: ProtobufPresenceSourceRef;
      readonly afterSource?: ProtobufPresenceSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'enum-inventory-incomplete' | 'enum-inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-enum';
      readonly enumType: string;
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unresolved-enum-type';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly enumType: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufPresenceSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | Exclude<ProtobufPresenceDiagnostic, { code: 'lost-explicit-scalar-presence' }>;

export interface ProtobufEnumPresenceResult {
  readonly validatorVersion: typeof PROTOBUF_ENUM_PRESENCE_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufEnumPresenceDiagnostic[];
}

const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const MAX_ENUM_TYPES = 1000;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function cleanTypes(raw: unknown): ProtobufEnumTypeInventory {
  if (!plain(raw)) return invalid();
  const { status, types } = raw;
  if (
    (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') ||
    !Array.isArray(types) ||
    types.length > MAX_ENUM_TYPES
  )
    return invalid();
  const seen = new Set<string>();
  for (let index = 0; index < types.length; index++) {
    if (!(index in types)) return invalid();
    const item = types[index];
    if (!plain(item)) return invalid();
    const { fullName, incomplete } = item;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      seen.has(fullName)
    )
      return invalid();
    seen.add(fullName);
  }
  return raw as unknown as ProtobufEnumTypeInventory;
}

function asPresenceInventory(
  inventory: ProtobufEnumPresenceFieldInventory,
  resolvedTypes: ReadonlySet<string>,
): ProtobufPresenceInventory {
  const messages: ProtobufPresenceMessage[] = inventory.messages.map((message) => ({
    fullName: message.fullName,
    ...(message.incomplete === undefined ? {} : { incomplete: message.incomplete }),
    ...(message.source === undefined ? {} : { source: message.source }),
    fields: message.fields
      .filter((field) => resolvedTypes.has(field.type))
      .map((field): ProtobufPresenceField => ({
        number: field.number,
        name: field.name,
        type: field.type,
        ...(field.syntax === undefined ? {} : { syntax: field.syntax }),
        kind: 'scalar',
        repeated: field.repeated,
        oneof: field.oneof,
        ...(field.source === undefined ? {} : { source: field.source }),
      })),
  }));
  return { status: inventory.status, messages };
}

function validateFieldInventory(raw: unknown): ProtobufPresenceInventory {
  if (!plain(raw) || !Array.isArray(raw.messages)) return invalid();
  const messages = raw.messages.map((message) => {
    if (!plain(message) || !Array.isArray(message.fields)) return invalid();
    return {
      ...message,
      fields: message.fields.map((field) =>
        plain(field) ? { ...field, kind: 'scalar' as const } : field,
      ),
    };
  });
  return {
    status: raw.status as ProtobufPresenceInventory['status'],
    messages: messages as unknown as ProtobufPresenceMessage[],
  };
}

function compareDiagnostic(
  a: ProtobufEnumPresenceDiagnostic,
  b: ProtobufEnumPresenceDiagnostic,
): number {
  const key = (item: ProtobufEnumPresenceDiagnostic): string =>
    [
      item.code,
      'fullName' in item ? item.fullName : '',
      'fieldNumber' in item ? String(item.fieldNumber).padStart(10, '0') : '',
      'side' in item ? item.side : '',
      'enumType' in item ? item.enumType : '',
    ].join('\0');
  return cmp(key(a), key(b));
}

/**
 * Compares only retained enum fields with the same containing message, field
 * number, and fully qualified enum type. Inventories are caller-normalized and
 * must be authenticated and bound to their intended revisions by the caller.
 */
export function diffProtobufEnumPresence(input: {
  readonly before: ProtobufEnumPresenceFieldInventory;
  readonly after: ProtobufEnumPresenceFieldInventory;
  readonly beforeEnums: ProtobufEnumTypeInventory;
  readonly afterEnums: ProtobufEnumTypeInventory;
}): ProtobufEnumPresenceResult {
  if (!plain(input)) return invalid();
  const beforeEnums = cleanTypes(input.beforeEnums);
  const afterEnums = cleanTypes(input.afterEnums);
  const beforeTypes = new Map(beforeEnums.types.map((item) => [item.fullName, item]));
  const afterTypes = new Map(afterEnums.types.map((item) => [item.fullName, item]));
  const diagnostics: ProtobufEnumPresenceDiagnostic[] = [];
  let inconclusive = false;

  for (const [side, types] of [
    ['before', beforeEnums],
    ['after', afterEnums],
  ] as const) {
    if (types.status !== 'complete') {
      inconclusive = true;
      diagnostics.push({
        code: types.status === 'unknown' ? 'enum-inventory-unknown' : 'enum-inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
    for (const item of types.types) {
      if (item.incomplete) {
        inconclusive = true;
        diagnostics.push({
          code: 'incomplete-enum',
          enumType: item.fullName,
          side,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  // Run the existing normalizer/comparator over all supplied field records first
  // so malformed descriptor metadata is rejected even when its enum is unresolved.
  const rawBefore = validateFieldInventory(input.before);
  const rawAfter = validateFieldInventory(input.after);
  diffProtobufFieldPresence({ before: rawBefore, after: rawAfter });

  const resolve = (
    inventory: ProtobufEnumPresenceFieldInventory,
    types: ProtobufEnumTypeInventory,
    known: ReadonlyMap<string, { readonly incomplete?: boolean }>,
    side: 'before' | 'after',
  ): Set<string> => {
    const usable = new Set<string>();
    for (const message of inventory.messages) {
      for (const field of message.fields) {
        const enumType = known.get(field.type);
        if (!enumType) {
          inconclusive = true;
          diagnostics.push({
            code: 'unresolved-enum-type',
            fullName: message.fullName,
            fieldNumber: field.number,
            enumType: field.type,
            side,
            ...(field.source ? { source: field.source } : {}),
            evidenceLevel: 'static_tool',
          });
          continue;
        }
        if (types.status === 'complete' && !enumType.incomplete) usable.add(field.type);
      }
    }
    return usable;
  };

  const usableBefore = resolve(input.before, beforeEnums, beforeTypes, 'before');
  const usableAfter = resolve(input.after, afterEnums, afterTypes, 'after');
  const before = asPresenceInventory(input.before, usableBefore);
  const after = asPresenceInventory(input.after, usableAfter);
  const result = diffProtobufFieldPresence({ before, after });
  inconclusive ||= result.status === 'inconclusive';
  for (const diagnostic of result.diagnostics) {
    if (diagnostic.code === 'lost-explicit-scalar-presence') {
      diagnostics.push({
        code: 'lost-explicit-enum-presence',
        fullName: diagnostic.fullName,
        fieldNumber: diagnostic.fieldNumber,
        fieldName: diagnostic.fieldName,
        enumType: diagnostic.fieldType,
        beforePresence: diagnostic.beforePresence,
        afterPresence: diagnostic.afterPresence,
        ...(diagnostic.beforeSource ? { beforeSource: diagnostic.beforeSource } : {}),
        ...(diagnostic.afterSource ? { afterSource: diagnostic.afterSource } : {}),
        evidenceLevel: 'static_tool',
      });
    } else diagnostics.push(diagnostic);
  }
  diagnostics.sort(compareDiagnostic);
  return {
    validatorVersion: PROTOBUF_ENUM_PRESENCE_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

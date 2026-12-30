/** Offline comparison of normalized protobuf scalar presence observations. */
export const PROTOBUF_FIELD_PRESENCE_VERSION = '1.0.0';

export type ProtobufPresenceSyntax = 'proto2' | 'proto3';
export type ProtobufPresenceFieldKind = 'scalar' | 'message';
export type ProtobufPresenceOneof = 'none' | 'real' | 'synthetic_optional' | 'unknown';

export interface ProtobufPresenceSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufPresenceField {
  readonly number: number;
  readonly name: string;
  readonly type: string;
  /** Omit when descriptor syntax could not be established. */
  readonly syntax?: ProtobufPresenceSyntax | undefined;
  readonly kind: ProtobufPresenceFieldKind;
  readonly repeated: boolean;
  /** `real` and `synthetic_optional` both confer explicit presence. */
  readonly oneof: ProtobufPresenceOneof;
  readonly source?: ProtobufPresenceSourceRef;
}

export interface ProtobufPresenceMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufPresenceField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufPresenceSourceRef;
}

export interface ProtobufPresenceInventory {
  readonly status: 'complete' | 'incomplete' | 'unknown';
  readonly messages: readonly ProtobufPresenceMessage[];
}

export type ProtobufPresenceDiagnostic =
  | {
      readonly code: 'lost-explicit-scalar-presence';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly fieldName: string;
      readonly fieldType: string;
      readonly beforePresence: 'explicit';
      readonly afterPresence: 'implicit';
      readonly beforeSource?: ProtobufPresenceSourceRef;
      readonly afterSource?: ProtobufPresenceSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message' | 'unavailable-syntax' | 'unknown-oneof-role';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly fieldNumber?: number;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufFieldPresenceResult {
  readonly validatorVersion: typeof PROTOBUF_FIELD_PRESENCE_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufPresenceDiagnostic[];
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const MAX_NUMBER = 536870911;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const TYPE_RE = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const SOURCE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sourceRef(value: unknown): ProtobufPresenceSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!plain(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    file.length > 512 ||
    !SOURCE_RE.test(file) ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1
  )
    return invalid();
  return { file, line };
}

function cleanInventory(raw: unknown): ProtobufPresenceInventory {
  if (!plain(raw)) return invalid();
  const { status, messages } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) return invalid();
  const seen = new Set<string>();
  let total = 0;
  for (let i = 0; i < messages.length; i++) {
    if (!(i in messages)) return invalid();
    const message = messages[i];
    if (!plain(message)) return invalid();
    const { fullName, fields, incomplete } = message;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !NAME_RE.test(fullName) ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      seen.has(fullName)
    )
      return invalid();
    seen.add(fullName);
    total += fields.length;
    if (total > MAX_FIELDS) return invalid();
    const numbers = new Set<number>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const field = fields[j];
      if (!plain(field)) return invalid();
      const { number, name, type, syntax, kind, repeated, oneof } = field;
      if (
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        number > MAX_NUMBER ||
        (number >= 19000 && number <= 19999) ||
        typeof name !== 'string' ||
        !FIELD_NAME_RE.test(name) ||
        typeof type !== 'string' ||
        type.length > 256 ||
        !TYPE_RE.test(type) ||
        (syntax !== undefined && syntax !== 'proto2' && syntax !== 'proto3') ||
        (kind !== 'scalar' && kind !== 'message') ||
        typeof repeated !== 'boolean' ||
        (oneof !== 'none' &&
          oneof !== 'real' &&
          oneof !== 'synthetic_optional' &&
          oneof !== 'unknown') ||
        numbers.has(number)
      )
        return invalid();
      numbers.add(number);
      sourceRef(field.source);
    }
    sourceRef(message.source);
  }
  return raw as unknown as ProtobufPresenceInventory;
}

function hasExplicitPresence(field: ProtobufPresenceField): boolean | undefined {
  if (field.syntax === undefined || field.oneof === 'unknown') return undefined;
  if (field.repeated) return false;
  if (field.kind === 'message' || field.syntax === 'proto2') return true;
  return field.oneof === 'real' || field.oneof === 'synthetic_optional';
}

/** Caller must authenticate and bind both normalized inventories to intended revisions. */
export function diffProtobufFieldPresence(input: {
  readonly before: ProtobufPresenceInventory;
  readonly after: ProtobufPresenceInventory;
}): ProtobufFieldPresenceResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: ProtobufPresenceDiagnostic[] = [];
  let inconclusive = false;
  const oldMessages = new Map(before.messages.map((message) => [message.fullName, message]));
  const newMessages = new Map(after.messages.map((message) => [message.fullName, message]));
  for (const [side, inventory] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (inventory.status !== 'complete') {
      inconclusive = true;
      diagnostics.push({
        code: inventory.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }
  const names = [...oldMessages.keys()].filter((name) => newMessages.has(name)).sort(cmp);
  for (const fullName of names) {
    const oldMessage = oldMessages.get(fullName)!;
    const newMessage = newMessages.get(fullName)!;
    const oldFields = new Map(oldMessage.fields.map((field) => [field.number, field]));
    const newFields = new Map(newMessage.fields.map((field) => [field.number, field]));
    for (const [side, message] of [
      ['before', oldMessage],
      ['after', newMessage],
    ] as const) {
      if (message.incomplete) {
        inconclusive = true;
        diagnostics.push({
          code: 'incomplete-message',
          fullName,
          side,
          evidenceLevel: 'static_tool',
        });
      }
    }
    for (const number of [...oldFields.keys()]
      .filter((n) => newFields.has(n))
      .sort((a, b) => a - b)) {
      const oldField = oldFields.get(number)!;
      const newField = newFields.get(number)!;
      for (const [side, field] of [
        ['before', oldField],
        ['after', newField],
      ] as const) {
        if (field.syntax === undefined || field.oneof === 'unknown') {
          inconclusive = true;
          diagnostics.push({
            code: field.syntax === undefined ? 'unavailable-syntax' : 'unknown-oneof-role',
            fullName,
            side,
            fieldNumber: number,
            evidenceLevel: 'static_tool',
          });
        }
      }
      if (
        before.status !== 'complete' ||
        after.status !== 'complete' ||
        oldMessage.incomplete ||
        newMessage.incomplete ||
        oldField.kind !== 'scalar' ||
        newField.kind !== 'scalar' ||
        oldField.repeated ||
        newField.repeated ||
        oldField.type !== newField.type
      )
        continue;
      if (hasExplicitPresence(oldField) === true && hasExplicitPresence(newField) === false) {
        const diagnostic = {
          code: 'lost-explicit-scalar-presence' as const,
          fullName,
          fieldNumber: number,
          fieldName: newField.name,
          fieldType: newField.type,
          beforePresence: 'explicit' as const,
          afterPresence: 'implicit' as const,
          evidenceLevel: 'static_tool' as const,
        };
        diagnostics.push({
          ...diagnostic,
          ...(oldField.source ? { beforeSource: oldField.source } : {}),
          ...(newField.source ? { afterSource: newField.source } : {}),
        });
      }
    }
  }
  return {
    validatorVersion: PROTOBUF_FIELD_PRESENCE_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

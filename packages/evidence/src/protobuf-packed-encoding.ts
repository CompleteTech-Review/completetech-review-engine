/** Compares caller-normalized effective protobuf packing; no files or tools are run. */
export const PROTOBUF_PACKED_ENCODING_VERSION = '1.0.0';

export type ProtobufPackedInventoryStatus = 'complete' | 'incomplete' | 'unknown';
export type ProtobufPackedCardinality = 'singular' | 'repeated';
export type ProtobufEffectivePacking = 'packed' | 'unpacked' | 'unknown';
export type ProtobufPackedFieldKind = 'scalar' | 'enum' | 'message';

export interface ProtobufPackedSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufPackedField {
  readonly number: number;
  readonly name: string;
  readonly type: string;
  readonly kind: ProtobufPackedFieldKind;
  readonly cardinality: ProtobufPackedCardinality;
  /** Effective resolved setting after the caller applies the file syntax default. */
  readonly effectivePacking: ProtobufEffectivePacking;
  readonly mapEntry?: boolean;
  readonly source?: ProtobufPackedSourceRef;
}

export interface ProtobufPackedMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufPackedField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufPackedSourceRef;
}

export interface ProtobufPackedInventory {
  readonly status: ProtobufPackedInventoryStatus;
  readonly messages: readonly ProtobufPackedMessage[];
}

export type ProtobufPackedEncodingDiagnostic =
  | {
      readonly code: 'changed-effective-packing';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly fieldName: string;
      readonly beforePacking: 'packed' | 'unpacked';
      readonly afterPacking: 'packed' | 'unpacked';
      readonly beforeSource?: ProtobufPackedSourceRef;
      readonly afterSource?: ProtobufPackedSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'effective-packing-unknown';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufPackedSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufPackedSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufPackedEncodingResult {
  readonly validatorVersion: typeof PROTOBUF_PACKED_ENCODING_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufPackedEncodingDiagnostic[];
}

interface CleanMessage {
  readonly fullName: string;
  readonly fields: Map<number, ProtobufPackedField>;
  readonly incomplete: boolean;
  readonly source?: ProtobufPackedSourceRef;
}
interface CleanInventory {
  readonly status: ProtobufPackedInventoryStatus;
  readonly messages: Map<string, CleanMessage>;
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const MAX_NUMBER = 536870911;
const SCALARS = new Set([
  'double',
  'float',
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
  'bytes',
]);
const PACKABLE_SCALARS = new Set(
  [...SCALARS].filter((type) => type !== 'string' && type !== 'bytes'),
);
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sourceRef(raw: unknown): ProtobufPackedSourceRef | undefined {
  if (raw === undefined) return undefined;
  if (
    !plain(raw) ||
    typeof raw.file !== 'string' ||
    raw.file.length === 0 ||
    raw.file.length > 512 ||
    !SOURCE_RE.test(raw.file) ||
    typeof raw.line !== 'number' ||
    !Number.isSafeInteger(raw.line) ||
    raw.line < 1
  )
    return invalid();
  return { file: raw.file, line: raw.line };
}

function cleanInventory(raw: unknown): CleanInventory {
  if (!plain(raw)) return invalid();
  const { status, messages } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) return invalid();
  const result = new Map<string, CleanMessage>();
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
      result.has(fullName)
    )
      return invalid();
    total += fields.length;
    if (total > MAX_FIELDS) return invalid();
    const fieldMap = new Map<number, ProtobufPackedField>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const field = fields[j];
      if (!plain(field)) return invalid();
      const { number, name, type, kind, cardinality, effectivePacking, mapEntry } = field;
      if (
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        number > MAX_NUMBER ||
        (number >= 19000 && number <= 19999) ||
        typeof name !== 'string' ||
        !FIELD_NAME_RE.test(name) ||
        typeof type !== 'string' ||
        type.length === 0 ||
        type.length > 256 ||
        (kind !== 'scalar' && kind !== 'enum' && kind !== 'message') ||
        (kind === 'scalar' ? !SCALARS.has(type) : !NAME_RE.test(type)) ||
        (cardinality !== 'singular' && cardinality !== 'repeated') ||
        (effectivePacking !== 'packed' &&
          effectivePacking !== 'unpacked' &&
          effectivePacking !== 'unknown') ||
        (mapEntry !== undefined && typeof mapEntry !== 'boolean') ||
        fieldMap.has(number)
      )
        return invalid();
      const cleanSource = sourceRef(field.source);
      const cleanField: ProtobufPackedField = {
        number,
        name,
        type,
        kind,
        cardinality,
        effectivePacking,
        ...(mapEntry === true ? { mapEntry: true } : {}),
        ...(cleanSource ? { source: cleanSource } : {}),
      };
      fieldMap.set(number, cleanField);
    }
    const cleanSource = sourceRef(message.source);
    const cleanMessage: CleanMessage = {
      fullName,
      fields: fieldMap,
      incomplete: incomplete ?? false,
      ...(cleanSource ? { source: cleanSource } : {}),
    };
    result.set(fullName, cleanMessage);
  }
  return { status, messages: result };
}

/** Caller resolves syntax defaults and binds both complete inventories to their revisions. */
export function diffProtobufPackedEncoding(input: {
  readonly before: ProtobufPackedInventory;
  readonly after: ProtobufPackedInventory;
}): ProtobufPackedEncodingResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: ProtobufPackedEncodingDiagnostic[] = [];
  let inconclusive = false;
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
  const names = [...before.messages.keys()].filter((name) => after.messages.has(name)).sort(cmp);
  for (const fullName of names) {
    const oldMessage = before.messages.get(fullName)!;
    const newMessage = after.messages.get(fullName)!;
    for (const [side, message] of [
      ['before', oldMessage],
      ['after', newMessage],
    ] as const) {
      if (message.incomplete) {
        inconclusive = true;
        const notice = {
          code: 'incomplete-message' as const,
          fullName,
          side,
          evidenceLevel: 'static_tool' as const,
        };
        diagnostics.push(message.source ? { ...notice, source: message.source } : notice);
      }
    }
    const numbers = [...oldMessage.fields.keys()]
      .filter((number) => newMessage.fields.has(number))
      .sort((a, b) => a - b);
    for (const number of numbers) {
      const oldField = oldMessage.fields.get(number)!;
      const newField = newMessage.fields.get(number)!;
      const eligible = (field: ProtobufPackedField) =>
        field.cardinality === 'repeated' &&
        field.mapEntry !== true &&
        (field.kind === 'enum' || (field.kind === 'scalar' && PACKABLE_SCALARS.has(field.type)));
      if (
        !eligible(oldField) ||
        !eligible(newField) ||
        oldField.kind !== newField.kind ||
        oldField.type !== newField.type
      )
        continue;
      for (const [side, field] of [
        ['before', oldField],
        ['after', newField],
      ] as const) {
        if (field.effectivePacking === 'unknown') {
          inconclusive = true;
          const notice = {
            code: 'effective-packing-unknown' as const,
            fullName,
            fieldNumber: number,
            side,
            evidenceLevel: 'static_tool' as const,
          };
          diagnostics.push(field.source ? { ...notice, source: field.source } : notice);
        }
      }
      if (
        oldField.effectivePacking === 'unknown' ||
        newField.effectivePacking === 'unknown' ||
        oldField.effectivePacking === newField.effectivePacking
      )
        continue;
      const diagnostic = {
        code: 'changed-effective-packing' as const,
        fullName,
        fieldNumber: number,
        fieldName: newField.name,
        beforePacking: oldField.effectivePacking,
        afterPacking: newField.effectivePacking,
        evidenceLevel: 'static_tool' as const,
      };
      diagnostics.push({
        ...diagnostic,
        ...(oldField.source ? { beforeSource: oldField.source } : {}),
        ...(newField.source ? { afterSource: newField.source } : {}),
      });
    }
  }
  return {
    validatorVersion: PROTOBUF_PACKED_ENCODING_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

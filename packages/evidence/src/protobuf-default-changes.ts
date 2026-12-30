/** Comparison of caller-normalized proto2 scalar defaults; no files or tools are run. */
export const PROTOBUF_DEFAULT_CHANGES_VERSION = '1.0.0';

export type ProtobufDefaultInventoryStatus = 'complete' | 'incomplete' | 'unknown';
export type ProtobufDefaultScalarType =
  | 'string'
  | 'bool'
  | 'int32'
  | 'int64'
  | 'uint32'
  | 'uint64'
  | 'sint32'
  | 'sint64'
  | 'fixed32'
  | 'fixed64'
  | 'sfixed32'
  | 'sfixed64';

export interface ProtobufDefaultSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufDefaultField {
  readonly number: number;
  readonly name: string;
  readonly type: string;
  readonly optional: boolean;
  /** A present property is an explicit declaration. Strings and integers use normalized text. */
  readonly defaultValue?: string | boolean;
  readonly source?: ProtobufDefaultSourceRef;
}

export interface ProtobufDefaultMessage {
  readonly fullName: string;
  readonly syntax: 'proto2' | 'proto3';
  readonly fields: readonly ProtobufDefaultField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufDefaultSourceRef;
}

export interface ProtobufDefaultInventory {
  readonly status: ProtobufDefaultInventoryStatus;
  readonly messages: readonly ProtobufDefaultMessage[];
}

type DefaultChangeCode = 'default-added' | 'default-removed' | 'default-changed';
export type ProtobufDefaultDiagnostic =
  | {
      readonly code: DefaultChangeCode;
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly fieldName: string;
      readonly fieldType: ProtobufDefaultScalarType;
      readonly declarationChange: 'added' | 'removed' | 'changed';
      readonly effectiveValueChange: boolean | 'unknown';
      readonly beforeValue?: string | boolean;
      readonly afterValue?: string | boolean;
      readonly beforeSource?: ProtobufDefaultSourceRef;
      readonly afterSource?: ProtobufDefaultSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code:
        | 'inventory-incomplete'
        | 'inventory-unknown'
        | 'incomplete-message'
        | 'unsupported-syntax'
        | 'unsupported-field'
        | 'unsupported-default';
      readonly side: 'before' | 'after';
      readonly fullName?: string;
      readonly fieldNumber?: number;
      readonly source?: ProtobufDefaultSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufDefaultChangesResult {
  readonly validatorVersion: typeof PROTOBUF_DEFAULT_CHANGES_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufDefaultDiagnostic[];
}

interface NormalizedDefault {
  readonly canonical: string | boolean;
  readonly source?: ProtobufDefaultSourceRef;
}
interface NormalizedField {
  readonly number: number;
  readonly name: string;
  readonly type: string;
  readonly optional: boolean;
  readonly hasDefault: boolean;
  readonly defaultValue?: NormalizedDefault;
  readonly source?: ProtobufDefaultSourceRef;
}
interface NormalizedMessage {
  readonly fullName: string;
  readonly syntax: 'proto2' | 'proto3';
  readonly fields: Map<number, NormalizedField>;
  readonly incomplete: boolean;
  readonly source?: ProtobufDefaultSourceRef;
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const MAX_FIELD_NUMBER = 536870911;
const RESERVED_START = 19000;
const RESERVED_END = 19999;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const INTEGER_TYPES = new Set([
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
]);
const SCALAR_TYPES = new Set(['string', 'bool', ...INTEGER_TYPES]);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const hasUnsupportedStringCharacter = (value: string): boolean => {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return true;
  }
  return false;
};

function sourceRef(value: unknown): ProtobufDefaultSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    file.length === 0 ||
    file.length > 512 ||
    !SOURCE_FILE_RE.test(file) ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1
  )
    return invalid();
  return { file, line };
}

function canonicalDefault(type: string, value: unknown): string | boolean | undefined {
  if (!SCALAR_TYPES.has(type)) return undefined;
  if (type === 'string') {
    if (typeof value !== 'string' || value.length > 4096 || hasUnsupportedStringCharacter(value))
      return undefined;
    return value;
  }
  if (type === 'bool') return typeof value === 'boolean' ? value : undefined;
  if (typeof value !== 'string' || !/^-?(?:0|[1-9][0-9]*)$/.test(value)) return undefined;
  let integer: bigint;
  try {
    integer = BigInt(value);
  } catch {
    return undefined;
  }
  const limits: Record<string, readonly [bigint, bigint]> = {
    int32: [-2147483648n, 2147483647n],
    int64: [-9223372036854775808n, 9223372036854775807n],
    uint32: [0n, 4294967295n],
    uint64: [0n, 18446744073709551615n],
    sint32: [-2147483648n, 2147483647n],
    sint64: [-9223372036854775808n, 9223372036854775807n],
    fixed32: [0n, 4294967295n],
    fixed64: [0n, 18446744073709551615n],
    sfixed32: [-2147483648n, 2147483647n],
    sfixed64: [-9223372036854775808n, 9223372036854775807n],
  };
  const [min, max] = limits[type]!;
  return integer < min || integer > max ? undefined : integer.toString();
}

function normalizeInventory(raw: unknown): {
  status: ProtobufDefaultInventoryStatus;
  messages: Map<string, NormalizedMessage>;
} {
  if (!isObject(raw)) return invalid();
  const { status, messages } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) return invalid();
  const result = new Map<string, NormalizedMessage>();
  let total = 0;
  for (let i = 0; i < messages.length; i++) {
    if (!(i in messages)) return invalid();
    const rawMessage = messages[i];
    if (!isObject(rawMessage)) return invalid();
    const { fullName, syntax, fields, incomplete, source } = rawMessage;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      (syntax !== 'proto2' && syntax !== 'proto3') ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      result.has(fullName)
    )
      return invalid();
    total += fields.length;
    if (total > MAX_FIELDS) return invalid();
    const cleanFields = new Map<number, NormalizedField>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const rawField = fields[j];
      if (!isObject(rawField)) return invalid();
      const { number, name, type, optional } = rawField;
      if (
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        number > MAX_FIELD_NUMBER ||
        (number >= RESERVED_START && number <= RESERVED_END) ||
        typeof name !== 'string' ||
        !FIELD_NAME_RE.test(name) ||
        typeof type !== 'string' ||
        type.length === 0 ||
        type.length > 256 ||
        typeof optional !== 'boolean' ||
        cleanFields.has(number)
      )
        return invalid();
      const fieldSource = sourceRef(rawField.source);
      const hasDefault = Object.hasOwn(rawField, 'defaultValue');
      let defaultValue: NormalizedDefault | undefined;
      if (hasDefault) {
        const canonical = canonicalDefault(type, rawField.defaultValue);
        if (canonical !== undefined)
          defaultValue = fieldSource ? { canonical, source: fieldSource } : { canonical };
      }
      cleanFields.set(number, {
        number,
        name,
        type,
        optional,
        hasDefault,
        ...(defaultValue ? { defaultValue } : {}),
        ...(fieldSource ? { source: fieldSource } : {}),
      });
    }
    const cleanSource = sourceRef(source);
    result.set(fullName, {
      fullName,
      syntax,
      fields: cleanFields,
      incomplete: incomplete ?? false,
      ...(cleanSource ? { source: cleanSource } : {}),
    });
  }
  return { status, messages: result };
}

function implicitDefault(type: string): string | boolean | undefined {
  if (type === 'string') return '';
  if (type === 'bool') return false;
  if (INTEGER_TYPES.has(type)) return '0';
  return undefined;
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufDefaultChanges(input: {
  readonly before: ProtobufDefaultInventory;
  readonly after: ProtobufDefaultInventory;
}): ProtobufDefaultChangesResult {
  if (!isObject(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const diagnostics: ProtobufDefaultDiagnostic[] = [];
  let inconclusive = false;
  const inventoryDiagnostic = (
    side: 'before' | 'after',
    status: ProtobufDefaultInventoryStatus,
  ) => {
    if (status === 'complete') return;
    inconclusive = true;
    diagnostics.push({
      code: status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      side,
      evidenceLevel: 'static_tool',
    });
  };
  inventoryDiagnostic('before', before.status);
  inventoryDiagnostic('after', after.status);
  for (const fullName of [...before.messages.keys()]
    .filter((n) => after.messages.has(n))
    .sort(cmp)) {
    const oldMessage = before.messages.get(fullName)!;
    const newMessage = after.messages.get(fullName)!;
    if (oldMessage.incomplete || newMessage.incomplete) {
      inconclusive = true;
      if (oldMessage.incomplete)
        diagnostics.push({
          code: 'incomplete-message',
          side: 'before',
          fullName,
          ...(oldMessage.source ? { source: oldMessage.source } : {}),
          evidenceLevel: 'static_tool',
        });
      if (newMessage.incomplete)
        diagnostics.push({
          code: 'incomplete-message',
          side: 'after',
          fullName,
          ...(newMessage.source ? { source: newMessage.source } : {}),
          evidenceLevel: 'static_tool',
        });
    }
    for (const number of [...oldMessage.fields.keys()]
      .filter((n) => newMessage.fields.has(n))
      .sort((a, b) => a - b)) {
      const oldField = oldMessage.fields.get(number)!;
      const newField = newMessage.fields.get(number)!;
      if (oldMessage.syntax !== 'proto2' || newMessage.syntax !== 'proto2') {
        inconclusive = true;
        diagnostics.push({
          code: 'unsupported-syntax',
          side: newMessage.syntax !== 'proto2' ? 'after' : 'before',
          fullName,
          fieldNumber: number,
          ...(newMessage.syntax !== 'proto2'
            ? newField.source
              ? { source: newField.source }
              : {}
            : oldField.source
              ? { source: oldField.source }
              : {}),
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      if (
        !oldField.optional ||
        !newField.optional ||
        oldField.type !== newField.type ||
        !SCALAR_TYPES.has(oldField.type)
      ) {
        if (oldField.hasDefault || newField.hasDefault) {
          inconclusive = true;
          const side = !newField.optional || newField.type !== oldField.type ? 'after' : 'before';
          diagnostics.push({
            code: 'unsupported-field',
            side,
            fullName,
            fieldNumber: number,
            ...((side === 'before' ? oldField.source : newField.source)
              ? { source: side === 'before' ? oldField.source! : newField.source! }
              : {}),
            evidenceLevel: 'static_tool',
          });
        }
        continue;
      }
      if (
        (oldField.hasDefault && !oldField.defaultValue) ||
        (newField.hasDefault && !newField.defaultValue)
      ) {
        inconclusive = true;
        const side = oldField.hasDefault && !oldField.defaultValue ? 'before' : 'after';
        diagnostics.push({
          code: 'unsupported-default',
          side,
          fullName,
          fieldNumber: number,
          ...((side === 'before' ? oldField.source : newField.source)
            ? { source: side === 'before' ? oldField.source! : newField.source! }
            : {}),
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      if (
        oldField.hasDefault === newField.hasDefault &&
        (!oldField.hasDefault ||
          oldField.defaultValue!.canonical === newField.defaultValue!.canonical)
      )
        continue;
      const implicit = implicitDefault(oldField.type);
      let effectiveValueChange: boolean | 'unknown' = 'unknown';
      if (implicit !== undefined) {
        const oldEffective = oldField.hasDefault ? oldField.defaultValue!.canonical : implicit;
        const newEffective = newField.hasDefault ? newField.defaultValue!.canonical : implicit;
        effectiveValueChange = oldEffective !== newEffective;
      }
      const declarationChange = !oldField.hasDefault
        ? 'added'
        : !newField.hasDefault
          ? 'removed'
          : 'changed';
      diagnostics.push({
        code:
          declarationChange === 'added'
            ? 'default-added'
            : declarationChange === 'removed'
              ? 'default-removed'
              : 'default-changed',
        fullName,
        fieldNumber: number,
        fieldName: newField.name,
        fieldType: oldField.type as ProtobufDefaultScalarType,
        declarationChange,
        effectiveValueChange,
        ...(oldField.hasDefault ? { beforeValue: oldField.defaultValue!.canonical } : {}),
        ...(newField.hasDefault ? { afterValue: newField.defaultValue!.canonical } : {}),
        ...(oldField.source ? { beforeSource: oldField.source } : {}),
        ...(newField.source ? { afterSource: newField.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: PROTOBUF_DEFAULT_CHANGES_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

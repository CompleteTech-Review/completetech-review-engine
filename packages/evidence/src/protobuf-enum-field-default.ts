/** Offline comparison of proto3 singular enum field implicit defaults. */
export const PROTOBUF_ENUM_FIELD_DEFAULT_VERSION = '1.0.0';

export interface ProtobufEnumFieldDefaultSource {
  readonly file: string;
  readonly line: number;
}
export interface ProtobufEnumFieldDefaultField {
  readonly fullName: string;
  readonly number: number;
  /** Fully qualified, caller-resolved enum name. */
  readonly enumName: string;
  readonly repeated: boolean;
  readonly source?: ProtobufEnumFieldDefaultSource;
}
export interface ProtobufEnumFieldDefaultEnumValue {
  readonly name: string;
  readonly number: number;
}
export interface ProtobufEnumFieldDefaultEnum {
  readonly fullName: string;
  /** Declaration order is significant, including aliases. */
  readonly values: readonly ProtobufEnumFieldDefaultEnumValue[];
  readonly incomplete?: boolean;
}
export interface ProtobufEnumFieldDefaultInventory {
  readonly status: 'complete' | 'incomplete' | 'unknown';
  readonly fields: readonly ProtobufEnumFieldDefaultField[];
  readonly enums: readonly ProtobufEnumFieldDefaultEnum[];
}
export type ProtobufEnumFieldDefaultDiagnostic =
  | {
      readonly code: 'implicit-enum-default-changed';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly enumName: string;
      readonly beforeValueName: string;
      readonly afterValueName: string;
      readonly afterSource?: ProtobufEnumFieldDefaultSource;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unresolved-enum' | 'invalid-first-value' | 'incomplete-enum';
      readonly side: 'before' | 'after';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly enumName: string;
      readonly source?: ProtobufEnumFieldDefaultSource;
      readonly evidenceLevel: 'static_tool';
    };
export interface ProtobufEnumFieldDefaultResult {
  readonly validatorVersion: typeof PROTOBUF_ENUM_FIELD_DEFAULT_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufEnumFieldDefaultDiagnostic[];
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const FILE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const bad = (): never => {
  throw new Error('invalid normalized input');
};
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function source(value: unknown): ProtobufEnumFieldDefaultSource | undefined {
  if (value === undefined) return undefined;
  if (!object(value)) return bad();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    !FILE.test(file) ||
    file.split('/').includes('..') ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1
  )
    return bad();
  return { file, line };
}
function normalize(raw: unknown) {
  if (!object(raw)) return bad();
  const { status, fields, enums } = raw;
  if (
    !['complete', 'incomplete', 'unknown'].includes(status as string) ||
    !Array.isArray(fields) ||
    fields.length > 10000 ||
    !Array.isArray(enums) ||
    enums.length > 1000
  )
    return bad();
  const fieldMap = new Map<string, ProtobufEnumFieldDefaultField>();
  for (const f of fields) {
    if (!object(f)) return bad();
    const { fullName, number, enumName, repeated } = f;
    if (
      typeof fullName !== 'string' ||
      !NAME.test(fullName) ||
      typeof number !== 'number' ||
      !Number.isSafeInteger(number) ||
      number < 1 ||
      number > 536870911 ||
      (number >= 19000 && number <= 19999) ||
      typeof enumName !== 'string' ||
      !NAME.test(enumName) ||
      typeof repeated !== 'boolean'
    )
      return bad();
    const key = `${fullName}\0${number}`;
    if (fieldMap.has(key)) return bad();
    const ref = source(f.source);
    fieldMap.set(key, { fullName, number, enumName, repeated, ...(ref ? { source: ref } : {}) });
  }
  const enumMap = new Map<string, ProtobufEnumFieldDefaultEnum>();
  for (const e of enums) {
    if (
      !object(e) ||
      typeof e.fullName !== 'string' ||
      !NAME.test(e.fullName) ||
      !Array.isArray(e.values) ||
      e.values.length > 10000 ||
      (e.incomplete !== undefined && typeof e.incomplete !== 'boolean') ||
      enumMap.has(e.fullName)
    )
      return bad();
    const names = new Set<string>();
    const values: ProtobufEnumFieldDefaultEnumValue[] = [];
    for (const v of e.values) {
      if (
        !object(v) ||
        typeof v.name !== 'string' ||
        !IDENT.test(v.name) ||
        names.has(v.name) ||
        typeof v.number !== 'number' ||
        !Number.isSafeInteger(v.number) ||
        v.number < -2147483648 ||
        v.number > 2147483647
      )
        return bad();
      names.add(v.name);
      values.push({ name: v.name, number: v.number === 0 ? 0 : v.number });
    }
    enumMap.set(e.fullName, { fullName: e.fullName, values, incomplete: e.incomplete === true });
  }
  return {
    status: status as ProtobufEnumFieldDefaultInventory['status'],
    fields: fieldMap,
    enums: enumMap,
  };
}

/** Caller supplies complete, normalized inventories bound to the intended revisions. */
export function diffProtobufEnumFieldDefaults(input: {
  readonly before: ProtobufEnumFieldDefaultInventory;
  readonly after: ProtobufEnumFieldDefaultInventory;
}): ProtobufEnumFieldDefaultResult {
  if (!object(input)) return bad();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const diagnostics: ProtobufEnumFieldDefaultDiagnostic[] = [];
  let inconclusive = false;
  for (const [side, inv] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (inv.status !== 'complete') {
      inconclusive = true;
      diagnostics.push({
        code: inv.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }
  for (const key of [...before.fields.keys()].filter((k) => after.fields.has(k)).sort(cmp)) {
    const oldField = before.fields.get(key)!;
    const newField = after.fields.get(key)!;
    if (oldField.repeated || newField.repeated || oldField.enumName !== newField.enumName) continue;
    const oldEnum = before.enums.get(oldField.enumName);
    const newEnum = after.enums.get(newField.enumName);
    for (const [side, field, enumeration] of [
      ['before', oldField, oldEnum],
      ['after', newField, newEnum],
    ] as const) {
      if (!enumeration) {
        inconclusive = true;
        diagnostics.push({
          code: 'unresolved-enum',
          side,
          fullName: field.fullName,
          fieldNumber: field.number,
          enumName: field.enumName,
          ...(field.source ? { source: field.source } : {}),
          evidenceLevel: 'static_tool',
        });
      } else if (enumeration.incomplete) {
        inconclusive = true;
        diagnostics.push({
          code: 'incomplete-enum',
          side,
          fullName: field.fullName,
          fieldNumber: field.number,
          enumName: field.enumName,
          ...(field.source ? { source: field.source } : {}),
          evidenceLevel: 'static_tool',
        });
      } else if (enumeration.values.length === 0 || enumeration.values[0]!.number !== 0) {
        inconclusive = true;
        diagnostics.push({
          code: 'invalid-first-value',
          side,
          fullName: field.fullName,
          fieldNumber: field.number,
          enumName: field.enumName,
          ...(field.source ? { source: field.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }
    if (
      !oldEnum ||
      !newEnum ||
      oldEnum.incomplete ||
      newEnum.incomplete ||
      oldEnum.values[0]?.number !== 0 ||
      newEnum.values[0]?.number !== 0
    )
      continue;
    if (oldEnum.values[0]!.name !== newEnum.values[0]!.name)
      diagnostics.push({
        code: 'implicit-enum-default-changed',
        fullName: newField.fullName,
        fieldNumber: newField.number,
        enumName: newField.enumName,
        beforeValueName: oldEnum.values[0]!.name,
        afterValueName: newEnum.values[0]!.name,
        ...(newField.source ? { afterSource: newField.source } : {}),
        evidenceLevel: 'static_tool',
      });
  }
  return {
    validatorVersion: PROTOBUF_ENUM_FIELD_DEFAULT_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

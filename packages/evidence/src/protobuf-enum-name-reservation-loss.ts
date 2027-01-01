/** Offline comparison of caller-normalized protobuf enum name reservations. */
export const PROTOBUF_ENUM_NAME_RESERVATION_LOSS_VERSION = '1.0.0';

export type ProtobufEnumNameReservationStatus = 'complete' | 'incomplete' | 'unknown';
export interface ProtobufEnumNameReservationSource {
  readonly file: string;
  readonly line: number;
}
export interface ProtobufEnumNameReservationValue {
  readonly name: string;
  readonly number: number;
  readonly source?: ProtobufEnumNameReservationSource;
}
export interface ProtobufEnumNameReservationDescriptor {
  readonly fullName: string;
  readonly values: readonly ProtobufEnumNameReservationValue[];
  readonly reservedNames?: readonly string[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufEnumNameReservationSource;
}
export interface ProtobufEnumNameReservationInventory {
  readonly status: ProtobufEnumNameReservationStatus;
  readonly enums: readonly ProtobufEnumNameReservationDescriptor[];
}
export type ProtobufEnumNameReservationLossDiagnostic =
  | {
      readonly code: 'dropped-unused-reserved-enum-name';
      readonly fullName: string;
      readonly valueName: string;
      readonly beforeSource?: ProtobufEnumNameReservationSource;
      readonly afterSource?: ProtobufEnumNameReservationSource;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-enum';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufEnumNameReservationSource;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'duplicate-enum-identity';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    };
export interface ProtobufEnumNameReservationLossResult {
  readonly validatorVersion: typeof PROTOBUF_ENUM_NAME_RESERVATION_LOSS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufEnumNameReservationLossDiagnostic[];
}

const FULL_NAME = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const FILE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function source(v: unknown): ProtobufEnumNameReservationSource | undefined {
  if (v === undefined) return undefined;
  if (
    !object(v) ||
    typeof v.file !== 'string' ||
    v.file.length > 512 ||
    !FILE.test(v.file) ||
    typeof v.line !== 'number' ||
    !Number.isSafeInteger(v.line) ||
    v.line < 1
  )
    return invalid();
  return { file: v.file, line: v.line };
}

function normalize(raw: unknown) {
  if (
    !object(raw) ||
    !['complete', 'incomplete', 'unknown'].includes(String(raw.status)) ||
    !Array.isArray(raw.enums) ||
    raw.enums.length > 1000
  )
    return invalid();
  const entries = new Map<string, ProtobufEnumNameReservationDescriptor>();
  const duplicates = new Set<string>();
  let totalValues = 0;
  let totalReservedNames = 0;
  for (const item of raw.enums) {
    if (
      !object(item) ||
      typeof item.fullName !== 'string' ||
      item.fullName.length > 256 ||
      !FULL_NAME.test(item.fullName) ||
      !Array.isArray(item.values)
    )
      return invalid();
    const names = item.reservedNames ?? [];
    if (
      !Array.isArray(names) ||
      (item.incomplete !== undefined && typeof item.incomplete !== 'boolean')
    )
      return invalid();
    totalValues += item.values.length;
    totalReservedNames += names.length;
    if (totalValues > 10000 || totalReservedNames > 10000) return invalid();
    const vals = new Set<string>();
    for (const v of item.values) {
      if (
        !object(v) ||
        typeof v.name !== 'string' ||
        !IDENTIFIER.test(v.name) ||
        typeof v.number !== 'number' ||
        !Number.isSafeInteger(v.number) ||
        v.number < -2147483648 ||
        v.number > 2147483647 ||
        vals.has(v.name)
      )
        return invalid();
      vals.add(v.name);
      source(v.source);
    }
    const reserved = new Set<string>();
    for (const name of names) {
      if (typeof name !== 'string' || !IDENTIFIER.test(name) || reserved.has(name))
        return invalid();
      reserved.add(name);
    }
    for (const name of reserved) if (vals.has(name)) return invalid();
    const enumSource = source(item.source);
    const descriptor = {
      fullName: item.fullName,
      values: item.values as ProtobufEnumNameReservationValue[],
      reservedNames: [...reserved],
      ...(item.incomplete === true ? { incomplete: true } : {}),
      ...(enumSource ? { source: enumSource } : {}),
    };
    if (entries.has(item.fullName)) duplicates.add(item.fullName);
    else entries.set(item.fullName, descriptor);
  }
  return { status: raw.status as ProtobufEnumNameReservationStatus, entries, duplicates };
}

/** Caller must authenticate and bind both complete inventories to intended revisions. */
export function diffProtobufEnumNameReservationLoss(input: {
  readonly before: ProtobufEnumNameReservationInventory;
  readonly after: ProtobufEnumNameReservationInventory;
}): ProtobufEnumNameReservationLossResult {
  if (!object(input)) return invalid();
  const before = normalize(input.before),
    after = normalize(input.after);
  const diagnostics: ProtobufEnumNameReservationLossDiagnostic[] = [];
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
    for (const fullName of [...inv.duplicates].sort(cmp)) {
      inconclusive = true;
      diagnostics.push({
        code: 'duplicate-enum-identity',
        fullName,
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }
  for (const fullName of [...before.entries.keys()].filter((n) => after.entries.has(n)).sort(cmp)) {
    if (before.duplicates.has(fullName) || after.duplicates.has(fullName)) continue;
    const oldEnum = before.entries.get(fullName)!,
      newEnum = after.entries.get(fullName)!;
    for (const [side, desc] of [
      ['before', oldEnum],
      ['after', newEnum],
    ] as const)
      if (desc.incomplete) {
        inconclusive = true;
        diagnostics.push({
          code: 'incomplete-enum',
          fullName,
          side,
          ...(desc.source ? { source: desc.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    if (
      before.status !== 'complete' ||
      after.status !== 'complete' ||
      oldEnum.incomplete ||
      newEnum.incomplete
    )
      continue;
    const afterValues = new Set(newEnum.values.map((v) => v.name));
    const newReserved = new Set(newEnum.reservedNames ?? []);
    for (const name of [...(oldEnum.reservedNames ?? [])].sort(cmp))
      if (!newReserved.has(name) && !afterValues.has(name))
        diagnostics.push({
          code: 'dropped-unused-reserved-enum-name',
          fullName,
          valueName: name,
          ...(oldEnum.source ? { beforeSource: oldEnum.source } : {}),
          ...(newEnum.source ? { afterSource: newEnum.source } : {}),
          evidenceLevel: 'static_tool',
        });
  }
  return {
    validatorVersion: PROTOBUF_ENUM_NAME_RESERVATION_LOSS_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

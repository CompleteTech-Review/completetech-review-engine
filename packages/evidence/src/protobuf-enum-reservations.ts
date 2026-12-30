/** Offline comparison of caller-normalized protobuf enum reservations. */
export const PROTOBUF_ENUM_RESERVATIONS_VERSION = '1.0.0';

export type ProtobufEnumInventoryStatus = 'complete' | 'incomplete' | 'unknown';

export interface ProtobufEnumSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufEnumValue {
  readonly name: string;
  readonly number: number;
  readonly source?: ProtobufEnumSourceRef;
}

export interface ProtobufEnumNumberRange {
  readonly start: number;
  readonly end: number;
}

export interface ProtobufEnumDescriptor {
  readonly fullName: string;
  readonly values: readonly ProtobufEnumValue[];
  readonly reservedNumbers?: readonly ProtobufEnumNumberRange[];
  readonly reservedNames?: readonly string[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufEnumSourceRef;
}

export interface ProtobufEnumInventory {
  readonly status: ProtobufEnumInventoryStatus;
  readonly enums: readonly ProtobufEnumDescriptor[];
}

export type ProtobufEnumReservationDiagnostic =
  | {
      readonly code: 'reused-reserved-enum-number';
      readonly fullName: string;
      readonly valueName: string;
      readonly valueNumber: number;
      readonly beforeSource?: ProtobufEnumSourceRef;
      readonly afterSource?: ProtobufEnumSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'reused-reserved-enum-name';
      readonly fullName: string;
      readonly valueName: string;
      readonly valueNumber: number;
      readonly beforeSource?: ProtobufEnumSourceRef;
      readonly afterSource?: ProtobufEnumSourceRef;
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
      readonly source?: ProtobufEnumSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufEnumReservationsResult {
  readonly validatorVersion: typeof PROTOBUF_ENUM_RESERVATIONS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufEnumReservationDiagnostic[];
}

interface CleanEnum {
  readonly fullName: string;
  readonly values: ReadonlyMap<string, ProtobufEnumValue>;
  readonly reservedNumbers: readonly ProtobufEnumNumberRange[];
  readonly reservedNames: ReadonlySet<string>;
  readonly incomplete: boolean;
  readonly source?: ProtobufEnumSourceRef;
}

interface CleanInventory {
  readonly status: ProtobufEnumInventoryStatus;
  readonly enums: ReadonlyMap<string, CleanEnum>;
}

const MAX_ENUMS = 1000;
const MAX_VALUES = 10000;
const MAX_RANGES = 10000;
const MAX_RESERVED_NAMES = 10000;
const MIN_ENUM_NUMBER = -2147483648;
const MAX_ENUM_NUMBER = 2147483647;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const VALUE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizeSource(value: unknown): ProtobufEnumSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) return invalid();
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

function normalizeInventory(raw: unknown): CleanInventory {
  if (!isPlainObject(raw)) return invalid();
  const { status, enums } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(enums) || enums.length > MAX_ENUMS) return invalid();
  const map = new Map<string, CleanEnum>();
  let totalValues = 0;
  let totalRanges = 0;
  let totalReservedNames = 0;

  for (let i = 0; i < enums.length; i++) {
    if (!(i in enums)) return invalid();
    const item = enums[i];
    if (!isPlainObject(item)) return invalid();
    const { fullName, values, reservedNumbers = [], reservedNames = [], incomplete, source } = item;
    if (
      typeof fullName !== 'string' ||
      fullName.length === 0 ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      !Array.isArray(values) ||
      !Array.isArray(reservedNumbers) ||
      !Array.isArray(reservedNames) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean')
    )
      return invalid();
    if (map.has(fullName)) return invalid();
    totalValues += values.length;
    totalRanges += reservedNumbers.length;
    totalReservedNames += reservedNames.length;
    if (
      totalValues > MAX_VALUES ||
      totalRanges > MAX_RANGES ||
      totalReservedNames > MAX_RESERVED_NAMES
    )
      return invalid();

    const cleanValues = new Map<string, ProtobufEnumValue>();
    for (let j = 0; j < values.length; j++) {
      if (!(j in values)) return invalid();
      const rawValue = values[j];
      if (!isPlainObject(rawValue)) return invalid();
      const { name, number, source: valueSource } = rawValue;
      if (
        typeof name !== 'string' ||
        !VALUE_NAME_RE.test(name) ||
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < MIN_ENUM_NUMBER ||
        number > MAX_ENUM_NUMBER ||
        cleanValues.has(name)
      )
        return invalid();
      const cleanSource = normalizeSource(valueSource);
      cleanValues.set(name, cleanSource ? { name, number, source: cleanSource } : { name, number });
    }

    const ranges: ProtobufEnumNumberRange[] = [];
    for (let j = 0; j < reservedNumbers.length; j++) {
      if (!(j in reservedNumbers)) return invalid();
      const range = reservedNumbers[j];
      if (!isPlainObject(range)) return invalid();
      const { start, end } = range;
      if (
        typeof start !== 'number' ||
        !Number.isSafeInteger(start) ||
        start < MIN_ENUM_NUMBER ||
        start > MAX_ENUM_NUMBER ||
        typeof end !== 'number' ||
        !Number.isSafeInteger(end) ||
        end < MIN_ENUM_NUMBER ||
        end > MAX_ENUM_NUMBER ||
        start > end
      )
        return invalid();
      ranges.push({ start, end });
    }
    ranges.sort((a, b) => a.start - b.start || a.end - b.end);
    for (let j = 1; j < ranges.length; j++)
      if (ranges[j]!.start <= ranges[j - 1]!.end) return invalid();

    const names = new Set<string>();
    for (let j = 0; j < reservedNames.length; j++) {
      if (!(j in reservedNames)) return invalid();
      const name = reservedNames[j];
      if (typeof name !== 'string' || !VALUE_NAME_RE.test(name) || names.has(name))
        return invalid();
      names.add(name);
    }
    const cleanSource = normalizeSource(source);
    map.set(fullName, {
      fullName,
      values: cleanValues,
      reservedNumbers: ranges,
      reservedNames: names,
      incomplete: incomplete ?? false,
      ...(cleanSource ? { source: cleanSource } : {}),
    });
  }
  return { status, enums: map };
}

/** Caller must authenticate and bind both complete inventories to intended revisions. */
export function diffProtobufEnumReservations(input: {
  readonly before: ProtobufEnumInventory;
  readonly after: ProtobufEnumInventory;
}): ProtobufEnumReservationsResult {
  if (!isPlainObject(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const diagnostics: ProtobufEnumReservationDiagnostic[] = [];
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
  const retained = [...before.enums.keys()]
    .filter((name) => after.enums.has(name))
    .sort(compareStrings);
  for (const fullName of retained) {
    const oldEnum = before.enums.get(fullName)!;
    const newEnum = after.enums.get(fullName)!;
    for (const [side, descriptor] of [
      ['before', oldEnum],
      ['after', newEnum],
    ] as const) {
      if (descriptor.incomplete) {
        inconclusive = true;
        diagnostics.push({
          code: 'incomplete-enum',
          fullName,
          side,
          ...(descriptor.source ? { source: descriptor.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }
    if (
      before.status !== 'complete' ||
      after.status !== 'complete' ||
      oldEnum.incomplete ||
      newEnum.incomplete
    )
      continue;
    for (const value of [...newEnum.values.values()].sort((a, b) =>
      compareStrings(a.name, b.name),
    )) {
      const previousValue = oldEnum.values.get(value.name);
      const newlyNamed = previousValue === undefined;
      const reusedNumber = oldEnum.reservedNumbers.some(
        (range) => value.number >= range.start && value.number <= range.end,
      );
      if (reusedNumber && (newlyNamed || previousValue.number !== value.number))
        diagnostics.push({
          code: 'reused-reserved-enum-number',
          fullName,
          valueName: value.name,
          valueNumber: value.number,
          ...(oldEnum.source ? { beforeSource: oldEnum.source } : {}),
          ...(value.source ? { afterSource: value.source } : {}),
          evidenceLevel: 'static_tool',
        });
      if (newlyNamed && oldEnum.reservedNames.has(value.name))
        diagnostics.push({
          code: 'reused-reserved-enum-name',
          fullName,
          valueName: value.name,
          valueNumber: value.number,
          ...(oldEnum.source ? { beforeSource: oldEnum.source } : {}),
          ...(value.source ? { afterSource: value.source } : {}),
          evidenceLevel: 'static_tool',
        });
    }
  }
  return {
    validatorVersion: PROTOBUF_ENUM_RESERVATIONS_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

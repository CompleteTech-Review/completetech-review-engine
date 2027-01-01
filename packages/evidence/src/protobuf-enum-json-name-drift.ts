import type { ProtobufInventoryStatus, ProtobufSourceRef } from './protobuf-field-delta.js';

export type { ProtobufInventoryStatus, ProtobufSourceRef };

/** Detection of retained protobuf enum numbers whose canonical symbolic JSON name changed due to rename; no files or tools are run. */
export const PROTOBUF_ENUM_JSON_NAME_DRIFT_VERSION = '1.0.0';

export type ProtobufEnumOrderStatus = 'source_order' | 'unavailable';

export type ProtobufEnumJsonSerialization = 'symbolic' | 'numeric' | 'unknown';

export interface ProtobufEnumJsonNameValue {
  readonly name: string;
  readonly number: number;
  readonly declarationOrder?: number;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufEnumJsonNameEntry {
  readonly fullName: string;
  readonly allowAlias?: boolean;
  readonly orderStatus: ProtobufEnumOrderStatus;
  readonly values: readonly ProtobufEnumJsonNameValue[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufEnumJsonNameInventory {
  readonly status: ProtobufInventoryStatus;
  readonly enums: readonly ProtobufEnumJsonNameEntry[];
}

export type ProtobufEnumJsonNameDriftDiagnostic =
  | {
      readonly code: 'canonical-json-name-renamed';
      readonly fullName: string;
      readonly number: number;
      readonly beforeCanonicalName: string;
      readonly afterCanonicalName: string;
      readonly beforeSource?: ProtobufSourceRef;
      readonly afterSource?: ProtobufSourceRef;
      readonly wireCompatible: true;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'json-serialization-unconfirmed';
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
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'declaration-order-unavailable';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufEnumJsonNameDriftResult {
  readonly validatorVersion: typeof PROTOBUF_ENUM_JSON_NAME_DRIFT_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufEnumJsonNameDriftDiagnostic[];
}

interface NormalizedValue {
  readonly name: string;
  readonly number: number;
  readonly declarationOrder?: number;
  readonly source?: ProtobufSourceRef;
}

interface NormalizedEnum {
  readonly fullName: string;
  readonly allowAlias: boolean;
  readonly orderStatus: ProtobufEnumOrderStatus;
  readonly valuesByName: Map<string, NormalizedValue>;
  readonly valuesByNumber: Map<number, NormalizedValue[]>;
  readonly incomplete: boolean;
  readonly source?: ProtobufSourceRef;
}

interface NormalizedInventory {
  readonly status: ProtobufInventoryStatus;
  readonly enums: Map<string, NormalizedEnum>;
}

const MAX_ENUMS = 1000;
const MAX_ENUM_VALUES = 10000;
const MIN_ENUM_NUMBER = -2147483648;
const MAX_ENUM_NUMBER = 2147483647;

const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const ENUM_VALUE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;

const DIAGNOSTIC_CODE_RANK: Record<ProtobufEnumJsonNameDriftDiagnostic['code'], number> = {
  'json-serialization-unconfirmed': 0,
  'inventory-incomplete': 1,
  'inventory-unknown': 2,
  'incomplete-enum': 3,
  'declaration-order-unavailable': 4,
  'canonical-json-name-renamed': 5,
};

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizeSource(value: unknown): ProtobufSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    file.length === 0 ||
    file.length > 512 ||
    !SOURCE_FILE_RE.test(file) ||
    file.split('/').includes('..') ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1
  ) {
    return invalid();
  }
  return { file, line };
}

function normalizeValue(raw: unknown, orderStatus: ProtobufEnumOrderStatus): NormalizedValue {
  if (!isPlainObject(raw)) return invalid();
  const { name, number, declarationOrder, source } = raw;
  if (
    typeof name !== 'string' ||
    !ENUM_VALUE_NAME_RE.test(name) ||
    typeof number !== 'number' ||
    !Number.isSafeInteger(number) ||
    number < MIN_ENUM_NUMBER ||
    number > MAX_ENUM_NUMBER
  ) {
    return invalid();
  }

  if (orderStatus === 'source_order') {
    if (
      typeof declarationOrder !== 'number' ||
      !Number.isSafeInteger(declarationOrder) ||
      declarationOrder < 0
    ) {
      return invalid();
    }
  } else if (declarationOrder !== undefined) {
    return invalid();
  }

  const normalizedNumber = number === 0 ? 0 : number;
  const cleanSource = normalizeSource(source);
  return {
    name,
    number: normalizedNumber,
    ...(orderStatus === 'source_order' ? { declarationOrder: declarationOrder as number } : {}),
    ...(cleanSource ? { source: cleanSource } : {}),
  };
}

function validateSourceLineOrder(values: readonly NormalizedValue[]): void {
  const ordered = [...values].sort(
    (a, b) => (a.declarationOrder as number) - (b.declarationOrder as number),
  );
  const lastLineByFile = new Map<string, number>();

  for (const value of ordered) {
    if (!value.source) continue;
    const prevLine = lastLineByFile.get(value.source.file);
    if (prevLine !== undefined && value.source.line < prevLine) {
      return invalid();
    }
    lastLineByFile.set(value.source.file, value.source.line);
  }
}

function normalizeInventory(raw: unknown): NormalizedInventory {
  if (!isPlainObject(raw)) return invalid();
  const { status, enums } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(enums) || enums.length > MAX_ENUMS) return invalid();

  const enumMap = new Map<string, NormalizedEnum>();
  let totalValues = 0;

  for (let i = 0; i < enums.length; i++) {
    if (!(i in enums)) return invalid();
    const rawEnum = enums[i];
    if (!isPlainObject(rawEnum)) return invalid();
    const { fullName, allowAlias, orderStatus, values, incomplete, source } = rawEnum;
    if (
      typeof fullName !== 'string' ||
      fullName.length === 0 ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      (allowAlias !== undefined && typeof allowAlias !== 'boolean') ||
      (orderStatus !== 'source_order' && orderStatus !== 'unavailable') ||
      !Array.isArray(values) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean')
    ) {
      return invalid();
    }
    if (enumMap.has(fullName)) return invalid();

    totalValues += values.length;
    if (totalValues > MAX_ENUM_VALUES) return invalid();

    const valuesByName = new Map<string, NormalizedValue>();
    const valuesByNumber = new Map<number, NormalizedValue[]>();
    const seenOrders = new Set<number>();
    const normalizedValues: NormalizedValue[] = [];

    for (let j = 0; j < values.length; j++) {
      if (!(j in values)) return invalid();
      const cleanValue = normalizeValue(values[j], orderStatus);
      if (valuesByName.has(cleanValue.name)) return invalid();
      valuesByName.set(cleanValue.name, cleanValue);

      if (orderStatus === 'source_order') {
        const order = cleanValue.declarationOrder as number;
        if (seenOrders.has(order)) return invalid();
        seenOrders.add(order);
      }

      normalizedValues.push(cleanValue);
      const group = valuesByNumber.get(cleanValue.number);
      if (group) {
        group.push(cleanValue);
      } else {
        valuesByNumber.set(cleanValue.number, [cleanValue]);
      }
    }

    if (orderStatus === 'source_order') {
      validateSourceLineOrder(normalizedValues);
      for (const group of valuesByNumber.values()) {
        group.sort((a, b) => (a.declarationOrder as number) - (b.declarationOrder as number));
      }
    }

    const cleanSource = normalizeSource(source);
    enumMap.set(fullName, {
      fullName,
      allowAlias: allowAlias === true,
      orderStatus,
      valuesByName,
      valuesByNumber,
      incomplete: incomplete ?? false,
      ...(cleanSource ? { source: cleanSource } : {}),
    });
  }

  return { status, enums: enumMap };
}

function compareDiagnostics(
  a: ProtobufEnumJsonNameDriftDiagnostic,
  b: ProtobufEnumJsonNameDriftDiagnostic,
): number {
  const aIsSerialization = a.code === 'json-serialization-unconfirmed';
  const bIsSerialization = b.code === 'json-serialization-unconfirmed';
  if (aIsSerialization !== bIsSerialization) return aIsSerialization ? -1 : 1;
  if (aIsSerialization && bIsSerialization) return 0;

  const aIsInventory = a.code === 'inventory-incomplete' || a.code === 'inventory-unknown';
  const bIsInventory = b.code === 'inventory-incomplete' || b.code === 'inventory-unknown';
  if (aIsInventory !== bIsInventory) return aIsInventory ? -1 : 1;
  if (aIsInventory && bIsInventory) {
    const sideCmp = compareStrings(a.side, b.side);
    if (sideCmp !== 0) return sideCmp;
    return DIAGNOSTIC_CODE_RANK[a.code] - DIAGNOSTIC_CODE_RANK[b.code];
  }

  const aEnum = a as Exclude<
    ProtobufEnumJsonNameDriftDiagnostic,
    | { code: 'json-serialization-unconfirmed' }
    | { side: 'before' | 'after'; code: 'inventory-incomplete' | 'inventory-unknown' }
  >;
  const bEnum = b as Exclude<
    ProtobufEnumJsonNameDriftDiagnostic,
    | { code: 'json-serialization-unconfirmed' }
    | { side: 'before' | 'after'; code: 'inventory-incomplete' | 'inventory-unknown' }
  >;

  const fullNameCmp = compareStrings(aEnum.fullName, bEnum.fullName);
  if (fullNameCmp !== 0) return fullNameCmp;
  const codeCmp = DIAGNOSTIC_CODE_RANK[aEnum.code] - DIAGNOSTIC_CODE_RANK[bEnum.code];
  if (codeCmp !== 0) return codeCmp;

  if (
    aEnum.code === 'canonical-json-name-renamed' &&
    bEnum.code === 'canonical-json-name-renamed'
  ) {
    if (aEnum.number !== bEnum.number) return aEnum.number - bEnum.number;
    const beforeCmp = compareStrings(aEnum.beforeCanonicalName, bEnum.beforeCanonicalName);
    if (beforeCmp !== 0) return beforeCmp;
    return compareStrings(aEnum.afterCanonicalName, bEnum.afterCanonicalName);
  }

  if (
    (aEnum.code === 'incomplete-enum' || aEnum.code === 'declaration-order-unavailable') &&
    (bEnum.code === 'incomplete-enum' || bEnum.code === 'declaration-order-unavailable')
  ) {
    return compareStrings(aEnum.side, bEnum.side);
  }

  return 0;
}

/** Caller must authenticate and bind both inventories and the serialization mode to the intended revisions. */
export function diffProtobufEnumJsonNameDrift(input: {
  readonly before: ProtobufEnumJsonNameInventory;
  readonly after: ProtobufEnumJsonNameInventory;
  readonly jsonSerialization: ProtobufEnumJsonSerialization;
}): ProtobufEnumJsonNameDriftResult {
  if (!isPlainObject(input)) return invalid();
  const { jsonSerialization } = input;
  if (
    jsonSerialization !== 'symbolic' &&
    jsonSerialization !== 'numeric' &&
    jsonSerialization !== 'unknown'
  ) {
    return invalid();
  }

  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);

  const diagnostics: ProtobufEnumJsonNameDriftDiagnostic[] = [];
  let inconclusive = false;

  if (jsonSerialization === 'unknown') {
    inconclusive = true;
    diagnostics.push({
      code: 'json-serialization-unconfirmed',
      evidenceLevel: 'static_tool',
    });
  }

  if (before.status !== 'complete') {
    inconclusive = true;
    diagnostics.push({
      code: before.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      side: 'before',
      evidenceLevel: 'static_tool',
    });
  }
  if (after.status !== 'complete') {
    inconclusive = true;
    diagnostics.push({
      code: after.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      side: 'after',
      evidenceLevel: 'static_tool',
    });
  }

  const retainedNames = [...before.enums.keys()]
    .filter((name) => after.enums.has(name))
    .sort(compareStrings);

  for (const fullName of retainedNames) {
    const oldEnum = before.enums.get(fullName)!;
    const newEnum = after.enums.get(fullName)!;

    if (oldEnum.incomplete) {
      inconclusive = true;
      diagnostics.push({
        code: 'incomplete-enum',
        fullName,
        side: 'before',
        ...(oldEnum.source ? { source: oldEnum.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
    if (newEnum.incomplete) {
      inconclusive = true;
      diagnostics.push({
        code: 'incomplete-enum',
        fullName,
        side: 'after',
        ...(newEnum.source ? { source: newEnum.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }

    if (jsonSerialization !== 'symbolic') continue;

    if (oldEnum.orderStatus === 'unavailable') {
      inconclusive = true;
      diagnostics.push({
        code: 'declaration-order-unavailable',
        fullName,
        side: 'before',
        ...(oldEnum.source ? { source: oldEnum.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
    if (newEnum.orderStatus === 'unavailable') {
      inconclusive = true;
      diagnostics.push({
        code: 'declaration-order-unavailable',
        fullName,
        side: 'after',
        ...(newEnum.source ? { source: newEnum.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }

    const canCompare =
      before.status === 'complete' &&
      after.status === 'complete' &&
      !oldEnum.incomplete &&
      !newEnum.incomplete &&
      oldEnum.orderStatus === 'source_order' &&
      newEnum.orderStatus === 'source_order';

    if (!canCompare) continue;

    const numbers = [...oldEnum.valuesByNumber.keys()]
      .filter((num) => newEnum.valuesByNumber.has(num))
      .sort((a, b) => a - b);

    for (const num of numbers) {
      const beforeGroup = oldEnum.valuesByNumber.get(num)!;
      const afterGroup = newEnum.valuesByNumber.get(num)!;
      const beforeCanonical = beforeGroup[0]!;
      const afterCanonical = afterGroup[0]!;

      if (beforeCanonical.name === afterCanonical.name) continue;
      if (newEnum.valuesByName.has(beforeCanonical.name)) continue;
      if (oldEnum.valuesByName.has(afterCanonical.name)) continue;

      diagnostics.push({
        code: 'canonical-json-name-renamed',
        fullName,
        number: num,
        beforeCanonicalName: beforeCanonical.name,
        afterCanonicalName: afterCanonical.name,
        ...(beforeCanonical.source ? { beforeSource: beforeCanonical.source } : {}),
        ...(afterCanonical.source ? { afterSource: afterCanonical.source } : {}),
        wireCompatible: true,
        evidenceLevel: 'static_tool',
      });
    }
  }

  diagnostics.sort(compareDiagnostics);

  return {
    validatorVersion: PROTOBUF_ENUM_JSON_NAME_DRIFT_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

import type { ProtobufInventoryStatus, ProtobufSourceRef } from './protobuf-field-delta.js';

export type { ProtobufInventoryStatus, ProtobufSourceRef };

/** Comparison of caller-normalized protobuf enum inventories; no files or tools are run. */
export const PROTOBUF_ENUM_DELTA_VERSION = '1.0.0';

export interface ProtobufEnumValue {
  readonly name: string;
  readonly number: number;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufEnum {
  readonly fullName: string;
  readonly values: readonly ProtobufEnumValue[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufEnumInventory {
  readonly status: ProtobufInventoryStatus;
  readonly enums: readonly ProtobufEnum[];
}

export type ProtobufEnumDiagnostic =
  | {
      readonly code: 'removed-enum-value';
      readonly fullName: string;
      readonly valueName: string;
      readonly number: number;
      readonly beforeSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'changed-enum-value-number';
      readonly fullName: string;
      readonly valueName: string;
      readonly beforeNumber: number;
      readonly afterNumber: number;
      readonly beforeSource?: ProtobufSourceRef;
      readonly afterSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'reused-enum-number';
      readonly fullName: string;
      readonly number: number;
      readonly beforeValueName: string;
      readonly afterValueName: string;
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
      readonly code: 'incomplete-enum';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'reuse-diagnostics-truncated';
      readonly fullName: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufEnumValueAddition {
  readonly fullName: string;
  readonly valueName: string;
  readonly number: number;
  readonly afterSource?: ProtobufSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface ProtobufEnumDeltaResult {
  readonly validatorVersion: typeof PROTOBUF_ENUM_DELTA_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufEnumDiagnostic[];
  readonly additions: readonly ProtobufEnumValueAddition[];
}

interface NormalizedEnum {
  readonly fullName: string;
  readonly valuesByName: Map<string, ProtobufEnumValue>;
  readonly valuesByNumber: Map<number, ProtobufEnumValue[]>;
  readonly incomplete: boolean;
  readonly source?: ProtobufSourceRef;
}

interface NormalizedEnumInventory {
  readonly status: ProtobufInventoryStatus;
  readonly enums: Map<string, NormalizedEnum>;
}

const MAX_ENUMS = 1000;
const MAX_ENUM_VALUES = 10000;
const MAX_REUSE_DIAGNOSTICS = 10000;
const MIN_ENUM_NUMBER = -2147483648;
const MAX_ENUM_NUMBER = 2147483647;

const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const ENUM_VALUE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;

const DIAGNOSTIC_CODE_RANK: Record<ProtobufEnumDiagnostic['code'], number> = {
  'inventory-incomplete': 0,
  'inventory-unknown': 1,
  'incomplete-enum': 2,
  'removed-enum-value': 3,
  'changed-enum-value-number': 4,
  'reused-enum-number': 5,
  'reuse-diagnostics-truncated': 6,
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

function normalizeEnumValue(raw: unknown): ProtobufEnumValue {
  if (!isPlainObject(raw)) return invalid();
  const { name, number, source } = raw;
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
  const normalizedNumber = number === 0 ? 0 : number;
  const cleanSource = normalizeSource(source);
  return cleanSource
    ? { name, number: normalizedNumber, source: cleanSource }
    : { name, number: normalizedNumber };
}

function normalizeInventory(raw: unknown): NormalizedEnumInventory {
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
    const { fullName, values, incomplete, source } = rawEnum;
    if (
      typeof fullName !== 'string' ||
      fullName.length === 0 ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      !Array.isArray(values) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean')
    ) {
      return invalid();
    }
    if (enumMap.has(fullName)) return invalid();

    totalValues += values.length;
    if (totalValues > MAX_ENUM_VALUES) return invalid();

    const valuesByName = new Map<string, ProtobufEnumValue>();
    const valuesByNumber = new Map<number, ProtobufEnumValue[]>();
    for (let j = 0; j < values.length; j++) {
      if (!(j in values)) return invalid();
      const cleanValue = normalizeEnumValue(values[j]);
      if (valuesByName.has(cleanValue.name)) return invalid();
      valuesByName.set(cleanValue.name, cleanValue);

      const group = valuesByNumber.get(cleanValue.number);
      if (group) {
        group.push(cleanValue);
      } else {
        valuesByNumber.set(cleanValue.number, [cleanValue]);
      }
    }

    for (const group of valuesByNumber.values()) {
      group.sort((a, b) => compareStrings(a.name, b.name));
    }

    const cleanSource = normalizeSource(source);
    enumMap.set(
      fullName,
      cleanSource
        ? {
            fullName,
            valuesByName,
            valuesByNumber,
            incomplete: incomplete ?? false,
            source: cleanSource,
          }
        : {
            fullName,
            valuesByName,
            valuesByNumber,
            incomplete: incomplete ?? false,
          },
    );
  }

  return { status, enums: enumMap };
}

function diagnosticSortKey(d: ProtobufEnumDiagnostic): string {
  switch (d.code) {
    case 'inventory-incomplete':
    case 'inventory-unknown':
      return `0|${d.side}`;
    case 'incomplete-enum':
      return `1|${d.fullName}|${DIAGNOSTIC_CODE_RANK[d.code]}|${d.side}`;
    case 'reuse-diagnostics-truncated':
      return `1|${d.fullName}|${DIAGNOSTIC_CODE_RANK[d.code]}`;
    case 'removed-enum-value':
      return `1|${d.fullName}|${DIAGNOSTIC_CODE_RANK[d.code]}|${d.valueName}|${d.number}`;
    case 'changed-enum-value-number':
      return `1|${d.fullName}|${DIAGNOSTIC_CODE_RANK[d.code]}|${d.valueName}|${d.beforeNumber}|${d.afterNumber}`;
    case 'reused-enum-number':
      return `1|${d.fullName}|${DIAGNOSTIC_CODE_RANK[d.code]}|${d.number}|${d.beforeValueName}|${d.afterValueName}`;
  }
}

function compareDiagnostics(a: ProtobufEnumDiagnostic, b: ProtobufEnumDiagnostic): number {
  const aIsInventory = a.code === 'inventory-incomplete' || a.code === 'inventory-unknown';
  const bIsInventory = b.code === 'inventory-incomplete' || b.code === 'inventory-unknown';
  if (aIsInventory !== bIsInventory) return aIsInventory ? -1 : 1;
  if (aIsInventory && bIsInventory) {
    const sideCmp = compareStrings(a.side, b.side);
    if (sideCmp !== 0) return sideCmp;
    return DIAGNOSTIC_CODE_RANK[a.code] - DIAGNOSTIC_CODE_RANK[b.code];
  }
  const fullNameCmp = compareStrings(
    (
      a as Exclude<
        ProtobufEnumDiagnostic,
        { side: 'before' | 'after'; code: 'inventory-incomplete' | 'inventory-unknown' }
      >
    ).fullName,
    (
      b as Exclude<
        ProtobufEnumDiagnostic,
        { side: 'before' | 'after'; code: 'inventory-incomplete' | 'inventory-unknown' }
      >
    ).fullName,
  );
  if (fullNameCmp !== 0) return fullNameCmp;
  const codeCmp = DIAGNOSTIC_CODE_RANK[a.code] - DIAGNOSTIC_CODE_RANK[b.code];
  if (codeCmp !== 0) return codeCmp;
  if (a.code === 'reused-enum-number' && b.code === 'reused-enum-number') {
    if (a.number !== b.number) return a.number - b.number;
    const beforeCmp = compareStrings(a.beforeValueName, b.beforeValueName);
    if (beforeCmp !== 0) return beforeCmp;
    return compareStrings(a.afterValueName, b.afterValueName);
  }
  return compareStrings(diagnosticSortKey(a), diagnosticSortKey(b));
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufEnums(input: {
  readonly before: ProtobufEnumInventory;
  readonly after: ProtobufEnumInventory;
}): ProtobufEnumDeltaResult {
  if (!isPlainObject(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);

  const diagnostics: ProtobufEnumDiagnostic[] = [];
  const additions: ProtobufEnumValueAddition[] = [];
  let inconclusive = false;
  let reuseDiagnosticCount = 0;
  const reuseTruncatedEnums = new Set<string>();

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

    const beforeComplete = before.status === 'complete' && !oldEnum.incomplete;
    const afterComplete = after.status === 'complete' && !newEnum.incomplete;

    const oldNames = [...oldEnum.valuesByName.keys()].sort(compareStrings);
    for (const valueName of oldNames) {
      const oldVal = oldEnum.valuesByName.get(valueName)!;
      const newVal = newEnum.valuesByName.get(valueName);
      if (newVal) {
        if (oldVal.number !== newVal.number) {
          diagnostics.push({
            code: 'changed-enum-value-number',
            fullName,
            valueName,
            beforeNumber: oldVal.number,
            afterNumber: newVal.number,
            ...(oldVal.source ? { beforeSource: oldVal.source } : {}),
            ...(newVal.source ? { afterSource: newVal.source } : {}),
            evidenceLevel: 'static_tool',
          });
        }
      } else if (afterComplete) {
        diagnostics.push({
          code: 'removed-enum-value',
          fullName,
          valueName,
          number: oldVal.number,
          ...(oldVal.source ? { beforeSource: oldVal.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }

    const newNames = [...newEnum.valuesByName.keys()].sort(compareStrings);
    let enumReuseDiagnosticsTruncated = false;
    for (const valueName of newNames) {
      const newVal = newEnum.valuesByName.get(valueName)!;
      const oldSameName = oldEnum.valuesByName.get(valueName);

      if (!oldSameName && beforeComplete) {
        additions.push({
          fullName,
          valueName,
          number: newVal.number,
          ...(newVal.source ? { afterSource: newVal.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }

      const newlyAssignedNumber = oldSameName
        ? oldSameName.number !== newVal.number
        : beforeComplete;
      if (!newlyAssignedNumber) continue;
      if (enumReuseDiagnosticsTruncated) continue;

      const oldWithSameNumber = oldEnum.valuesByNumber.get(newVal.number);
      if (!oldWithSameNumber) continue;

      for (const oldVal of oldWithSameNumber) {
        if (oldVal.name === newVal.name) continue;
        const newForOld = newEnum.valuesByName.get(oldVal.name);
        const vacated =
          (newForOld !== undefined && newForOld.number !== oldVal.number) ||
          (newForOld === undefined && afterComplete);
        if (vacated) {
          if (reuseDiagnosticCount >= MAX_REUSE_DIAGNOSTICS) {
            inconclusive = true;
            enumReuseDiagnosticsTruncated = true;
            break;
          }
          diagnostics.push({
            code: 'reused-enum-number',
            fullName,
            number: newVal.number,
            beforeValueName: oldVal.name,
            afterValueName: newVal.name,
            ...(oldVal.source ? { beforeSource: oldVal.source } : {}),
            ...(newVal.source ? { afterSource: newVal.source } : {}),
            evidenceLevel: 'static_tool',
          });
          reuseDiagnosticCount++;
        }
      }
    }
    if (enumReuseDiagnosticsTruncated) reuseTruncatedEnums.add(fullName);
  }

  for (const fullName of reuseTruncatedEnums) {
    diagnostics.push({
      code: 'reuse-diagnostics-truncated',
      fullName,
      evidenceLevel: 'static_tool',
    });
  }

  diagnostics.sort(compareDiagnostics);
  additions.sort((a, b) => {
    const fullNameCmp = compareStrings(a.fullName, b.fullName);
    if (fullNameCmp !== 0) return fullNameCmp;
    return compareStrings(a.valueName, b.valueName);
  });

  return {
    validatorVersion: PROTOBUF_ENUM_DELTA_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
    additions,
  };
}

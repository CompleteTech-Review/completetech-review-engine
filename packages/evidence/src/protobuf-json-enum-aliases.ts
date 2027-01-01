import type { ProtobufInventoryStatus, ProtobufSourceRef } from './protobuf-field-delta.js';

export const PROTOBUF_JSON_ENUM_ALIASES_VERSION = '1.0.0';

export interface ProtobufJsonEnumValue {
  readonly name: string;
  readonly number: number;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufJsonEnum {
  readonly fullName: string;
  /** Values are supplied in normalized declaration order. */
  readonly values: readonly ProtobufJsonEnumValue[];
  /** Mirrors the explicit protobuf `allow_alias` option. */
  readonly allowAlias: boolean;
  readonly incomplete?: boolean;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufJsonEnumInventory {
  readonly status: ProtobufInventoryStatus;
  readonly enums: readonly ProtobufJsonEnum[];
}

export type ProtobufJsonEnumAliasesDiagnostic =
  | {
      readonly code: 'changed-enum-canonical-name';
      readonly fullName: string;
      readonly number: number;
      readonly beforeName: string;
      readonly afterName: string;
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
    };

export interface ProtobufJsonEnumAliasesResult {
  readonly validatorVersion: typeof PROTOBUF_JSON_ENUM_ALIASES_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufJsonEnumAliasesDiagnostic[];
}

interface CleanEnum {
  readonly fullName: string;
  readonly values: readonly ProtobufJsonEnumValue[];
  readonly byNumber: Map<number, ProtobufJsonEnumValue[]>;
  readonly allowAlias: boolean;
  readonly incomplete: boolean;
  readonly source?: ProtobufSourceRef;
}

const MAX_ENUMS = 1000;
const MAX_VALUES = 10000;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const VALUE_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sourceRef(value: unknown): ProtobufSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!plain(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    file.length === 0 ||
    file.length > 512 ||
    !SOURCE_RE.test(file) ||
    file.split('/').includes('..') ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1
  )
    return invalid();
  return { file, line };
}

function normalize(raw: unknown): {
  status: ProtobufInventoryStatus;
  enums: Map<string, CleanEnum>;
} {
  if (!plain(raw)) return invalid();
  const { status, enums } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(enums) || enums.length > MAX_ENUMS) return invalid();
  const result = new Map<string, CleanEnum>();
  let count = 0;
  for (let i = 0; i < enums.length; i++) {
    if (!(i in enums)) return invalid();
    const item = enums[i];
    if (!plain(item)) return invalid();
    const { fullName, values, allowAlias, incomplete } = item;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !NAME_RE.test(fullName) ||
      !Array.isArray(values) ||
      typeof allowAlias !== 'boolean' ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      result.has(fullName)
    )
      return invalid();
    count += values.length;
    if (count > MAX_VALUES) return invalid();
    const cleanValues: ProtobufJsonEnumValue[] = [];
    const names = new Set<string>();
    const byNumber = new Map<number, ProtobufJsonEnumValue[]>();
    for (let j = 0; j < values.length; j++) {
      if (!(j in values)) return invalid();
      const rawValue = values[j];
      if (!plain(rawValue)) return invalid();
      const { name, number } = rawValue;
      if (
        typeof name !== 'string' ||
        !VALUE_RE.test(name) ||
        names.has(name) ||
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < -2147483648 ||
        number > 2147483647
      )
        return invalid();
      names.add(name);
      const source = sourceRef(rawValue.source);
      const value = source
        ? { name, number: number === 0 ? 0 : number, source }
        : { name, number: number === 0 ? 0 : number };
      cleanValues.push(value);
      const group = byNumber.get(value.number) ?? [];
      group.push(value);
      byNumber.set(value.number, group);
    }
    if (!allowAlias && [...byNumber.values()].some((group) => group.length > 1)) return invalid();
    const source = sourceRef(item.source);
    const clean: CleanEnum = {
      fullName,
      values: cleanValues,
      byNumber,
      allowAlias,
      incomplete: incomplete ?? false,
      ...(source ? { source } : {}),
    };
    result.set(fullName, clean);
  }
  return { status, enums: result };
}

/** Compares caller-normalized enum declarations; it does not parse files or invoke protobuf tools. */
export function diffProtobufJsonEnumAliases(input: {
  readonly before: ProtobufJsonEnumInventory;
  readonly after: ProtobufJsonEnumInventory;
}): ProtobufJsonEnumAliasesResult {
  if (!plain(input)) return invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const diagnostics: ProtobufJsonEnumAliasesDiagnostic[] = [];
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
  const names = [...before.enums.keys()].filter((name) => after.enums.has(name)).sort(cmp);
  for (const fullName of names) {
    const oldEnum = before.enums.get(fullName)!;
    const newEnum = after.enums.get(fullName)!;
    const oldIncomplete = before.status !== 'complete' || oldEnum.incomplete;
    const newIncomplete = after.status !== 'complete' || newEnum.incomplete;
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
    if (oldIncomplete || newIncomplete || !oldEnum.allowAlias || !newEnum.allowAlias) continue;
    for (const [number, oldGroup] of oldEnum.byNumber) {
      const newGroup = newEnum.byNumber.get(number);
      if (!newGroup || oldGroup.length < 2 || newGroup.length < 2) continue;
      const oldCanonical = oldGroup[0]!;
      const newCanonical = newGroup[0]!;
      // A missing or renumbered old canonical is a removal/number change, not a reorder.
      if (
        oldCanonical.name === newCanonical.name ||
        newEnum.values.find((value) => value.name === oldCanonical.name)?.number !== number
      )
        continue;
      diagnostics.push({
        code: 'changed-enum-canonical-name',
        fullName,
        number,
        beforeName: oldCanonical.name,
        afterName: newCanonical.name,
        ...(oldCanonical.source ? { beforeSource: oldCanonical.source } : {}),
        ...(newCanonical.source ? { afterSource: newCanonical.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }
  diagnostics.sort((a, b) => {
    const an = 'fullName' in a ? a.fullName : '';
    const bn = 'fullName' in b ? b.fullName : '';
    return (
      cmp(an, bn) ||
      cmp(a.code, b.code) ||
      cmp('side' in a ? a.side : '', 'side' in b ? b.side : '') ||
      cmp('number' in a ? String(a.number) : '', 'number' in b ? String(b.number) : '')
    );
  });
  return {
    validatorVersion: PROTOBUF_JSON_ENUM_ALIASES_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

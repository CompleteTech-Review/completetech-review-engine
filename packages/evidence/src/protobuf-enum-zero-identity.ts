/** Compares caller-normalized, ordered proto3 enum declarations; no files or tools are run. */
export const PROTOBUF_ENUM_ZERO_IDENTITY_VERSION = '1.0.0';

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

export interface ProtobufEnumDeclaration {
  readonly fullName: string;
  /** Must reflect source declaration order. False means order could not be established. */
  readonly orderAvailable: boolean;
  /** Mirrors the explicit/effective protobuf allow_alias option. */
  readonly allowAlias: boolean;
  readonly values: readonly ProtobufEnumValue[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufEnumSourceRef;
}

export interface ProtobufEnumInventory {
  readonly status: ProtobufEnumInventoryStatus;
  readonly enums: readonly ProtobufEnumDeclaration[];
}

export type ProtobufEnumZeroIdentityDiagnostic =
  | {
      readonly code: 'changed-first-zero-name';
      readonly fullName: string;
      readonly beforeName: string;
      readonly afterName: string;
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
      readonly code: 'incomplete-enum' | 'enum-order-unavailable';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufEnumSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufEnumZeroIdentityResult {
  readonly validatorVersion: typeof PROTOBUF_ENUM_ZERO_IDENTITY_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufEnumZeroIdentityDiagnostic[];
}

interface CleanEnum {
  readonly fullName: string;
  readonly orderAvailable: boolean;
  readonly incomplete: boolean;
  readonly values: readonly ProtobufEnumValue[];
  readonly source?: ProtobufEnumSourceRef;
}
interface CleanInventory {
  readonly status: ProtobufEnumInventoryStatus;
  readonly enums: Map<string, CleanEnum>;
}

const MAX_ENUMS = 1000;
const MAX_VALUES = 10000;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const VALUE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sourceRef(value: unknown): ProtobufEnumSourceRef | undefined {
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

function cleanInventory(raw: unknown): CleanInventory {
  if (!plain(raw)) return invalid();
  const { status, enums } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(enums) || enums.length > MAX_ENUMS) return invalid();
  const result = new Map<string, CleanEnum>();
  let totalValues = 0;
  for (let i = 0; i < enums.length; i++) {
    if (!(i in enums)) return invalid();
    const rawEnum = enums[i];
    if (!plain(rawEnum)) return invalid();
    const { fullName, orderAvailable, allowAlias, values, incomplete } = rawEnum;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      typeof orderAvailable !== 'boolean' ||
      typeof allowAlias !== 'boolean' ||
      !Array.isArray(values) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      result.has(fullName)
    )
      return invalid();
    totalValues += values.length;
    if (totalValues > MAX_VALUES) return invalid();
    const names = new Set<string>();
    const numbers = new Set<number>();
    const cleanValues: ProtobufEnumValue[] = [];
    for (let j = 0; j < values.length; j++) {
      if (!(j in values)) return invalid();
      const value = values[j];
      if (!plain(value)) return invalid();
      const { name, number } = value;
      if (
        typeof name !== 'string' ||
        !VALUE_NAME_RE.test(name) ||
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < -2147483648 ||
        number > 2147483647 ||
        names.has(name) ||
        (numbers.has(number) && !allowAlias)
      )
        return invalid();
      names.add(name);
      numbers.add(number);
      const source = sourceRef(value.source);
      cleanValues.push(source ? { name, number, source } : { name, number });
    }
    const source = sourceRef(rawEnum.source);
    const base = {
      fullName,
      orderAvailable,
      incomplete: incomplete ?? false,
      values: cleanValues,
    };
    result.set(fullName, source ? { ...base, source } : base);
  }
  return { status, enums: result };
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufEnumZeroIdentity(input: {
  readonly before: ProtobufEnumInventory;
  readonly after: ProtobufEnumInventory;
}): ProtobufEnumZeroIdentityResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: ProtobufEnumZeroIdentityDiagnostic[] = [];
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
    for (const [side, declaration] of [
      ['before', oldEnum],
      ['after', newEnum],
    ] as const) {
      if (declaration.incomplete || !declaration.orderAvailable) {
        inconclusive = true;
        const notice = {
          code: declaration.incomplete
            ? ('incomplete-enum' as const)
            : ('enum-order-unavailable' as const),
          fullName,
          side,
          evidenceLevel: 'static_tool' as const,
        };
        diagnostics.push(declaration.source ? { ...notice, source: declaration.source } : notice);
      }
    }
    if (
      before.status !== 'complete' ||
      after.status !== 'complete' ||
      oldEnum.incomplete ||
      newEnum.incomplete ||
      !oldEnum.orderAvailable ||
      !newEnum.orderAvailable
    )
      continue;
    const oldFirstZero = oldEnum.values.find((value) => value.number === 0);
    const newFirstZero = newEnum.values.find((value) => value.number === 0);
    // A normalized proto3 enum declaration must include its zero-valued first member.
    if (!oldFirstZero || !newFirstZero) return invalid();
    if (oldFirstZero.name !== newFirstZero.name) {
      diagnostics.push({
        code: 'changed-first-zero-name',
        fullName,
        beforeName: oldFirstZero.name,
        afterName: newFirstZero.name,
        ...(oldFirstZero.source ? { beforeSource: oldFirstZero.source } : {}),
        ...(newFirstZero.source ? { afterSource: newFirstZero.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: PROTOBUF_ENUM_ZERO_IDENTITY_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

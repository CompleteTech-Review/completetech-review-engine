/** Offline check for recorded protobuf JSON enum spellings at retained fields. */
export const PROTOBUF_JSON_ENUM_CONSUMER_FIT_VERSION = '1.0.0';

type Status = 'complete' | 'incomplete' | 'unknown';
type Side = 'before' | 'after';
export interface ProtobufJsonEnumSourceRef {
  readonly file: string;
  readonly line: number;
}
export interface ProtobufJsonEnumField {
  readonly message: string;
  readonly number: number;
  readonly name: string;
  readonly enumType: string;
  readonly source?: ProtobufJsonEnumSourceRef;
}
export interface ProtobufJsonEnumFieldInventory {
  readonly status: Status;
  readonly fields: readonly ProtobufJsonEnumField[];
}
export interface ProtobufJsonEnumValue {
  readonly name: string;
  readonly number: number;
  readonly source?: ProtobufJsonEnumSourceRef;
}
export interface ProtobufJsonEnumDescriptor {
  readonly fullName: string;
  readonly values: readonly ProtobufJsonEnumValue[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufJsonEnumSourceRef;
}
export interface ProtobufJsonEnumInventory {
  readonly status: Status;
  readonly enums: readonly ProtobufJsonEnumDescriptor[];
}
export interface ProtobufJsonEnumConsumerSpelling {
  readonly message: string;
  readonly fieldNumber: number;
  readonly enumType: string;
  readonly spelling: string;
  readonly source?: ProtobufJsonEnumSourceRef;
}
export interface ProtobufJsonEnumConsumerInventory {
  readonly status: Status;
  readonly spellings: readonly ProtobufJsonEnumConsumerSpelling[];
}
export type ProtobufJsonEnumConsumerFitDiagnostic =
  | {
      readonly code: 'removed-consumer-enum-alias';
      readonly message: string;
      readonly fieldNumber: number;
      readonly fieldName: string;
      readonly enumType: string;
      readonly spelling: string;
      readonly number: number;
      readonly beforeSource?: ProtobufJsonEnumSourceRef;
      readonly afterSource?: ProtobufJsonEnumSourceRef;
      readonly consumerSource?: ProtobufJsonEnumSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'reassigned-consumer-enum-spelling';
      readonly message: string;
      readonly fieldNumber: number;
      readonly fieldName: string;
      readonly enumType: string;
      readonly spelling: string;
      readonly beforeNumber: number;
      readonly afterNumber: number;
      readonly beforeSource?: ProtobufJsonEnumSourceRef;
      readonly afterSource?: ProtobufJsonEnumSourceRef;
      readonly consumerSource?: ProtobufJsonEnumSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly input:
        'before-fields' | 'after-fields' | 'before-enums' | 'after-enums' | 'consumers';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-enum' | 'unresolved-enum-type';
      readonly side: Side;
      readonly enumType: string;
      readonly message?: string;
      readonly fieldNumber?: number;
      readonly spelling?: string;
      readonly source?: ProtobufJsonEnumSourceRef;
      readonly consumerSource?: ProtobufJsonEnumSourceRef;
      readonly evidenceLevel: 'static_tool';
    };
export interface ProtobufJsonEnumConsumerFitResult {
  readonly validatorVersion: typeof PROTOBUF_JSON_ENUM_CONSUMER_FIT_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufJsonEnumConsumerFitDiagnostic[];
}

const MAX_FIELDS = 10000,
  MAX_ENUMS = 1000,
  MAX_VALUES = 10000,
  MAX_SPELLINGS = 10000;
const FULL = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const PATH = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const bad = (): never => {
  throw new Error('invalid normalized input');
};
const obj = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function source(x: unknown): ProtobufJsonEnumSourceRef | undefined {
  if (x === undefined) return undefined;
  if (
    !obj(x) ||
    typeof x.file !== 'string' ||
    x.file.length < 1 ||
    x.file.length > 512 ||
    !PATH.test(x.file) ||
    x.file.split('/').includes('..') ||
    typeof x.line !== 'number' ||
    !Number.isSafeInteger(x.line) ||
    x.line < 1
  )
    return bad();
  return { file: x.file, line: x.line };
}
function status(x: unknown): Status {
  if (x === 'complete' || x === 'incomplete' || x === 'unknown') return x;
  return bad();
}
function fields(raw: unknown): { status: Status; map: Map<string, ProtobufJsonEnumField> } {
  if (!obj(raw) || !Array.isArray(raw.fields) || raw.fields.length > MAX_FIELDS) return bad();
  const s = status(raw.status),
    map = new Map<string, ProtobufJsonEnumField>();
  for (let i = 0; i < raw.fields.length; i++) {
    if (!(i in raw.fields)) return bad();
    const f = raw.fields[i];
    if (!obj(f)) return bad();
    if (
      typeof f.message !== 'string' ||
      !FULL.test(f.message) ||
      typeof f.enumType !== 'string' ||
      !FULL.test(f.enumType) ||
      typeof f.name !== 'string' ||
      !IDENT.test(f.name) ||
      typeof f.number !== 'number' ||
      !Number.isSafeInteger(f.number) ||
      f.number < 1 ||
      f.number > 536870911 ||
      (f.number >= 19000 && f.number <= 19999)
    )
      return bad();
    const key = `${f.message}\0${f.number}`;
    if (map.has(key)) return bad();
    const src = source(f.source);
    map.set(key, {
      message: f.message,
      number: f.number,
      name: f.name,
      enumType: f.enumType,
      ...(src ? { source: src } : {}),
    });
  }
  return { status: s, map };
}
function enums(raw: unknown): {
  status: Status;
  map: Map<string, { values: Map<string, ProtobufJsonEnumValue>; incomplete: boolean }>;
} {
  if (!obj(raw) || !Array.isArray(raw.enums) || raw.enums.length > MAX_ENUMS) return bad();
  const s = status(raw.status),
    map = new Map<string, { values: Map<string, ProtobufJsonEnumValue>; incomplete: boolean }>();
  let total = 0;
  for (let i = 0; i < raw.enums.length; i++) {
    if (!(i in raw.enums)) return bad();
    const e = raw.enums[i];
    if (
      !obj(e) ||
      typeof e.fullName !== 'string' ||
      !FULL.test(e.fullName) ||
      !Array.isArray(e.values) ||
      (e.incomplete !== undefined && typeof e.incomplete !== 'boolean')
    )
      return bad();
    if (map.has(e.fullName)) return bad();
    total += e.values.length;
    if (total > MAX_VALUES) return bad();
    const values = new Map<string, ProtobufJsonEnumValue>();
    for (let j = 0; j < e.values.length; j++) {
      if (!(j in e.values)) return bad();
      const v = e.values[j];
      if (
        !obj(v) ||
        typeof v.name !== 'string' ||
        !IDENT.test(v.name) ||
        typeof v.number !== 'number' ||
        !Number.isSafeInteger(v.number) ||
        v.number < -2147483648 ||
        v.number > 2147483647 ||
        values.has(v.name)
      )
        return bad();
      const src = source(v.source);
      values.set(v.name, {
        name: v.name,
        number: v.number === 0 ? 0 : v.number,
        ...(src ? { source: src } : {}),
      });
    }
    source(e.source);
    map.set(e.fullName, { values, incomplete: e.incomplete === true });
  }
  return { status: s, map };
}
function consumers(raw: unknown): {
  status: Status;
  spellings: ProtobufJsonEnumConsumerSpelling[];
} {
  if (!obj(raw) || !Array.isArray(raw.spellings) || raw.spellings.length > MAX_SPELLINGS)
    return bad();
  const s = status(raw.status),
    out: ProtobufJsonEnumConsumerSpelling[] = [],
    seen = new Set<string>();
  for (let i = 0; i < raw.spellings.length; i++) {
    if (!(i in raw.spellings)) return bad();
    const x = raw.spellings[i];
    if (
      !obj(x) ||
      typeof x.message !== 'string' ||
      !FULL.test(x.message) ||
      typeof x.enumType !== 'string' ||
      !FULL.test(x.enumType) ||
      typeof x.fieldNumber !== 'number' ||
      !Number.isSafeInteger(x.fieldNumber) ||
      x.fieldNumber < 1 ||
      x.fieldNumber > 536870911 ||
      typeof x.spelling !== 'string' ||
      !IDENT.test(x.spelling)
    )
      return bad();
    const key = `${x.message}\0${x.fieldNumber}\0${x.enumType}\0${x.spelling}`;
    if (seen.has(key)) return bad();
    seen.add(key);
    const src = source(x.source);
    out.push({
      message: x.message,
      fieldNumber: x.fieldNumber,
      enumType: x.enumType,
      spelling: x.spelling,
      ...(src ? { source: src } : {}),
    });
  }
  return { status: s, spellings: out };
}
/** Inputs are caller-normalized, bounded evidence; callers bind/authenticate revisions. */
export function diffProtobufJsonEnumConsumerFit(input: {
  beforeFields: ProtobufJsonEnumFieldInventory;
  afterFields: ProtobufJsonEnumFieldInventory;
  beforeEnums: ProtobufJsonEnumInventory;
  afterEnums: ProtobufJsonEnumInventory;
  consumers: ProtobufJsonEnumConsumerInventory;
}): ProtobufJsonEnumConsumerFitResult {
  if (!obj(input)) return bad();
  const bf = fields(input.beforeFields),
    af = fields(input.afterFields),
    be = enums(input.beforeEnums),
    ae = enums(input.afterEnums),
    ci = consumers(input.consumers);
  const diagnostics: ProtobufJsonEnumConsumerFitDiagnostic[] = [];
  let uncertain = false;
  const mark = (
    s: Status,
    key: 'before-fields' | 'after-fields' | 'before-enums' | 'after-enums' | 'consumers',
  ) => {
    if (s !== 'complete') {
      uncertain = true;
      diagnostics.push({
        code: s === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
        input: key,
        evidenceLevel: 'static_tool',
      });
    }
  };
  mark(bf.status, 'before-fields');
  mark(af.status, 'after-fields');
  mark(be.status, 'before-enums');
  mark(ae.status, 'after-enums');
  mark(ci.status, 'consumers');
  for (const [side, inv] of [
    ['before', be],
    ['after', ae],
  ] as const)
    for (const [enumType, e] of inv.map)
      if (e.incomplete) {
        uncertain = true;
        diagnostics.push({ code: 'incomplete-enum', side, enumType, evidenceLevel: 'static_tool' });
      }
  const canCompare =
    bf.status === 'complete' &&
    af.status === 'complete' &&
    be.status === 'complete' &&
    ae.status === 'complete' &&
    ci.status === 'complete';
  if (canCompare)
    for (const c of ci.spellings) {
      const key = `${c.message}\0${c.fieldNumber}`,
        oldField = bf.map.get(key),
        newField = af.map.get(key);
      if (
        !oldField ||
        !newField ||
        oldField.enumType !== c.enumType ||
        newField.enumType !== c.enumType
      )
        continue;
      const oldEnum = be.map.get(c.enumType),
        newEnum = ae.map.get(c.enumType);
      if (!oldEnum || !newEnum) {
        uncertain = true;
        diagnostics.push({
          code: 'unresolved-enum-type',
          side: !oldEnum ? 'before' : 'after',
          enumType: c.enumType,
          message: c.message,
          fieldNumber: c.fieldNumber,
          spelling: c.spelling,
          ...(c.source ? { consumerSource: c.source } : {}),
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      if (oldEnum.incomplete || newEnum.incomplete) continue;
      const oldValue = oldEnum.values.get(c.spelling);
      if (!oldValue) {
        uncertain = true;
        diagnostics.push({
          code: 'unresolved-enum-type',
          side: 'before',
          enumType: c.enumType,
          message: c.message,
          fieldNumber: c.fieldNumber,
          spelling: c.spelling,
          ...(c.source ? { consumerSource: c.source } : {}),
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      const newValue = newEnum.values.get(c.spelling);
      const common = {
        message: c.message,
        fieldNumber: c.fieldNumber,
        fieldName: newField.name,
        enumType: c.enumType,
        spelling: c.spelling,
        ...(oldValue.source ? { beforeSource: oldValue.source } : {}),
        ...(newValue?.source ? { afterSource: newValue.source } : {}),
        ...(c.source ? { consumerSource: c.source } : {}),
        evidenceLevel: 'static_tool' as const,
      };
      if (!newValue)
        diagnostics.push({
          code: 'removed-consumer-enum-alias',
          ...common,
          number: oldValue.number,
        });
      else if (newValue.number !== oldValue.number)
        diagnostics.push({
          code: 'reassigned-consumer-enum-spelling',
          ...common,
          beforeNumber: oldValue.number,
          afterNumber: newValue.number,
        });
    }
  diagnostics.sort(
    (a, b) =>
      cmp(a.code, b.code) ||
      cmp(('message' in a ? a.message : '') ?? '', ('message' in b ? b.message : '') ?? '') ||
      (('fieldNumber' in a ? a.fieldNumber : 0) ?? 0) -
        (('fieldNumber' in b ? b.fieldNumber : 0) ?? 0) ||
      cmp('spelling' in a ? a.spelling : '', 'spelling' in b ? b.spelling : '') ||
      cmp(
        'consumerSource' in a ? (a.consumerSource?.file ?? '') : '',
        'consumerSource' in b ? (b.consumerSource?.file ?? '') : '',
      ) ||
      ('consumerSource' in a ? (a.consumerSource?.line ?? 0) : 0) -
        ('consumerSource' in b ? (b.consumerSource?.line ?? 0) : 0) ||
      cmp('side' in a ? a.side : '', 'side' in b ? b.side : '') ||
      cmp('enumType' in a ? a.enumType : '', 'enumType' in b ? b.enumType : ''),
  );
  return {
    validatorVersion: PROTOBUF_JSON_ENUM_CONSUMER_FIT_VERSION,
    status: uncertain ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

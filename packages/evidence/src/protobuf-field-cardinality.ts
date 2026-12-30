/** Comparison of caller-normalized protobuf field cardinality; no files or tools are run. */
export const PROTOBUF_FIELD_CARDINALITY_VERSION = '1.0.0';

export type ProtobufFieldCardinalitySyntax = 'proto2' | 'proto3';
export type ProtobufFieldCardinality = 'singular' | 'repeated' | 'required' | 'optional';
export type ProtobufCardinalityInventoryStatus = 'complete' | 'incomplete' | 'unknown';

export interface ProtobufCardinalitySourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufCardinalityField {
  readonly number: number;
  readonly name: string;
  readonly type: string;
  readonly syntax: ProtobufFieldCardinalitySyntax;
  readonly cardinality: ProtobufFieldCardinality;
  readonly mapEntry?: boolean;
  readonly syntheticOptionalOneof?: boolean;
  readonly ambiguous?: boolean;
  readonly source?: ProtobufCardinalitySourceRef;
}

export interface ProtobufCardinalityMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufCardinalityField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufCardinalitySourceRef;
}

export interface ProtobufCardinalityInventory {
  readonly status: ProtobufCardinalityInventoryStatus;
  readonly messages: readonly ProtobufCardinalityMessage[];
}

export interface ProtobufFieldCardinalityDiagnostic {
  readonly code: 'changed-field-cardinality';
  readonly fullName: string;
  readonly fieldNumber: number;
  readonly fieldName: string;
  readonly beforeSyntax: ProtobufFieldCardinalitySyntax;
  readonly afterSyntax: ProtobufFieldCardinalitySyntax;
  readonly beforeCardinality: ProtobufFieldCardinality;
  readonly afterCardinality: ProtobufFieldCardinality;
  readonly beforeSource?: ProtobufCardinalitySourceRef;
  readonly afterSource?: ProtobufCardinalitySourceRef;
  readonly evidenceLevel: 'static_tool';
}

export type ProtobufFieldCardinalityNotice =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufCardinalitySourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufFieldCardinalityResult {
  readonly validatorVersion: typeof PROTOBUF_FIELD_CARDINALITY_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly (
    ProtobufFieldCardinalityNotice | ProtobufFieldCardinalityDiagnostic
  )[];
}

interface CleanField extends ProtobufCardinalityField {
  readonly comparable: boolean;
}
interface CleanMessage {
  readonly fullName: string;
  readonly fields: Map<number, CleanField>;
  readonly incomplete: boolean;
  readonly source?: ProtobufCardinalitySourceRef;
}
interface CleanInventory {
  readonly status: ProtobufCardinalityInventoryStatus;
  readonly messages: Map<string, CleanMessage>;
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const MAX_NUMBER = 536870911;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const TYPE_RE =
  /^(?:[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*|map<[A-Za-z0-9_]+,\s*[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*>)$/;
const SOURCE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const isCardinality = (value: unknown): value is ProtobufFieldCardinality =>
  value === 'singular' || value === 'repeated' || value === 'required' || value === 'optional';
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sourceRef(value: unknown): ProtobufCardinalitySourceRef | undefined {
  if (value === undefined) return undefined;
  if (!plain(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    !SOURCE_RE.test(file) ||
    file.length > 512 ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1
  )
    return invalid();
  return { file, line };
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
    const msg = messages[i];
    if (!plain(msg)) return invalid();
    const { fullName, fields, incomplete, source } = msg;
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
    const fieldMap = new Map<number, CleanField>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const f = fields[j];
      if (!plain(f)) return invalid();
      const {
        number,
        name,
        type,
        syntax,
        cardinality,
        mapEntry,
        syntheticOptionalOneof,
        ambiguous,
      } = f;
      if (
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        number > MAX_NUMBER ||
        (number >= 19000 && number <= 19999) ||
        typeof name !== 'string' ||
        !FIELD_NAME_RE.test(name) ||
        typeof type !== 'string' ||
        type.length > 256 ||
        !TYPE_RE.test(type) ||
        (syntax !== 'proto2' && syntax !== 'proto3') ||
        !isCardinality(cardinality) ||
        (mapEntry !== undefined && typeof mapEntry !== 'boolean') ||
        (syntheticOptionalOneof !== undefined && typeof syntheticOptionalOneof !== 'boolean') ||
        (ambiguous !== undefined && typeof ambiguous !== 'boolean')
      )
        return invalid();
      if (
        (syntax === 'proto3' && cardinality === 'required') ||
        (cardinality === 'required' && syntax !== 'proto2')
      )
        return invalid();
      if (fieldMap.has(number)) return invalid();
      const fieldSource = sourceRef(f.source);
      const base = {
        number,
        name,
        type,
        syntax,
        cardinality,
        comparable: !mapEntry && !syntheticOptionalOneof && !ambiguous,
      } as const;
      fieldMap.set(number, fieldSource ? { ...base, source: fieldSource } : base);
    }
    const cleanSource = sourceRef(source);
    const base = { fullName, fields: fieldMap, incomplete: incomplete ?? false };
    result.set(fullName, cleanSource ? { ...base, source: cleanSource } : base);
  }
  return { status, messages: result };
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufFieldCardinality(input: {
  readonly before: ProtobufCardinalityInventory;
  readonly after: ProtobufCardinalityInventory;
}): ProtobufFieldCardinalityResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: (ProtobufFieldCardinalityNotice | ProtobufFieldCardinalityDiagnostic)[] = [];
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
    for (const number of [...oldMessage.fields.keys()]
      .filter((n) => newMessage.fields.has(n))
      .sort((a, b) => a - b)) {
      const oldField = oldMessage.fields.get(number)!;
      const newField = newMessage.fields.get(number)!;
      if (
        !oldField.comparable ||
        !newField.comparable ||
        oldField.cardinality === newField.cardinality
      )
        continue;
      const diagnostic = {
        code: 'changed-field-cardinality' as const,
        fullName,
        fieldNumber: number,
        fieldName: newField.name,
        beforeSyntax: oldField.syntax,
        afterSyntax: newField.syntax,
        beforeCardinality: oldField.cardinality,
        afterCardinality: newField.cardinality,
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
    validatorVersion: PROTOBUF_FIELD_CARDINALITY_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

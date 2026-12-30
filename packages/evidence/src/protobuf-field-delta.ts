/** Comparison of caller-normalized protobuf message inventories; no files or tools are run. */
export const PROTOBUF_FIELD_DELTA_VERSION = '1.0.0';

export type ProtobufInventoryStatus = 'complete' | 'incomplete' | 'unknown';

export interface ProtobufSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufField {
  readonly number: number;
  readonly name: string;
  readonly type: string;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufInventory {
  readonly status: ProtobufInventoryStatus;
  readonly messages: readonly ProtobufMessage[];
}

export type ProtobufFieldDiagnostic =
  | {
      readonly code: 'removed-field';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly fieldName: string;
      readonly fieldType: string;
      readonly beforeSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'changed-field-type';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly beforeName: string;
      readonly afterName: string;
      readonly beforeType: string;
      readonly afterType: string;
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
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufFieldAddition {
  readonly fullName: string;
  readonly fieldNumber: number;
  readonly fieldName: string;
  readonly fieldType: string;
  readonly afterSource?: ProtobufSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface ProtobufFieldRename {
  readonly fullName: string;
  readonly fieldNumber: number;
  readonly beforeName: string;
  readonly afterName: string;
  readonly fieldType: string;
  readonly beforeSource?: ProtobufSourceRef;
  readonly afterSource?: ProtobufSourceRef;
  readonly wireIncompatible: false;
  readonly evidenceLevel: 'static_tool';
}

export interface ProtobufFieldDeltaResult {
  readonly validatorVersion: typeof PROTOBUF_FIELD_DELTA_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufFieldDiagnostic[];
  readonly additions: readonly ProtobufFieldAddition[];
  readonly renames: readonly ProtobufFieldRename[];
}

interface NormalizedMessage {
  readonly fullName: string;
  readonly fields: Map<number, ProtobufField>;
  readonly incomplete: boolean;
  readonly source?: ProtobufSourceRef;
}

interface NormalizedInventory {
  readonly status: ProtobufInventoryStatus;
  readonly messages: Map<string, NormalizedMessage>;
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const MAX_FIELD_NUMBER = 536870911;
const RESERVED_RANGE_START = 19000;
const RESERVED_RANGE_END = 19999;

const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const FIELD_TYPE_RE =
  /^(?:[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*|map<[A-Za-z0-9_]+,\s*[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*>)$/;
const SOURCE_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;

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
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1
  ) {
    return invalid();
  }
  return { file, line };
}

function normalizeField(raw: unknown): ProtobufField {
  if (!isPlainObject(raw)) return invalid();
  const { number, name, type, source } = raw;
  if (
    typeof number !== 'number' ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    number > MAX_FIELD_NUMBER ||
    (number >= RESERVED_RANGE_START && number <= RESERVED_RANGE_END) ||
    typeof name !== 'string' ||
    !FIELD_NAME_RE.test(name) ||
    typeof type !== 'string' ||
    type.length === 0 ||
    type.length > 256 ||
    !FIELD_TYPE_RE.test(type)
  ) {
    return invalid();
  }
  const cleanSource = normalizeSource(source);
  return cleanSource ? { number, name, type, source: cleanSource } : { number, name, type };
}

function normalizeInventory(raw: unknown): NormalizedInventory {
  if (!isPlainObject(raw)) return invalid();
  const { status, messages } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) return invalid();

  const messageMap = new Map<string, NormalizedMessage>();
  let totalFields = 0;

  for (let i = 0; i < messages.length; i++) {
    if (!(i in messages)) return invalid();
    const rawMsg = messages[i];
    if (!isPlainObject(rawMsg)) return invalid();
    const { fullName, fields, incomplete, source } = rawMsg;
    if (
      typeof fullName !== 'string' ||
      fullName.length === 0 ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean')
    ) {
      return invalid();
    }
    if (messageMap.has(fullName)) return invalid();

    totalFields += fields.length;
    if (totalFields > MAX_FIELDS) return invalid();

    const fieldMap = new Map<number, ProtobufField>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const cleanField = normalizeField(fields[j]);
      if (fieldMap.has(cleanField.number)) return invalid();
      fieldMap.set(cleanField.number, cleanField);
    }

    const cleanSource = normalizeSource(source);
    messageMap.set(
      fullName,
      cleanSource
        ? { fullName, fields: fieldMap, incomplete: incomplete ?? false, source: cleanSource }
        : { fullName, fields: fieldMap, incomplete: incomplete ?? false },
    );
  }

  return { status, messages: messageMap };
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufFields(input: {
  readonly before: ProtobufInventory;
  readonly after: ProtobufInventory;
}): ProtobufFieldDeltaResult {
  if (!isPlainObject(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);

  const diagnostics: ProtobufFieldDiagnostic[] = [];
  const additions: ProtobufFieldAddition[] = [];
  const renames: ProtobufFieldRename[] = [];
  let inconclusive = false;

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

  const retainedNames = [...before.messages.keys()]
    .filter((name) => after.messages.has(name))
    .sort(compareStrings);

  for (const fullName of retainedNames) {
    const oldMsg = before.messages.get(fullName)!;
    const newMsg = after.messages.get(fullName)!;

    if (oldMsg.incomplete) {
      inconclusive = true;
      diagnostics.push({
        code: 'incomplete-message',
        fullName,
        side: 'before',
        ...(oldMsg.source ? { source: oldMsg.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
    if (newMsg.incomplete) {
      inconclusive = true;
      diagnostics.push({
        code: 'incomplete-message',
        fullName,
        side: 'after',
        ...(newMsg.source ? { source: newMsg.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }

    const beforeComplete = before.status === 'complete' && !oldMsg.incomplete;
    const afterComplete = after.status === 'complete' && !newMsg.incomplete;

    const oldNumbers = [...oldMsg.fields.keys()].sort((a, b) => a - b);
    for (const fieldNumber of oldNumbers) {
      const oldField = oldMsg.fields.get(fieldNumber)!;
      const newField = newMsg.fields.get(fieldNumber);
      if (newField) {
        if (oldField.type !== newField.type) {
          diagnostics.push({
            code: 'changed-field-type',
            fullName,
            fieldNumber,
            beforeName: oldField.name,
            afterName: newField.name,
            beforeType: oldField.type,
            afterType: newField.type,
            ...(oldField.source ? { beforeSource: oldField.source } : {}),
            ...(newField.source ? { afterSource: newField.source } : {}),
            evidenceLevel: 'static_tool',
          });
        } else if (oldField.name !== newField.name) {
          renames.push({
            fullName,
            fieldNumber,
            beforeName: oldField.name,
            afterName: newField.name,
            fieldType: oldField.type,
            ...(oldField.source ? { beforeSource: oldField.source } : {}),
            ...(newField.source ? { afterSource: newField.source } : {}),
            wireIncompatible: false,
            evidenceLevel: 'static_tool',
          });
        }
      } else if (afterComplete) {
        diagnostics.push({
          code: 'removed-field',
          fullName,
          fieldNumber,
          fieldName: oldField.name,
          fieldType: oldField.type,
          ...(oldField.source ? { beforeSource: oldField.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }

    if (beforeComplete) {
      const newNumbers = [...newMsg.fields.keys()].sort((a, b) => a - b);
      for (const fieldNumber of newNumbers) {
        if (!oldMsg.fields.has(fieldNumber)) {
          const newField = newMsg.fields.get(fieldNumber)!;
          additions.push({
            fullName,
            fieldNumber,
            fieldName: newField.name,
            fieldType: newField.type,
            ...(newField.source ? { afterSource: newField.source } : {}),
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }

  return {
    validatorVersion: PROTOBUF_FIELD_DELTA_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
    additions,
    renames,
  };
}

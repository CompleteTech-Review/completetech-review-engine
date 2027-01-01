/** Compare caller-normalized protobuf JSON names; no files or tools are run. */
export const PROTOBUF_JSON_FIELD_NAMES_VERSION = '1.0.0';

export type ProtobufJsonInventoryStatus = 'complete' | 'incomplete' | 'unknown';

export interface ProtobufJsonSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufJsonField {
  readonly number: number;
  readonly name: string;
  /** Effective JSON name after applying any explicit json_name override. */
  readonly jsonName?: string;
  readonly source?: ProtobufJsonSourceRef;
}

export interface ProtobufJsonMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufJsonField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufJsonSourceRef;
}

export interface ProtobufJsonInventory {
  readonly status: ProtobufJsonInventoryStatus;
  readonly messages: readonly ProtobufJsonMessage[];
}

export type ProtobufJsonNameChangeDiagnostic =
  | {
      readonly code: 'changed-json-name';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly beforeFieldName: string;
      readonly afterFieldName: string;
      readonly beforeJsonName: string;
      readonly afterJsonName: string;
      readonly beforeSource?: ProtobufJsonSourceRef;
      readonly afterSource?: ProtobufJsonSourceRef;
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
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'duplicate-field-number';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly fieldNumber: number;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'ambiguous-json-name';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly jsonName: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'missing-json-name';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly fieldNumber: number;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufJsonFieldNamesResult {
  readonly validatorVersion: typeof PROTOBUF_JSON_FIELD_NAMES_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufJsonNameChangeDiagnostic[];
}

interface NormalizedMessage {
  readonly fullName: string;
  readonly fields: Map<number, ProtobufJsonField>;
  readonly incomplete: boolean;
}

interface NormalizedInventory {
  readonly status: ProtobufJsonInventoryStatus;
  readonly messages: Map<string, NormalizedMessage>;
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
// Covers the maximum bounded set of inventory, message, field, and change diagnostics.
const MAX_DIAGNOSTICS = 64002;
const MAX_FIELD_NUMBER = 536870911;
const RESERVED_RANGE_START = 19000;
const RESERVED_RANGE_END = 19999;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizeSource(value: unknown): ProtobufJsonSourceRef | undefined {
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

function normalizeField(raw: unknown): ProtobufJsonField {
  if (!isPlainObject(raw)) return invalid();
  const { number, name, jsonName, source } = raw;
  if (
    typeof number !== 'number' ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    number > MAX_FIELD_NUMBER ||
    (number >= RESERVED_RANGE_START && number <= RESERVED_RANGE_END) ||
    typeof name !== 'string' ||
    !FIELD_NAME_RE.test(name) ||
    (jsonName !== undefined &&
      (typeof jsonName !== 'string' ||
        jsonName.length === 0 ||
        jsonName.length > 256 ||
        [...jsonName].some((character) => {
          const code = character.charCodeAt(0);
          return code < 32 || code === 127;
        })))
  )
    return invalid();
  const cleanSource = normalizeSource(source);
  return {
    number,
    name,
    ...(typeof jsonName === 'string' ? { jsonName } : {}),
    ...(cleanSource ? { source: cleanSource } : {}),
  };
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
    const rawMessage = messages[i];
    if (!isPlainObject(rawMessage)) return invalid();
    const { fullName, fields, incomplete, source } = rawMessage;
    if (
      typeof fullName !== 'string' ||
      fullName.length === 0 ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean')
    )
      return invalid();
    if (messageMap.has(fullName)) return invalid();
    totalFields += fields.length;
    if (totalFields > MAX_FIELDS) return invalid();
    normalizeSource(source);
    const fieldMap = new Map<number, ProtobufJsonField>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const field = normalizeField(fields[j]);
      if (!fieldMap.has(field.number)) fieldMap.set(field.number, field);
    }
    messageMap.set(fullName, { fullName, fields: fieldMap, incomplete: incomplete ?? false });
  }
  return { status, messages: messageMap };
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufJsonFieldNames(input: {
  readonly before: ProtobufJsonInventory;
  readonly after: ProtobufJsonInventory;
}): ProtobufJsonFieldNamesResult {
  if (!isPlainObject(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const diagnostics: ProtobufJsonNameChangeDiagnostic[] = [];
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

  for (const side of ['before', 'after'] as const) {
    const inventory = side === 'before' ? before : after;
    for (const fullName of [...inventory.messages.keys()].sort(compareText)) {
      const message = inventory.messages.get(fullName)!;
      if (message.incomplete) {
        inconclusive = true;
        diagnostics.push({
          code: 'incomplete-message',
          fullName,
          side,
          evidenceLevel: 'static_tool',
        });
      }
      const seenJsonNames = new Set<string>();
      const ambiguousJsonNames = new Set<string>();
      for (const field of message.fields.values()) {
        if (field.jsonName === undefined) {
          inconclusive = true;
          diagnostics.push({
            code: 'missing-json-name',
            fullName,
            side,
            fieldNumber: field.number,
            evidenceLevel: 'static_tool',
          });
        } else if (seenJsonNames.has(field.jsonName)) {
          ambiguousJsonNames.add(field.jsonName);
        } else {
          seenJsonNames.add(field.jsonName);
        }
      }
      for (const jsonName of [...ambiguousJsonNames].sort(compareText)) {
        inconclusive = true;
        diagnostics.push({
          code: 'ambiguous-json-name',
          fullName,
          side,
          jsonName,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  for (const side of ['before', 'after'] as const) {
    const inventory = side === 'before' ? before : after;
    for (const message of inventory.messages.values()) {
      const numbers = new Set<number>();
      const reportedNumbers = new Set<number>();
      // Re-read validated raw fields to preserve duplicate-number uncertainty.
      const rawMessage = (side === 'before' ? input.before : input.after).messages.find(
        (candidate) => candidate.fullName === message.fullName,
      )!;
      for (const field of rawMessage.fields) {
        if (numbers.has(field.number) && !reportedNumbers.has(field.number)) {
          reportedNumbers.add(field.number);
          inconclusive = true;
          diagnostics.push({
            code: 'duplicate-field-number',
            fullName: message.fullName,
            side,
            fieldNumber: field.number,
            evidenceLevel: 'static_tool',
          });
        }
        numbers.add(field.number);
      }
    }
  }

  if (before.status === 'complete' && after.status === 'complete') {
    for (const fullName of [...before.messages.keys()]
      .filter((name) => after.messages.has(name))
      .sort(compareText)) {
      const oldMessage = before.messages.get(fullName)!;
      const newMessage = after.messages.get(fullName)!;
      const hasProblem = (side: 'before' | 'after', message: NormalizedMessage) => {
        const raw = (side === 'before' ? input.before : input.after).messages.find(
          (candidate) => candidate.fullName === fullName,
        )!;
        const nums = new Set<number>();
        const names = new Set<string>();
        return (
          message.incomplete ||
          raw.fields.some((field) => {
            if (nums.has(field.number)) return true;
            nums.add(field.number);
            if (field.jsonName === undefined || names.has(field.jsonName)) return true;
            names.add(field.jsonName);
            return false;
          })
        );
      };
      if (hasProblem('before', oldMessage) || hasProblem('after', newMessage)) continue;
      for (const fieldNumber of [...oldMessage.fields.keys()]
        .filter((number) => newMessage.fields.has(number))
        .sort((a, b) => a - b)) {
        const oldField = oldMessage.fields.get(fieldNumber)!;
        const newField = newMessage.fields.get(fieldNumber)!;
        if (oldField.jsonName === newField.jsonName) continue;
        diagnostics.push({
          code: 'changed-json-name',
          fullName,
          fieldNumber,
          beforeFieldName: oldField.name,
          afterFieldName: newField.name,
          beforeJsonName: oldField.jsonName!,
          afterJsonName: newField.jsonName!,
          ...(oldField.source ? { beforeSource: oldField.source } : {}),
          ...(newField.source ? { afterSource: newField.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  diagnostics.sort((a, b) => {
    const aName = 'fullName' in a ? a.fullName : '';
    const bName = 'fullName' in b ? b.fullName : '';
    return (
      compareText(aName, bName) ||
      compareText(a.code, b.code) ||
      compareText(
        'fieldNumber' in a ? String(a.fieldNumber).padStart(9, '0') : '',
        'fieldNumber' in b ? String(b.fieldNumber).padStart(9, '0') : '',
      ) ||
      compareText('side' in a ? a.side : '', 'side' in b ? b.side : '') ||
      compareText('jsonName' in a ? a.jsonName : '', 'jsonName' in b ? b.jsonName : '')
    );
  });
  if (diagnostics.length > MAX_DIAGNOSTICS) return invalid();
  return {
    validatorVersion: PROTOBUF_JSON_FIELD_NAMES_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

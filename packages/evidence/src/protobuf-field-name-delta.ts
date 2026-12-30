/** Offline comparison of caller-normalized protobuf field names; no files or tools are run. */
export const PROTOBUF_FIELD_NAME_DELTA_VERSION = '1.0.0';

export interface ProtobufNameSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufNameField {
  readonly number: number;
  readonly name: string;
  /** Effective descriptor JSON name, including any explicit json_name alias. */
  readonly jsonName: string;
  /** Caller-normalized protobuf scalar, enum, or message type name. */
  readonly wireType: string;
  readonly source?: ProtobufNameSourceRef;
}

export interface ProtobufNameMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufNameField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufNameSourceRef;
}

export interface ProtobufNameInventory {
  readonly status: 'complete' | 'incomplete' | 'unknown';
  readonly messages: readonly ProtobufNameMessage[];
}

type NameChange = {
  readonly fullName: string;
  readonly fieldNumber: number;
  readonly beforeName: string;
  readonly afterName: string;
  readonly beforeJsonName: string;
  readonly afterJsonName: string;
  readonly beforeSource?: ProtobufNameSourceRef;
  readonly afterSource?: ProtobufNameSourceRef;
  readonly evidenceLevel: 'static_tool';
};

export type ProtobufFieldNameChange =
  | (NameChange & { readonly code: 'source-field-rename'; readonly wireType: string })
  | (NameChange & { readonly code: 'changed-json-name' })
  | (NameChange & {
      readonly code: 'changed-wire-type';
      readonly beforeWireType: string;
      readonly afterWireType: string;
    });

export type ProtobufFieldNameDiagnostic =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message' | 'ambiguous-message';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufFieldNameDeltaResult {
  readonly validatorVersion: typeof PROTOBUF_FIELD_NAME_DELTA_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufFieldNameDiagnostic[];
  readonly changes: readonly ProtobufFieldNameChange[];
}

interface CleanMessage {
  readonly fields: Map<number, ProtobufNameField>;
  readonly incomplete: boolean;
  readonly ambiguous: boolean;
}
interface CleanInventory {
  readonly status: ProtobufNameInventory['status'];
  readonly messages: Map<string, CleanMessage>;
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const MAX_NUMBER = 536870911;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const TYPE_RE =
  /^(?:[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*|map<[A-Za-z0-9_]+,\s*[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*>)$/;
const SOURCE_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sourceRef(value: unknown): ProtobufNameSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!plain(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    file.length < 1 ||
    file.length > 512 ||
    !SOURCE_FILE_RE.test(file) ||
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
    const rawMessage = messages[i];
    if (!plain(rawMessage)) return invalid();
    const { fullName, fields, incomplete } = rawMessage;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      result.has(fullName)
    )
      return invalid();
    total += fields.length;
    if (total > MAX_FIELDS) return invalid();
    const byNumber = new Map<number, ProtobufNameField>();
    let ambiguous = false;
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const rawField = fields[j];
      if (!plain(rawField)) return invalid();
      const { number, name, jsonName, wireType } = rawField;
      if (
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        number > MAX_NUMBER ||
        (number >= 19000 && number <= 19999) ||
        typeof name !== 'string' ||
        !FIELD_NAME_RE.test(name) ||
        typeof jsonName !== 'string' ||
        jsonName.length < 1 ||
        jsonName.length > 128 ||
        [...jsonName].some((character) => character.charCodeAt(0) <= 31) ||
        typeof wireType !== 'string' ||
        wireType.length > 256 ||
        !TYPE_RE.test(wireType)
      )
        return invalid();
      const source = sourceRef(rawField.source);
      const field: ProtobufNameField = {
        number,
        name,
        jsonName,
        wireType,
        ...(source ? { source } : {}),
      };
      if (byNumber.has(number)) ambiguous = true;
      else byNumber.set(number, field);
    }
    result.set(fullName, { fields: byNumber, incomplete: incomplete ?? false, ambiguous });
  }
  return { status, messages: result };
}

/** Caller must authenticate and bind both inventories to intended revisions. */
export function diffProtobufFieldNames(input: {
  readonly before: ProtobufNameInventory;
  readonly after: ProtobufNameInventory;
}): ProtobufFieldNameDeltaResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: ProtobufFieldNameDiagnostic[] = [];
  const changes: ProtobufFieldNameChange[] = [];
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
    for (const [side, msg] of [
      ['before', oldMessage],
      ['after', newMessage],
    ] as const) {
      if (msg.incomplete) {
        inconclusive = true;
        diagnostics.push({
          code: 'incomplete-message',
          fullName,
          side,
          evidenceLevel: 'static_tool',
        });
      }
      if (msg.ambiguous) {
        inconclusive = true;
        diagnostics.push({
          code: 'ambiguous-message',
          fullName,
          side,
          evidenceLevel: 'static_tool',
        });
      }
    }
    if (
      before.status !== 'complete' ||
      after.status !== 'complete' ||
      oldMessage.incomplete ||
      newMessage.incomplete ||
      oldMessage.ambiguous ||
      newMessage.ambiguous
    )
      continue;
    for (const number of [...oldMessage.fields.keys()]
      .filter((n) => newMessage.fields.has(n))
      .sort((a, b) => a - b)) {
      const oldField = oldMessage.fields.get(number)!;
      const newField = newMessage.fields.get(number)!;
      const base = {
        fullName,
        fieldNumber: number,
        beforeName: oldField.name,
        afterName: newField.name,
        beforeJsonName: oldField.jsonName,
        afterJsonName: newField.jsonName,
        ...(oldField.source ? { beforeSource: oldField.source } : {}),
        ...(newField.source ? { afterSource: newField.source } : {}),
        evidenceLevel: 'static_tool' as const,
      };
      if (oldField.name !== newField.name)
        changes.push({ ...base, code: 'source-field-rename', wireType: oldField.wireType });
      if (oldField.jsonName !== newField.jsonName)
        changes.push({ ...base, code: 'changed-json-name' });
      if (oldField.wireType !== newField.wireType)
        changes.push({
          ...base,
          code: 'changed-wire-type',
          beforeWireType: oldField.wireType,
          afterWireType: newField.wireType,
        });
    }
  }
  return {
    validatorVersion: PROTOBUF_FIELD_NAME_DELTA_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
    changes,
  };
}

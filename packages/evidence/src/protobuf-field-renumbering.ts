/** Reconciles caller-normalized protobuf fields by retained name; no files or tools are run. */
export const PROTOBUF_FIELD_RENUMBERING_VERSION = '1.0.0';

export type ProtobufRenumberingInventoryStatus = 'complete' | 'incomplete' | 'unknown';

export interface ProtobufRenumberingSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ProtobufRenumberingField {
  readonly number: number;
  readonly name: string;
  readonly type: string;
  readonly source?: ProtobufRenumberingSourceRef;
}

export interface ProtobufRenumberingMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufRenumberingField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufRenumberingSourceRef;
}

export interface ProtobufRenumberingInventory {
  readonly status: ProtobufRenumberingInventoryStatus;
  readonly messages: readonly ProtobufRenumberingMessage[];
}

export interface ProtobufFieldRenumbering {
  readonly kind: 'renumbered' | 'swap';
  readonly fullName: string;
  readonly fieldName: string;
  readonly beforeType: string;
  readonly afterType: string;
  readonly beforeNumber: number;
  readonly afterNumber: number;
  readonly beforeSource?: ProtobufRenumberingSourceRef;
  readonly afterSource?: ProtobufRenumberingSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export type ProtobufFieldRenumberingDiagnostic =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufRenumberingSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufFieldRenumberingResult {
  readonly validatorVersion: typeof PROTOBUF_FIELD_RENUMBERING_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufFieldRenumberingDiagnostic[];
  readonly renumberings: readonly ProtobufFieldRenumbering[];
}

interface CleanMessage {
  readonly fullName: string;
  readonly fieldsByName: Map<string, ProtobufRenumberingField>;
  readonly fieldsByNumber: Map<number, ProtobufRenumberingField>;
  readonly incomplete: boolean;
  readonly source?: ProtobufRenumberingSourceRef;
}

const MAX_MESSAGES = 1000;
const MAX_FIELDS = 10000;
const MAX_FIELD_NUMBER = 536870911;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const FIELD_TYPE_RE =
  /^(?:[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*|map<[A-Za-z0-9_]+,\s*[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*>)$/;
const SOURCE_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function cleanSource(value: unknown): ProtobufRenumberingSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!plain(value)) return invalid();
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

function cleanInventory(raw: unknown): {
  status: ProtobufRenumberingInventoryStatus;
  messages: Map<string, CleanMessage>;
} {
  if (!plain(raw)) return invalid();
  const { status, messages } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) return invalid();

  const cleanMessages = new Map<string, CleanMessage>();
  let totalFields = 0;
  for (let i = 0; i < messages.length; i++) {
    if (!(i in messages)) return invalid();
    const rawMessage = messages[i];
    if (!plain(rawMessage)) return invalid();
    const { fullName, fields, incomplete, source } = rawMessage;
    if (
      typeof fullName !== 'string' ||
      fullName.length === 0 ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      cleanMessages.has(fullName)
    )
      return invalid();
    totalFields += fields.length;
    if (totalFields > MAX_FIELDS) return invalid();

    const fieldsByName = new Map<string, ProtobufRenumberingField>();
    const fieldsByNumber = new Map<number, ProtobufRenumberingField>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const rawField = fields[j];
      if (!plain(rawField)) return invalid();
      const { number, name, type } = rawField;
      if (
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        number > MAX_FIELD_NUMBER ||
        (number >= 19000 && number <= 19999) ||
        typeof name !== 'string' ||
        !FIELD_NAME_RE.test(name) ||
        typeof type !== 'string' ||
        type.length === 0 ||
        type.length > 256 ||
        !FIELD_TYPE_RE.test(type) ||
        fieldsByName.has(name) ||
        fieldsByNumber.has(number)
      )
        return invalid();
      const fieldSource = cleanSource(rawField.source);
      const cleanField = fieldSource
        ? { number, name, type, source: fieldSource }
        : { number, name, type };
      fieldsByName.set(name, cleanField);
      fieldsByNumber.set(number, cleanField);
    }
    const messageSource = cleanSource(source);
    const base = { fullName, fieldsByName, fieldsByNumber, incomplete: incomplete ?? false };
    cleanMessages.set(fullName, messageSource ? { ...base, source: messageSource } : base);
  }
  return { status, messages: cleanMessages };
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufFieldRenumbering(input: {
  readonly before: ProtobufRenumberingInventory;
  readonly after: ProtobufRenumberingInventory;
}): ProtobufFieldRenumberingResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: ProtobufFieldRenumberingDiagnostic[] = [];
  const renumberings: ProtobufFieldRenumbering[] = [];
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

  const retained = [...before.messages.keys()]
    .filter((fullName) => after.messages.has(fullName))
    .sort(compareStrings);
  for (const fullName of retained) {
    const oldMessage = before.messages.get(fullName)!;
    const newMessage = after.messages.get(fullName)!;
    if (oldMessage.incomplete || newMessage.incomplete) inconclusive = true;
    for (const [side, message] of [
      ['before', oldMessage],
      ['after', newMessage],
    ] as const) {
      if (message.incomplete) {
        diagnostics.push({
          code: 'incomplete-message',
          fullName,
          side,
          ...(message.source ? { source: message.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }
    for (const fieldName of [...oldMessage.fieldsByName.keys()].sort(compareStrings)) {
      const oldField = oldMessage.fieldsByName.get(fieldName)!;
      const newField = newMessage.fieldsByName.get(fieldName);
      if (!newField || oldField.number === newField.number) continue;
      const oldSlotRemains = after.messages.get(fullName)!.fieldsByNumber.has(oldField.number);
      const newSlotWasOccupied = oldMessage.fieldsByNumber.has(newField.number);
      const base = {
        fullName,
        fieldName,
        beforeType: oldField.type,
        afterType: newField.type,
        beforeNumber: oldField.number,
        afterNumber: newField.number,
        ...(oldField.source ? { beforeSource: oldField.source } : {}),
        ...(newField.source ? { afterSource: newField.source } : {}),
        evidenceLevel: 'static_tool' as const,
      };
      renumberings.push({
        kind: oldSlotRemains && newSlotWasOccupied ? 'swap' : 'renumbered',
        ...base,
      });
    }
  }

  renumberings.sort(
    (a, b) =>
      compareStrings(a.fullName, b.fullName) ||
      a.beforeNumber - b.beforeNumber ||
      compareStrings(a.fieldName, b.fieldName),
  );
  return {
    validatorVersion: PROTOBUF_FIELD_RENUMBERING_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
    renumberings,
  };
}

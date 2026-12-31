/** Compares caller-normalized protobuf map and explicit-entry representations; no files or tools are run. */
export const PROTOBUF_MAP_ENTRY_CONVERSION_VERSION = '1.0.0';

import { diffProtobufFieldCardinality } from './protobuf-field-cardinality.js';
import type {
  ProtobufCardinalityField,
  ProtobufCardinalityInventory,
  ProtobufCardinalityMessage,
  ProtobufCardinalitySourceRef,
} from './protobuf-field-cardinality.js';
import { diffProtobufMapTypes } from './protobuf-map-types.js';
import type {
  ProtobufMapField,
  ProtobufMapInventory,
  ProtobufMapSourceRef,
  ProtobufMapType,
} from './protobuf-map-types.js';

export type ProtobufMapEntryConversionDirection = 'map-to-repeated-entry' | 'repeated-entry-to-map';
export interface ProtobufMapEntryConversionInventory {
  readonly messages: ProtobufCardinalityInventory;
  readonly maps: ProtobufMapInventory;
}
export type ProtobufMapEntryConversionDiagnostic = {
  readonly code: 'map-entry-representation-changed';
  readonly direction: ProtobufMapEntryConversionDirection;
  readonly fullName: string;
  readonly fieldNumber: number;
  readonly beforeEntryName: string;
  readonly afterEntryName: string;
  readonly beforeSources: readonly ProtobufMapSourceRef[];
  readonly afterSources: readonly ProtobufMapSourceRef[];
  readonly evidenceLevel: 'static_tool';
};
export type ProtobufMapEntryConversionNotice =
  | {
      readonly code: 'message-inventory-incomplete' | 'message-inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'map-inventory-incomplete' | 'map-inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly side: 'before' | 'after';
      readonly fullName: string;
      readonly evidenceLevel: 'static_tool';
    };
export interface ProtobufMapEntryConversionResult {
  readonly validatorVersion: typeof PROTOBUF_MAP_ENTRY_CONVERSION_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly (
    ProtobufMapEntryConversionDiagnostic | ProtobufMapEntryConversionNotice
  )[];
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validate(input: unknown): asserts input is {
  before: ProtobufMapEntryConversionInventory;
  after: ProtobufMapEntryConversionInventory;
} {
  if (!object(input)) return invalid();
  for (const side of ['before', 'after'] as const) {
    const inventory = input[side];
    if (!object(inventory) || !object(inventory.messages) || !object(inventory.maps))
      return invalid();
    diffProtobufFieldCardinality({
      before: inventory.messages as never,
      after: inventory.messages as never,
    });
    diffProtobufMapTypes({ before: inventory.maps as never, after: inventory.maps as never });
  }
}
function typeOf(field: ProtobufCardinalityField): ProtobufMapType | undefined {
  const value = field.type;
  if (
    [
      'double',
      'float',
      'int32',
      'int64',
      'uint32',
      'uint64',
      'sint32',
      'sint64',
      'fixed32',
      'fixed64',
      'sfixed32',
      'sfixed64',
      'bool',
      'string',
      'bytes',
    ].includes(value)
  )
    return { kind: 'scalar', identity: value };
  if (!NAME_RE.test(value)) return undefined;
  return { kind: 'message', identity: value };
}
function sameType(a: ProtobufMapType, b: ProtobufMapType): boolean {
  return a.kind === b.kind && a.identity === b.identity;
}
function sourceList(
  ...sources: (ProtobufMapSourceRef | ProtobufCardinalitySourceRef | undefined)[]
): ProtobufMapSourceRef[] {
  return sources
    .filter((source): source is ProtobufMapSourceRef => source !== undefined)
    .map(({ file, line }) => ({ file, line }));
}
function entryMap(
  map: ProtobufMapField,
  messages: Map<string, ProtobufCardinalityMessage>,
):
  | {
      key: ProtobufCardinalityField;
      value: ProtobufCardinalityField;
      message: ProtobufCardinalityMessage;
    }
  | undefined {
  const message = messages.get(map.entryName);
  if (!message || message.incomplete || message.fields.length !== 2) return undefined;
  const keys = message.fields.filter((field) => field.number === 1 && field.name === 'key');
  const values = message.fields.filter((field) => field.number === 2 && field.name === 'value');
  if (keys.length !== 1 || values.length !== 1) return undefined;
  const key = keys[0]!;
  const value = values[0]!;
  const keyType = typeOf(key);
  const valueType = typeOf(value);
  if (
    key.ambiguous ||
    value.ambiguous ||
    key.mapEntry ||
    value.mapEntry ||
    key.syntheticOptionalOneof ||
    value.syntheticOptionalOneof ||
    key.cardinality !== 'singular' ||
    value.cardinality !== 'singular' ||
    !keyType ||
    !valueType
  )
    return undefined;
  if (
    keyType.kind !== 'scalar' ||
    keyType.identity !== map.keyType ||
    !sameType(valueType, map.valueType)
  )
    return undefined;
  return { key, value, message };
}
function repeatedEntry(
  field: ProtobufCardinalityField,
  messages: Map<string, ProtobufCardinalityMessage>,
): { map: ProtobufMapField; entry: ReturnType<typeof entryMap> } | undefined {
  if (
    field.cardinality !== 'repeated' ||
    field.ambiguous ||
    field.mapEntry ||
    field.syntheticOptionalOneof ||
    !NAME_RE.test(field.type)
  )
    return undefined;
  const target = messages.get(field.type);
  if (!target || target.incomplete) return undefined;
  const keys = target.fields.filter(
    (candidate) => candidate.number === 1 && candidate.name === 'key',
  );
  const values = target.fields.filter(
    (candidate) => candidate.number === 2 && candidate.name === 'value',
  );
  if (keys.length !== 1 || values.length !== 1 || target.fields.length !== 2) return undefined;
  const keyType = typeOf(keys[0]!);
  const valueType = typeOf(values[0]!);
  if (!keyType || keyType.kind !== 'scalar' || !valueType) return undefined;
  const map: ProtobufMapField = {
    fullName: '',
    fieldNumber: 0,
    entryName: target.fullName,
    keyType: keyType.identity,
    valueType,
  };
  return { map, entry: { key: keys[0]!, value: values[0]!, message: target } };
}

/** Caller must bind both message and map inventories to the intended revisions and resolve imports. */
export function diffProtobufMapEntryConversion(input: {
  readonly before: ProtobufMapEntryConversionInventory;
  readonly after: ProtobufMapEntryConversionInventory;
}): ProtobufMapEntryConversionResult {
  validate(input);
  const diagnostics: (ProtobufMapEntryConversionDiagnostic | ProtobufMapEntryConversionNotice)[] =
    [];
  let inconclusive = false;
  const prepared = {} as Record<
    'before' | 'after',
    { messages: Map<string, ProtobufCardinalityMessage>; maps: Map<string, ProtobufMapField> }
  >;
  for (const side of ['before', 'after'] as const) {
    const inv = input[side];
    const messageByName = new Map(
      inv.messages.messages.map((message) => [message.fullName, message]),
    );
    const mapByField = new Map(
      inv.maps.maps.map((map) => [`${map.fullName}\0${map.fieldNumber}`, map]),
    );
    prepared[side] = { messages: messageByName, maps: mapByField };
    for (const [kind, status] of [
      ['message', inv.messages.status],
      ['map', inv.maps.status],
    ] as const) {
      if (status !== 'complete') {
        inconclusive = true;
        diagnostics.push({
          code: `${kind}-inventory-${status}` as
            | 'message-inventory-incomplete'
            | 'message-inventory-unknown'
            | 'map-inventory-incomplete'
            | 'map-inventory-unknown',
          side,
          evidenceLevel: 'static_tool',
        });
      }
    }
    for (const message of inv.messages.messages)
      if (message.incomplete) {
        inconclusive = true;
        diagnostics.push({
          code: 'incomplete-message',
          side,
          fullName: message.fullName,
          evidenceLevel: 'static_tool',
        });
      }
  }
  const allKeys = new Set([...prepared.before.maps.keys(), ...prepared.after.maps.keys()]);
  for (const key of [...allKeys].sort((a, b) => {
    const [am, an] = a.split('\0');
    const [bm, bn] = b.split('\0');
    return cmp(am!, bm!) || Number(an) - Number(bn);
  })) {
    const beforeMap = prepared.before.maps.get(key);
    const afterMap = prepared.after.maps.get(key);
    const [fullName, rawNumber] = key.split('\0');
    const fieldNumber = Number(rawNumber);
    if (beforeMap && !afterMap) {
      const beforeEntry = entryMap(beforeMap, prepared.before.messages);
      const afterField = prepared.after.messages
        .get(fullName!)
        ?.fields.find((field) => field.number === fieldNumber);
      const afterEntry = afterField && repeatedEntry(afterField, prepared.after.messages);
      if (
        beforeEntry &&
        afterEntry &&
        beforeEntry.key.number === afterEntry.entry!.key.number &&
        beforeMap.keyType === afterEntry.map.keyType &&
        sameType(beforeMap.valueType, afterEntry.map.valueType)
      ) {
        diagnostics.push({
          code: 'map-entry-representation-changed',
          direction: 'map-to-repeated-entry',
          fullName: fullName!,
          fieldNumber,
          beforeEntryName: beforeMap.entryName,
          afterEntryName: afterEntry.map.entryName,
          beforeSources: sourceList(
            beforeMap.source,
            beforeEntry.message.source,
            beforeEntry.key.source,
            beforeEntry.value.source,
          ),
          afterSources: sourceList(
            afterField!.source,
            afterEntry.entry!.message.source,
            afterEntry.entry!.key.source,
            afterEntry.entry!.value.source,
          ),
          evidenceLevel: 'static_tool',
        });
      }
    } else if (afterMap && !beforeMap) {
      const afterEntry = entryMap(afterMap, prepared.after.messages);
      const beforeField = prepared.before.messages
        .get(fullName!)
        ?.fields.find((field) => field.number === fieldNumber);
      const beforeEntry = beforeField && repeatedEntry(beforeField, prepared.before.messages);
      if (
        afterEntry &&
        beforeEntry &&
        afterMap.keyType === beforeEntry.map.keyType &&
        sameType(afterMap.valueType, beforeEntry.map.valueType)
      ) {
        diagnostics.push({
          code: 'map-entry-representation-changed',
          direction: 'repeated-entry-to-map',
          fullName: fullName!,
          fieldNumber,
          beforeEntryName: beforeEntry.map.entryName,
          afterEntryName: afterMap.entryName,
          beforeSources: sourceList(
            beforeField!.source,
            beforeEntry.entry!.message.source,
            beforeEntry.entry!.key.source,
            beforeEntry.entry!.value.source,
          ),
          afterSources: sourceList(
            afterMap.source,
            afterEntry.message.source,
            afterEntry.key.source,
            afterEntry.value.source,
          ),
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: PROTOBUF_MAP_ENTRY_CONVERSION_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

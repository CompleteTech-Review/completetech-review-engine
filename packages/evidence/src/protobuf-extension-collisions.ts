import type { ProtobufInventoryStatus, ProtobufSourceRef } from './protobuf-field-delta.js';

export type { ProtobufInventoryStatus, ProtobufSourceRef };

/** Checks caller-normalized protobuf extension inventories; no files or tools are run. */
export const PROTOBUF_EXTENSION_COLLISIONS_VERSION = '1.0.0';

export interface ProtobufExtension {
  readonly fullName: string;
  readonly extendee: string;
  readonly number: number;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufExtensionInventory {
  readonly status: ProtobufInventoryStatus;
  readonly extensions: readonly ProtobufExtension[];
}

export interface ProtobufExtensionCollision {
  readonly code: 'extension-field-number-collision';
  readonly classification: 'new' | 'pre-existing';
  readonly extendee: string;
  readonly number: number;
  readonly extensions: readonly [
    { readonly fullName: string; readonly source?: ProtobufSourceRef },
    { readonly fullName: string; readonly source?: ProtobufSourceRef },
  ];
  readonly evidenceLevel: 'static_tool';
}

export type ProtobufExtensionCollisionDiagnostic =
  | ProtobufExtensionCollision
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-import-inventory';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufExtensionCollisionResult {
  readonly validatorVersion: typeof PROTOBUF_EXTENSION_COLLISIONS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufExtensionCollisionDiagnostic[];
}

const MAX_EXTENSIONS = 10000;
const MAX_FIELD_NUMBER = 536870911;
const RESERVED_RANGE_START = 19000;
const RESERVED_RANGE_END = 19999;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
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
    file.split('/').includes('..') ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1
  )
    return invalid();
  return { file, line };
}

function normalizeInventory(raw: unknown): {
  status: ProtobufInventoryStatus;
  extensions: Map<string, ProtobufExtension>;
} {
  if (!isPlainObject(raw)) return invalid();
  const { status, extensions } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(extensions) || extensions.length > MAX_EXTENSIONS) return invalid();
  const normalized = new Map<string, ProtobufExtension>();
  for (let i = 0; i < extensions.length; i++) {
    if (!(i in extensions)) return invalid();
    const rawExtension = extensions[i];
    if (!isPlainObject(rawExtension)) return invalid();
    const { fullName, extendee, number, source } = rawExtension;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      typeof extendee !== 'string' ||
      extendee.length > 256 ||
      !FULL_NAME_RE.test(extendee) ||
      typeof number !== 'number' ||
      !Number.isSafeInteger(number) ||
      number < 1 ||
      number > MAX_FIELD_NUMBER ||
      (number >= RESERVED_RANGE_START && number <= RESERVED_RANGE_END)
    )
      return invalid();
    const cleanSource = normalizeSource(source);
    const clean: ProtobufExtension = cleanSource
      ? { fullName, extendee, number, source: cleanSource }
      : { fullName, extendee, number };
    const previous = normalized.get(fullName);
    if (previous) {
      if (
        previous.extendee !== clean.extendee ||
        previous.number !== clean.number ||
        JSON.stringify(previous.source) !== JSON.stringify(clean.source)
      )
        return invalid();
      continue;
    }
    normalized.set(fullName, clean);
  }
  return { status, extensions: normalized };
}

const pairKey = (a: string, b: string): string => [a, b].sort(compareStrings).join('\u0000');
const groupKey = (extendee: string, number: number): string => `${extendee}\u0000${number}`;

function collisionPairs(extensions: Map<string, ProtobufExtension>) {
  const groups = new Map<string, ProtobufExtension[]>();
  for (const extension of extensions.values()) {
    const key = groupKey(extension.extendee, extension.number);
    const group = groups.get(key);
    if (group) group.push(extension);
    else groups.set(key, [extension]);
  }
  const pairs = new Map<string, { a: ProtobufExtension; b: ProtobufExtension }>();
  for (const group of groups.values()) {
    group.sort((a, b) => compareStrings(a.fullName, b.fullName));
    for (let i = 0; i < group.length; i++)
      for (let j = i + 1; j < group.length; j++) {
        pairs.set(
          `${groupKey(group[i]!.extendee, group[i]!.number)}\u0000${pairKey(group[i]!.fullName, group[j]!.fullName)}`,
          { a: group[i]!, b: group[j]! },
        );
      }
  }
  return pairs;
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufExtensionCollisions(input: {
  readonly before: ProtobufExtensionInventory;
  readonly after: ProtobufExtensionInventory;
}): ProtobufExtensionCollisionResult {
  if (!isPlainObject(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const diagnostics: ProtobufExtensionCollisionDiagnostic[] = [];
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
      diagnostics.push({ code: 'incomplete-import-inventory', side, evidenceLevel: 'static_tool' });
    }
  }
  if (!inconclusive) {
    const oldPairs = collisionPairs(before.extensions);
    const newPairs = collisionPairs(after.extensions);
    for (const [key, { a, b }] of newPairs) {
      const existing = oldPairs.has(key);
      const first = a.source
        ? { fullName: a.fullName, source: a.source }
        : { fullName: a.fullName };
      const second = b.source
        ? { fullName: b.fullName, source: b.source }
        : { fullName: b.fullName };
      const extensions: ProtobufExtensionCollision['extensions'] = [first, second];
      diagnostics.push({
        code: 'extension-field-number-collision',
        classification: existing ? 'pre-existing' : 'new',
        extendee: a.extendee,
        number: a.number,
        extensions,
        evidenceLevel: 'static_tool',
      });
    }
    diagnostics.sort((a, b) => {
      if (
        a.code !== 'extension-field-number-collision' ||
        b.code !== 'extension-field-number-collision'
      )
        return 0;
      return (
        compareStrings(a.extendee, b.extendee) ||
        a.number - b.number ||
        compareStrings(a.extensions[0].fullName, b.extensions[0].fullName) ||
        compareStrings(a.extensions[1].fullName, b.extensions[1].fullName)
      );
    });
  }
  return {
    validatorVersion: PROTOBUF_EXTENSION_COLLISIONS_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}

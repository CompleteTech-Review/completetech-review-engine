/**
 * Offline comparison of retained protobuf field-pair mutual exclusion across normalized
 * inventories. Describes message structure only; no files, compilers, or sandboxes are run.
 */
import type {
  ProtobufOneofField,
  ProtobufOneofInventory,
  ProtobufOneofMessage,
  ProtobufOneofSourceRef,
} from './protobuf-oneof-membership.js';
import { diffProtobufOneofMembership } from './protobuf-oneof-membership.js';

export const PROTOBUF_ONEOF_SPLIT_MERGE_VERSION = '1.0.0';
export const PROTOBUF_ONEOF_MAX_COMPARED_PAIRS = 10000;

export interface ProtobufOneofPairChange {
  readonly code: 'gained-mutual-exclusion' | 'lost-mutual-exclusion';
  readonly fullName: string;
  readonly fieldNumbers: readonly [number, number];
  readonly beforeSources: readonly ProtobufOneofSourceRef[];
  readonly afterSources: readonly ProtobufOneofSourceRef[];
  readonly evidenceLevel: 'static_tool';
}

export type ProtobufOneofSplitMergeDiagnostic =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufOneofSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unresolved-field';
      readonly fullName: string;
      readonly fieldNumber: number;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufOneofSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufOneofSplitMergeResult {
  readonly validatorVersion: typeof PROTOBUF_ONEOF_SPLIT_MERGE_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly scope: 'message-structure-only';
  readonly diagnostics: readonly ProtobufOneofSplitMergeDiagnostic[];
  readonly changes: readonly ProtobufOneofPairChange[];
}

interface ComparableMessage {
  readonly fullName: string;
  readonly beforeFields: Map<number, ProtobufOneofField>;
  readonly afterFields: Map<number, ProtobufOneofField>;
  readonly beforeGroups: number[][];
  readonly afterGroups: number[][];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function realOneofGroups(message: ProtobufOneofMessage, retained: ReadonlySet<number>): number[][] {
  const members = new Map<string, number[]>();
  for (const field of message.fields) {
    if (
      !retained.has(field.number) ||
      field.oneof === undefined ||
      field.syntheticOptionalOneof ||
      field.unresolved
    )
      continue;
    const group = members.get(field.oneof);
    if (group) group.push(field.number);
    else members.set(field.oneof, [field.number]);
  }
  const result: number[][] = [];
  for (const group of members.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a - b);
    result.push(group);
  }
  return result;
}

function pairCount(groups: readonly (readonly number[])[]): number {
  let count = 0;
  for (const group of groups) {
    count += (group.length * (group.length - 1)) / 2;
  }
  return count;
}

function collectExclusivePairs(
  groups: readonly (readonly number[])[],
): Map<string, [number, number]> {
  const pairs = new Map<string, [number, number]>();
  for (const group of groups) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const first = group[i]!;
        const second = group[j]!;
        pairs.set(`${first}:${second}`, [first, second]);
      }
    }
  }
  return pairs;
}

function sourcesForPair(
  fields: ReadonlyMap<number, ProtobufOneofField>,
  first: number,
  second: number,
): ProtobufOneofSourceRef[] {
  const sources: ProtobufOneofSourceRef[] = [];
  const firstSource = fields.get(first)?.source;
  const secondSource = fields.get(second)?.source;
  if (firstSource) sources.push(firstSource);
  if (secondSource) sources.push(secondSource);
  return sources;
}

/**
 * Compares retained field pairs for gained or lost real oneof mutual exclusion.
 * Caller must authenticate and bind both normalized inventories to the intended revisions.
 */
export function diffProtobufOneofSplitMerge(input: {
  readonly before: ProtobufOneofInventory;
  readonly after: ProtobufOneofInventory;
}): ProtobufOneofSplitMergeResult {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid normalized input');
  }
  // Reuse the membership comparator to enforce identical inventory, field, and source validation.
  diffProtobufOneofMembership({ before: input.before, after: input.after });

  const diagnostics: ProtobufOneofSplitMergeDiagnostic[] = [];
  let inconclusive = false;
  for (const [side, inventory] of [
    ['before', input.before],
    ['after', input.after],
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

  const beforeMessages = new Map(
    input.before.messages.map((message) => [message.fullName, message]),
  );
  const afterMessages = new Map(input.after.messages.map((message) => [message.fullName, message]));
  const comparable: ComparableMessage[] = [];
  let totalCandidatePairs = 0;

  for (const fullName of [...beforeMessages.keys()]
    .filter((name) => afterMessages.has(name))
    .sort(cmp)) {
    const before = beforeMessages.get(fullName)!;
    const after = afterMessages.get(fullName)!;
    let messageInconclusive = false;

    for (const [side, message] of [
      ['before', before],
      ['after', after],
    ] as const) {
      if (message.incomplete) {
        inconclusive = true;
        messageInconclusive = true;
        diagnostics.push({
          code: 'incomplete-message',
          fullName,
          side,
          ...(message.source ? { source: message.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
      for (const field of [...message.fields].sort((a, b) => a.number - b.number)) {
        if (field.unresolved) {
          inconclusive = true;
          messageInconclusive = true;
          diagnostics.push({
            code: 'unresolved-field',
            fullName,
            fieldNumber: field.number,
            side,
            ...(field.source ? { source: field.source } : {}),
            evidenceLevel: 'static_tool',
          });
        }
      }
    }

    if (
      input.before.status !== 'complete' ||
      input.after.status !== 'complete' ||
      messageInconclusive
    )
      continue;

    const beforeFields = new Map(before.fields.map((field) => [field.number, field]));
    const afterFields = new Map(after.fields.map((field) => [field.number, field]));
    const retained = new Set<number>();
    for (const number of beforeFields.keys()) {
      if (afterFields.has(number)) retained.add(number);
    }

    const beforeGroups = realOneofGroups(before, retained);
    const afterGroups = realOneofGroups(after, retained);
    totalCandidatePairs += pairCount(beforeGroups) + pairCount(afterGroups);
    if (totalCandidatePairs > PROTOBUF_ONEOF_MAX_COMPARED_PAIRS) {
      throw new Error('compared pair limit exceeded');
    }

    comparable.push({ fullName, beforeFields, afterFields, beforeGroups, afterGroups });
  }

  const changes: ProtobufOneofPairChange[] = [];
  for (const item of comparable) {
    const beforePairs = collectExclusivePairs(item.beforeGroups);
    const afterPairs = collectExclusivePairs(item.afterGroups);
    const messageChanges: ProtobufOneofPairChange[] = [];

    for (const [key, [first, second]] of beforePairs) {
      if (afterPairs.has(key)) continue;
      messageChanges.push({
        code: 'lost-mutual-exclusion',
        fullName: item.fullName,
        fieldNumbers: [first, second],
        beforeSources: sourcesForPair(item.beforeFields, first, second),
        afterSources: sourcesForPair(item.afterFields, first, second),
        evidenceLevel: 'static_tool',
      });
    }

    for (const [key, [first, second]] of afterPairs) {
      if (beforePairs.has(key)) continue;
      messageChanges.push({
        code: 'gained-mutual-exclusion',
        fullName: item.fullName,
        fieldNumbers: [first, second],
        beforeSources: sourcesForPair(item.beforeFields, first, second),
        afterSources: sourcesForPair(item.afterFields, first, second),
        evidenceLevel: 'static_tool',
      });
    }

    messageChanges.sort(
      (a, b) => a.fieldNumbers[0] - b.fieldNumbers[0] || a.fieldNumbers[1] - b.fieldNumbers[1],
    );
    changes.push(...messageChanges);
  }

  return {
    validatorVersion: PROTOBUF_ONEOF_SPLIT_MERGE_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    scope: 'message-structure-only',
    diagnostics,
    changes,
  };
}

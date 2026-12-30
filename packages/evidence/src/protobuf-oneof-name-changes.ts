/** Offline comparison of explicit protobuf oneof names; no files or tools are run. */
import type {
  ProtobufOneofInventory,
  ProtobufOneofMessage,
  ProtobufOneofSourceRef,
} from './protobuf-oneof-membership.js';
import { diffProtobufOneofMembership } from './protobuf-oneof-membership.js';

export const PROTOBUF_ONEOF_NAME_CHANGES_VERSION = '1.0.0';

export interface ProtobufOneofNameObservation {
  readonly code: 'renamed-oneof';
  readonly fullName: string;
  readonly beforeName: string;
  readonly afterName: string;
  readonly fieldNumbers: readonly number[];
  readonly beforeSources: readonly ProtobufOneofSourceRef[];
  readonly afterSources: readonly ProtobufOneofSourceRef[];
  readonly evidenceLevel: 'static_tool';
}

export type ProtobufOneofNameDiagnostic =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message' | 'unresolved-membership';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufOneofNameChangesResult {
  readonly validatorVersion: typeof PROTOBUF_ONEOF_NAME_CHANGES_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufOneofNameDiagnostic[];
  readonly observations: readonly ProtobufOneofNameObservation[];
}

interface Group {
  readonly name: string;
  readonly fields: readonly ProtobufOneofMessage['fields'][number][];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function groups(message: ProtobufOneofMessage): Map<string, Group> {
  const members = new Map<string, ProtobufOneofMessage['fields'][number][]>();
  for (const field of message.fields) {
    if (field.oneof === undefined || field.syntheticOptionalOneof || field.unresolved) continue;
    const group = members.get(field.oneof) ?? [];
    group.push(field);
    members.set(field.oneof, group);
  }
  const result = new Map<string, Group>();
  for (const [name, fields] of members) {
    fields.sort((a, b) => a.number - b.number);
    result.set(fields.map((field) => field.number).join(','), { name, fields });
  }
  return result;
}

/** Caller must authenticate and bind both normalized inventories to intended revisions. */
export function diffProtobufOneofNames(input: {
  readonly before: ProtobufOneofInventory;
  readonly after: ProtobufOneofInventory;
}): ProtobufOneofNameChangesResult {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  // Reuse the membership inventory validator so this comparator accepts the same normalized shape.
  diffProtobufOneofMembership({ before: input.before, after: input.after });
  const diagnostics: ProtobufOneofNameDiagnostic[] = [];
  const observations: ProtobufOneofNameObservation[] = [];
  let inconclusive = false;
  for (const [side, inventory] of [
    ['before', input.before],
    ['after', input.after],
  ] as const) {
    if (!inventory || !['complete', 'incomplete', 'unknown'].includes(inventory.status))
      throw new Error('invalid normalized input');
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
  for (const fullName of [...beforeMessages.keys()]
    .filter((name) => afterMessages.has(name))
    .sort(cmp)) {
    const before = beforeMessages.get(fullName)!;
    const after = afterMessages.get(fullName)!;
    for (const [side, message] of [
      ['before', before],
      ['after', after],
    ] as const) {
      if (message.incomplete) {
        inconclusive = true;
        diagnostics.push({
          code: 'incomplete-message',
          fullName,
          side,
          evidenceLevel: 'static_tool',
        });
      }
      if (message.fields.some((field) => field.unresolved)) {
        inconclusive = true;
        diagnostics.push({
          code: 'unresolved-membership',
          fullName,
          side,
          evidenceLevel: 'static_tool',
        });
      }
    }
    if (
      input.before.status !== 'complete' ||
      input.after.status !== 'complete' ||
      before.incomplete ||
      after.incomplete ||
      before.fields.some((field) => field.unresolved) ||
      after.fields.some((field) => field.unresolved)
    )
      continue;
    const oldGroups = groups(before);
    const newGroups = groups(after);
    for (const [key, oldGroup] of oldGroups) {
      const newGroup = newGroups.get(key);
      if (!newGroup || oldGroup.name === newGroup.name) continue;
      const identitiesRetained = oldGroup.fields.every((oldField, index) => {
        const newField = newGroup.fields[index];
        return (
          newField !== undefined &&
          oldField.name === newField.name &&
          oldField.type === newField.type
        );
      });
      if (!identitiesRetained) continue;
      observations.push({
        code: 'renamed-oneof',
        fullName,
        beforeName: oldGroup.name,
        afterName: newGroup.name,
        fieldNumbers: oldGroup.fields.map((field) => field.number),
        beforeSources: oldGroup.fields.flatMap((field) => (field.source ? [field.source] : [])),
        afterSources: newGroup.fields.flatMap((field) => (field.source ? [field.source] : [])),
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: PROTOBUF_ONEOF_NAME_CHANGES_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
    observations,
  };
}

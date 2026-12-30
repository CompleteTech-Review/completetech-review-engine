/** Compares caller-normalized ICU plural offsets without parsing or executing messages. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_PLURAL_OFFSET_PARITY_VERSION = '1.0.0';

export const ICU_PLURAL_OFFSET_LIMITS = {
  maxMessagesPerInventory: FORMATJS_PARITY_LIMITS.maxMessagesPerInventory,
  maxRequiredMessageIds: FORMATJS_PARITY_LIMITS.maxRequiredMessageIds,
  maxMessageIdLength: FORMATJS_PARITY_LIMITS.maxMessageIdLength,
  maxLocaleLength: FORMATJS_PARITY_LIMITS.maxLocaleLength,
  maxFilePathLength: FORMATJS_PARITY_LIMITS.maxFilePathLength,
  maxReasonLength: FORMATJS_PARITY_LIMITS.maxReasonLength,
  maxArgumentNameLength: FORMATJS_PARITY_LIMITS.maxArgumentNameLength,
  maxSelectorLength: FORMATJS_PARITY_LIMITS.maxSelectorLength,
  maxArgumentsPerNode: FORMATJS_PARITY_LIMITS.maxArgumentsPerNode,
  maxBranchesPerArgument: FORMATJS_PARITY_LIMITS.maxBranchesPerArgument,
  maxNestingDepth: FORMATJS_PARITY_LIMITS.maxNestingDepth,
  maxNodesPerInventory: FORMATJS_PARITY_LIMITS.maxNodesPerInventory,
  maxTotalCharacters: FORMATJS_PARITY_LIMITS.maxTotalCharacters,
  maxDiagnostics: FORMATJS_PARITY_LIMITS.maxDiagnostics,
} as const;

export interface IcuPluralOffsetBranch {
  readonly selector: string;
  readonly arguments: readonly IcuPluralOffsetArgument[];
}

export interface IcuPluralOffsetArgument {
  readonly name: string;
  readonly kind: string;
  /** Parsed numeric ICU offset. Omission is normalized to zero for plural arguments. */
  readonly offset?: number;
  readonly branches?: readonly IcuPluralOffsetBranch[];
}

export type IcuPluralOffsetObservationStatus = 'parsed' | 'unavailable' | 'unsupported';

export interface IcuPluralOffsetMessage {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: IcuPluralOffsetObservationStatus;
  readonly arguments?: readonly IcuPluralOffsetArgument[];
  readonly reason?: string;
}

export interface IcuPluralOffsetParityInput {
  readonly targetLocale: string;
  readonly source: readonly IcuPluralOffsetMessage[];
  readonly target: readonly IcuPluralOffsetMessage[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type IcuPluralOffsetDiagnosticCode =
  | 'offset-changed'
  | 'missing-counterpart'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message';

export interface IcuPluralOffsetDiagnostic {
  readonly code: IcuPluralOffsetDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly path?: readonly string[];
  readonly sourceOffset?: number;
  readonly targetOffset?: number;
  readonly reason?: string;
}

export interface IcuPluralOffsetParityResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuPluralOffsetDiagnostic[];
}

interface NormalizedPlural {
  readonly name: string;
  readonly path: readonly string[];
  readonly offset: number;
}

interface NormalizedMessage {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: IcuPluralOffsetObservationStatus;
  readonly reason?: string;
  readonly unsupportedReason?: string;
  readonly plurals: ReadonlyMap<string, readonly NormalizedPlural[]>;
}

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let index = 0; index < value.length; index++)
    if (!Object.hasOwn(value, index)) throw new Error('invalid input');
}

function string(value: unknown, limit: number, nonempty = true): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > limit) throw new Error('resource limit');
  if (nonempty ? !value.trim() : !value) throw new Error('invalid input');
  return value;
}

function location(value: unknown, seen: Set<object>): FormatJsSourceLocation {
  if (!plain(value) || seen.has(value)) throw new Error('invalid input');
  seen.add(value);
  const file = string(value.file, ICU_PLURAL_OFFSET_LIMITS.maxFilePathLength);
  if (!Number.isSafeInteger(value.line) || (value.line as number) < 1)
    throw new Error('invalid input');
  if (
    value.column !== undefined &&
    (!Number.isSafeInteger(value.column) || (value.column as number) < 1)
  ) {
    throw new Error('invalid input');
  }
  return value.column === undefined
    ? { file, line: value.line as number }
    : { file, line: value.line as number, column: value.column as number };
}

function inventory(rawItems: unknown, seen: Set<object>): Map<string, NormalizedMessage> {
  dense(rawItems);
  if (rawItems.length > ICU_PLURAL_OFFSET_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  let nodes = 0;
  let chars = 0;
  const countNode = () => {
    if (++nodes > ICU_PLURAL_OFFSET_LIMITS.maxNodesPerInventory) throw new Error('resource limit');
  };
  const countText = (text: string) => {
    chars += text.length;
    if (chars > ICU_PLURAL_OFFSET_LIMITS.maxTotalCharacters) throw new Error('resource limit');
  };
  const result = new Map<string, NormalizedMessage>();
  for (const raw of rawItems) {
    countNode();
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    const id = string(raw.id, ICU_PLURAL_OFFSET_LIMITS.maxMessageIdLength, false);
    countText(id);
    if (result.has(id)) throw new Error('duplicate message id');
    const loc = location(raw.location, seen);
    countText(loc.file);
    if (raw.status !== 'parsed' && raw.status !== 'unavailable' && raw.status !== 'unsupported')
      throw new Error('invalid input');
    const status = raw.status;
    const reason =
      raw.reason === undefined
        ? undefined
        : string(raw.reason, ICU_PLURAL_OFFSET_LIMITS.maxReasonLength, false);
    if (reason !== undefined) countText(reason);
    const plurals = new Map<string, NormalizedPlural[]>();
    let unsupportedReason: string | undefined;
    if (status === 'parsed') {
      const walk = (args: unknown, parent: readonly string[], depth: number): void => {
        if (depth > ICU_PLURAL_OFFSET_LIMITS.maxNestingDepth) throw new Error('resource limit');
        dense(args);
        if (args.length > ICU_PLURAL_OFFSET_LIMITS.maxArgumentsPerNode)
          throw new Error('resource limit');
        for (const item of args) {
          countNode();
          if (!plain(item) || seen.has(item)) throw new Error('invalid input');
          seen.add(item);
          const name = string(item.name, ICU_PLURAL_OFFSET_LIMITS.maxArgumentNameLength, false);
          const kind = string(item.kind, ICU_PLURAL_OFFSET_LIMITS.maxArgumentNameLength, false);
          countText(name);
          countText(kind);
          const path = [...parent, name];
          if (kind === 'plural' || kind === 'selectordinal') {
            const offset = item.offset === undefined ? 0 : item.offset;
            if (
              typeof offset !== 'number' ||
              !Number.isFinite(offset) ||
              offset < 0 ||
              !Number.isSafeInteger(offset)
            )
              throw new Error('invalid input');
            const key = JSON.stringify(path);
            const occurrences = plurals.get(key) ?? [];
            occurrences.push({ name, path, offset });
            plurals.set(key, occurrences);
            if (item.branches === undefined) unsupportedReason ??= 'missing-branches';
          } else if (item.offset !== undefined) {
            throw new Error('invalid input');
          }
          if (item.branches !== undefined) {
            dense(item.branches);
            if (item.branches.length > ICU_PLURAL_OFFSET_LIMITS.maxBranchesPerArgument)
              throw new Error('resource limit');
            if (!['plural', 'select', 'selectordinal'].includes(kind) && item.branches.length > 0)
              unsupportedReason ??= 'unexpected-branches';
            for (const rawBranch of item.branches) {
              countNode();
              if (!plain(rawBranch) || seen.has(rawBranch)) throw new Error('invalid input');
              seen.add(rawBranch);
              const selector = string(
                rawBranch.selector,
                ICU_PLURAL_OFFSET_LIMITS.maxSelectorLength,
                false,
              );
              countText(selector);
              walk(rawBranch.arguments, [...path, selector], depth + 1);
            }
          }
        }
      };
      walk(raw.arguments, [], 0);
    } else if (raw.arguments !== undefined) throw new Error('invalid input');
    result.set(id, {
      id,
      location: loc,
      status,
      ...(reason === undefined ? {} : { reason }),
      ...(unsupportedReason === undefined ? {} : { unsupportedReason }),
      plurals,
    });
  }
  return result;
}

export function compareIcuPluralOffsets(
  input: IcuPluralOffsetParityInput,
): IcuPluralOffsetParityResult {
  if (
    !plain(input) ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean'
  )
    throw new Error('invalid input');
  const targetLocale = string(input.targetLocale, ICU_PLURAL_OFFSET_LIMITS.maxLocaleLength);
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_PLURAL_OFFSET_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const ids = new Set<string>();
  let chars = 0;
  for (const raw of input.requiredMessageIds) {
    const id = string(raw, ICU_PLURAL_OFFSET_LIMITS.maxMessageIdLength, false);
    chars += id.length;
    if (chars > ICU_PLURAL_OFFSET_LIMITS.maxTotalCharacters) throw new Error('resource limit');
    ids.add(id);
  }
  const seen = new Set<object>();
  const source = inventory(input.source, seen);
  const target = inventory(input.target, seen);
  const diagnostics: IcuPluralOffsetDiagnostic[] = [];
  const append = (item: IcuPluralOffsetDiagnostic) => {
    if (diagnostics.length >= ICU_PLURAL_OFFSET_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(item);
  };
  for (const id of [...ids].sort()) {
    const left = source.get(id);
    const right = target.get(id);
    if (!left || !right) {
      append({
        code: !left
          ? input.sourceComplete
            ? 'missing-source-message'
            : 'unknown-message'
          : input.targetComplete
            ? 'missing-message'
            : 'unknown-message',
        messageId: id,
        ...(left ? { sourceLocation: left.location } : {}),
        ...(right ? { targetLocation: right.location } : {}),
      });
      continue;
    }
    const sourceBad = left.status !== 'parsed' || left.unsupportedReason !== undefined;
    const targetBad = right.status !== 'parsed' || right.unsupportedReason !== undefined;
    if (sourceBad || targetBad) {
      const unavailableReason =
        left.status === 'unavailable'
          ? left.reason
          : right.status === 'unavailable'
            ? right.reason
            : undefined;
      if (left.status === 'unavailable' || right.status === 'unavailable')
        append({
          code: 'syntax-unavailable',
          messageId: id,
          sourceLocation: left.location,
          targetLocation: right.location,
          ...(unavailableReason === undefined ? {} : { reason: unavailableReason }),
        });
      const unsupportedReason =
        left.unsupportedReason ??
        right.unsupportedReason ??
        (left.status === 'unsupported'
          ? left.reason
          : right.status === 'unsupported'
            ? right.reason
            : undefined);
      if (
        left.status === 'unsupported' ||
        right.status === 'unsupported' ||
        left.unsupportedReason ||
        right.unsupportedReason
      )
        append({
          code: 'unsupported-syntax',
          messageId: id,
          sourceLocation: left.location,
          targetLocation: right.location,
          ...(unsupportedReason === undefined ? {} : { reason: unsupportedReason }),
        });
      continue;
    }
    const keys = new Set([...left.plurals.keys(), ...right.plurals.keys()]);
    for (const key of [...keys].sort()) {
      const sourceOccurrences = left.plurals.get(key) ?? [];
      const targetOccurrences = right.plurals.get(key) ?? [];
      for (
        let index = 0;
        index < Math.max(sourceOccurrences.length, targetOccurrences.length);
        index++
      ) {
        const a = sourceOccurrences[index];
        const b = targetOccurrences[index];
        const matched = a ?? b!;
        const fields = {
          messageId: id,
          sourceLocation: left.location,
          targetLocation: right.location,
          argument: matched.name,
          path: matched.path,
        };
        if (!a || !b) append({ code: 'missing-counterpart', ...fields });
        else if (a.offset !== b.offset)
          append({
            code: 'offset-changed',
            ...fields,
            sourceOffset: a.offset,
            targetOffset: b.offset,
          });
      }
    }
  }
  return {
    targetLocale,
    validatorVersion: ICU_PLURAL_OFFSET_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}

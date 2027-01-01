/** Offline comparison of explicit hour cycle changes in normalized ICU time skeletons. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsObservationStatus,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';
import type {
  IcuFormatStyleArgument,
  IcuFormatStyleBranch,
  IcuFormatStyleMetadata,
  IcuFormatStyleObservation,
} from './icu-format-style-parity.js';

export const ICU_HOUR_CYCLE_PRESERVATION_VERSION = '1.0.0';

export const ICU_HOUR_CYCLE_PRESERVATION_LIMITS = {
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
  maxDistinctArgumentsPerMessage: FORMATJS_PARITY_LIMITS.maxDistinctArgumentsPerMessage,
  maxTotalCharacters: FORMATJS_PARITY_LIMITS.maxTotalCharacters,
  maxDiagnostics: FORMATJS_PARITY_LIMITS.maxDiagnostics,
} as const;

export type IcuHourCycle = 'h11' | 'h12' | 'h23' | 'h24';

export type IcuHourCycleMetadata = IcuFormatStyleMetadata;
export type IcuHourCycleArgument = IcuFormatStyleArgument;
export type IcuHourCycleBranch = IcuFormatStyleBranch;
export type IcuHourCycleObservation = IcuFormatStyleObservation;

export interface IcuHourCyclePreservationInput {
  readonly targetLocale: string;
  readonly source: readonly IcuHourCycleObservation[];
  readonly target: readonly IcuHourCycleObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type IcuHourCycleDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'hour-cycle-changed'
  | 'hour-cycle-unresolved';

export interface IcuHourCycleDiagnostic {
  readonly code: IcuHourCycleDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly path?: readonly string[];
  readonly sourceHourCycle?: IcuHourCycle;
  readonly targetHourCycle?: IcuHourCycle;
  readonly sourceSkeleton?: string;
  readonly targetSkeleton?: string;
  readonly reason?: string;
}

export interface IcuHourCyclePreservationResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuHourCycleDiagnostic[];
}

type CycleClassification =
  | { readonly kind: 'explicit'; readonly cycle: IcuHourCycle; readonly skeleton: string }
  | {
      readonly kind: 'none';
      readonly reason: 'missing-hour-symbol' | 'style-only-formatting' | 'default-formatting';
      readonly skeleton?: string;
    }
  | {
      readonly kind: 'unresolved';
      readonly reason:
        | 'locale-preferred-hour-symbol'
        | 'contradictory-hour-symbols'
        | 'malformed-skeleton'
        | 'format-metadata-unavailable';
      readonly skeleton?: string;
    };

interface RetainedTimeArgument {
  readonly key: string;
  readonly name: string;
  readonly path: readonly string[];
  readonly classification: CycleClassification;
}

interface NormalizedObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly reason?: string;
  readonly unsupportedReason?: string;
  readonly times: Map<string, RetainedTimeArgument[]>;
}

const BRANCHING_KINDS = new Set<string>(['plural', 'select', 'selectordinal']);
const SUPPORTED_KINDS = new Set<string>(['argument', 'number', 'date', 'time', ...BRANCHING_KINDS]);

const EXPLICIT_HOUR_SYMBOLS: Readonly<Record<string, IcuHourCycle>> = {
  K: 'h11',
  h: 'h12',
  H: 'h23',
  k: 'h24',
};
const LOCALE_PREFERRED_HOUR_SYMBOLS = new Set<string>(['j', 'J', 'C']);
const ALLOWED_SKELETON_PUNCTUATION = new Set<string>([' ', ':', '.', ',', '-', '/', '_']);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pathKey = (name: string, path: readonly string[]) => JSON.stringify([name, path]);

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function normalizeSkeleton(raw: string): string {
  return raw
    .trim()
    .replace(/^::\s*/, '')
    .replace(/\s+/g, ' ');
}

function classifySkeleton(skeleton: string): CycleClassification {
  if (!skeleton) {
    return { kind: 'unresolved', reason: 'malformed-skeleton', skeleton };
  }
  const explicitCycles = new Set<IcuHourCycle>();
  let hasLocalePreferred = false;
  let sawToken = false;

  for (let i = 0; i < skeleton.length; i++) {
    const ch = skeleton[i]!;
    if (ch === "'") {
      if (skeleton[i + 1] === "'") {
        sawToken = true;
        i++;
        continue;
      }
      const end = skeleton.indexOf("'", i + 1);
      if (end < 0) {
        return { kind: 'unresolved', reason: 'malformed-skeleton', skeleton };
      }
      sawToken = true;
      i = end;
      continue;
    }

    const code = ch.charCodeAt(0);
    if (isAsciiLetter(code)) {
      sawToken = true;
      const explicit = EXPLICIT_HOUR_SYMBOLS[ch];
      if (explicit) explicitCycles.add(explicit);
      else if (LOCALE_PREFERRED_HOUR_SYMBOLS.has(ch)) hasLocalePreferred = true;
      continue;
    }
    if (isAsciiDigit(code) || ALLOWED_SKELETON_PUNCTUATION.has(ch)) {
      continue;
    }
    return { kind: 'unresolved', reason: 'malformed-skeleton', skeleton };
  }

  if (!sawToken) {
    return { kind: 'unresolved', reason: 'malformed-skeleton', skeleton };
  }
  if (hasLocalePreferred && explicitCycles.size > 0) {
    return { kind: 'unresolved', reason: 'contradictory-hour-symbols', skeleton };
  }
  if (hasLocalePreferred) {
    return { kind: 'unresolved', reason: 'locale-preferred-hour-symbol', skeleton };
  }
  if (explicitCycles.size > 1) {
    return { kind: 'unresolved', reason: 'contradictory-hour-symbols', skeleton };
  }
  if (explicitCycles.size === 1) {
    return { kind: 'explicit', cycle: [...explicitCycles][0]!, skeleton };
  }
  return { kind: 'none', reason: 'missing-hour-symbol', skeleton };
}

function retainTime(times: Map<string, RetainedTimeArgument[]>, entry: RetainedTimeArgument): void {
  const group = times.get(entry.key);
  if (group) group.push(entry);
  else times.set(entry.key, [entry]);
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
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function str(value: unknown, max: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max)
    throw new Error(typeof value === 'string' ? 'resource limit' : 'invalid input');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

function location(value: unknown, seen: Set<object>): FormatJsSourceLocation {
  if (!plain(value) || seen.has(value)) throw new Error('invalid input');
  seen.add(value);
  const file = str(value.file, ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxFilePathLength);
  if (!Number.isSafeInteger(value.line) || (value.line as number) < 1)
    throw new Error('invalid input');
  if (
    value.column !== undefined &&
    (!Number.isSafeInteger(value.column) || (value.column as number) < 1)
  )
    throw new Error('invalid input');
  return value.column === undefined
    ? { file, line: value.line as number }
    : { file, line: value.line as number, column: value.column as number };
}

function normalizeInventory(items: unknown, seen: Set<object>): Map<string, NormalizedObservation> {
  dense(items);
  if (items.length > ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  let nodes = 0;
  let chars = 0;
  const count = () => {
    if (++nodes > ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxNodesPerInventory)
      throw new Error('resource limit');
  };
  const countText = (s: string) => {
    chars += s.length;
    if (chars > ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  const result = new Map<string, NormalizedObservation>();
  for (const raw of items) {
    count();
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    const id = str(raw.id, ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxMessageIdLength, true);
    countText(id);
    if (result.has(id)) throw new Error('duplicate message id');
    const loc = location(raw.location, seen);
    countText(loc.file);
    const status = raw.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported')
      throw new Error('invalid input');
    let reason: string | undefined;
    if (raw.reason !== undefined) {
      reason = str(raw.reason, ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxReasonLength, true);
      countText(reason);
    }
    let unsupportedReason: string | undefined;
    const times = new Map<string, RetainedTimeArgument[]>();
    if (status === 'parsed') {
      const walk = (args: unknown, path: readonly string[], depth: number): void => {
        dense(args);
        if (depth > ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxNestingDepth)
          throw new Error('resource limit');
        if (args.length > ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxArgumentsPerNode)
          throw new Error('resource limit');
        for (const item of args) {
          count();
          if (!plain(item) || seen.has(item)) throw new Error('invalid input');
          seen.add(item);
          const name = str(
            item.name,
            ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxArgumentNameLength,
            true,
          );
          const kind = str(
            item.kind,
            ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxArgumentNameLength,
            true,
          );
          countText(name);
          countText(kind);
          if (!SUPPORTED_KINDS.has(kind)) unsupportedReason ??= 'unsupported-argument-kind';
          if (item.formatting !== undefined) {
            if (
              (kind !== 'number' && kind !== 'date' && kind !== 'time') ||
              !plain(item.formatting) ||
              seen.has(item.formatting)
            )
              throw new Error('invalid input');
            seen.add(item.formatting);
            if (item.formatting.status === 'unavailable') {
              if (item.formatting.reason !== undefined)
                countText(
                  str(
                    item.formatting.reason,
                    ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxReasonLength,
                    true,
                  ),
                );
              if (kind === 'time') {
                const key = pathKey(name, path);
                retainTime(times, {
                  key,
                  name,
                  path: [...path],
                  classification: { kind: 'unresolved', reason: 'format-metadata-unavailable' },
                });
              }
            } else if (item.formatting.status === 'available') {
              const style =
                item.formatting.style === undefined
                  ? undefined
                  : str(
                      item.formatting.style,
                      ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxSelectorLength,
                      true,
                    )
                      .trim()
                      .replace(/\s+/g, ' ');
              const skeleton =
                item.formatting.skeleton === undefined
                  ? undefined
                  : normalizeSkeleton(
                      str(
                        item.formatting.skeleton,
                        ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxSelectorLength,
                        true,
                      ),
                    );
              if (style !== undefined) countText(style);
              if (skeleton !== undefined) countText(skeleton);
              if (style === undefined && skeleton === undefined) throw new Error('invalid input');
              if (kind === 'time') {
                const key = pathKey(name, path);
                const classification: CycleClassification =
                  skeleton !== undefined
                    ? classifySkeleton(skeleton)
                    : { kind: 'none', reason: 'style-only-formatting' };
                retainTime(times, { key, name, path: [...path], classification });
              }
            } else throw new Error('invalid input');
          } else if (kind === 'time') {
            const key = pathKey(name, path);
            retainTime(times, {
              key,
              name,
              path: [...path],
              classification: { kind: 'none', reason: 'default-formatting' },
            });
          }
          if (item.branches !== undefined) {
            dense(item.branches);
            if (item.branches.length > ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxBranchesPerArgument)
              throw new Error('resource limit');
            if (!BRANCHING_KINDS.has(kind) && item.branches.length > 0)
              unsupportedReason ??= 'unexpected-branches';
            for (const branch of item.branches) {
              count();
              if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);
              const selector = str(
                branch.selector,
                ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxSelectorLength,
                true,
              );
              countText(selector);
              walk(branch.arguments, [...path, name, selector], depth + 1);
            }
          }
        }
      };
      walk(raw.arguments, [], 0);
    }
    result.set(id, {
      id,
      location: loc,
      status,
      ...(reason !== undefined ? { reason } : {}),
      ...(unsupportedReason ? { unsupportedReason } : {}),
      times,
    });
  }
  return result;
}

function classificationKey(c: CycleClassification): string {
  if (c.kind === 'explicit') return `explicit:${c.cycle}`;
  if (c.kind === 'none') return `none:${c.reason}`;
  return `unresolved:${c.reason}`;
}

/**
 * Compares explicit hour cycles (K=h11, h=h12, H=h23, k=h24) for retained time
 * arguments at identical branch paths in required messages.
 */
export function compareIcuHourCyclePreservation(
  input: IcuHourCyclePreservationInput,
): IcuHourCyclePreservationResult {
  if (!plain(input)) throw new Error('invalid input');
  const targetLocale = str(input.targetLocale, ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxLocaleLength);
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  const seen = new Set<object>([input]);
  const source = normalizeInventory(input.source, seen);
  const target = normalizeInventory(input.target, seen);
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const ids = new Set<string>();
  let requiredChars = 0;
  for (const rawId of input.requiredMessageIds) {
    const id = str(rawId, ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxMessageIdLength, true);
    requiredChars += id.length;
    if (requiredChars > ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    if (ids.has(id)) throw new Error('duplicate required message id');
    ids.add(id);
  }
  const diagnostics: IcuHourCycleDiagnostic[] = [];
  const add = (d: IcuHourCycleDiagnostic) => {
    if (diagnostics.length >= ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(d);
  };
  for (const id of [...ids].sort(compare)) {
    const s = source.get(id);
    const t = target.get(id);
    if (!s && !t) {
      add({
        code: input.sourceComplete && input.targetComplete ? 'missing-message' : 'unknown-message',
        messageId: id,
      });
      continue;
    }
    if (!s) {
      add({
        code: input.sourceComplete ? 'missing-source-message' : 'unknown-message',
        messageId: id,
        ...(t ? { targetLocation: t.location } : {}),
      });
      continue;
    }
    if (!t) {
      add({
        code: input.targetComplete ? 'missing-message' : 'unknown-message',
        messageId: id,
        sourceLocation: s.location,
      });
      continue;
    }
    const inconclusive = (o: NormalizedObservation, side: 'source' | 'target') => {
      if (o.status === 'unavailable')
        add({
          code: 'syntax-unavailable',
          messageId: id,
          sourceLocation: side === 'source' ? o.location : s.location,
          targetLocation: side === 'target' ? o.location : t.location,
          ...(o.reason ? { reason: o.reason } : {}),
        });
      else if (o.status === 'unsupported' || o.unsupportedReason)
        add({
          code: 'unsupported-syntax',
          messageId: id,
          sourceLocation: side === 'source' ? o.location : s.location,
          targetLocation: side === 'target' ? o.location : t.location,
          ...((o.reason ?? o.unsupportedReason) !== undefined
            ? { reason: o.reason ?? o.unsupportedReason }
            : {}),
        });
    };
    if (
      s.status !== 'parsed' ||
      s.unsupportedReason ||
      t.status !== 'parsed' ||
      t.unsupportedReason
    ) {
      if (s.status !== 'parsed' || s.unsupportedReason) inconclusive(s, 'source');
      if (t.status !== 'parsed' || t.unsupportedReason) inconclusive(t, 'target');
      continue;
    }

    const keys = [...s.times.keys()].filter((key) => t.times.has(key)).sort(compare);
    for (const key of keys) {
      const sourceEntries = s.times.get(key) ?? [];
      const targetEntries = t.times.get(key) ?? [];

      const unresolvedSource = sourceEntries.filter((e) => e.classification.kind === 'unresolved');
      const unresolvedTarget = targetEntries.filter((e) => e.classification.kind === 'unresolved');
      if (unresolvedSource.length > 0 || unresolvedTarget.length > 0) {
        for (const entry of unresolvedSource) {
          if (entry.classification.kind !== 'unresolved') continue;
          add({
            code: 'hour-cycle-unresolved',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: entry.name,
            path: entry.path,
            ...(entry.classification.skeleton !== undefined
              ? { sourceSkeleton: entry.classification.skeleton }
              : {}),
            reason: `source-${entry.classification.reason}`,
          });
        }
        for (const entry of unresolvedTarget) {
          if (entry.classification.kind !== 'unresolved') continue;
          add({
            code: 'hour-cycle-unresolved',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: entry.name,
            path: entry.path,
            ...(entry.classification.skeleton !== undefined
              ? { targetSkeleton: entry.classification.skeleton }
              : {}),
            reason: `target-${entry.classification.reason}`,
          });
        }
        continue;
      }

      const sortedSource = [...sourceEntries].sort((a, b) =>
        compare(classificationKey(a.classification), classificationKey(b.classification)),
      );
      const remainingTarget = [...targetEntries].sort((a, b) =>
        compare(classificationKey(a.classification), classificationKey(b.classification)),
      );
      const unmatchedSource: RetainedTimeArgument[] = [];
      for (const entry of sortedSource) {
        const match = remainingTarget.findIndex(
          (candidate) =>
            classificationKey(candidate.classification) === classificationKey(entry.classification),
        );
        if (match >= 0) remainingTarget.splice(match, 1);
        else unmatchedSource.push(entry);
      }

      const pairCount = Math.min(unmatchedSource.length, remainingTarget.length);
      for (let i = 0; i < pairCount; i++) {
        const sf = unmatchedSource[i]!;
        const tf = remainingTarget[i]!;
        if (sf.classification.kind === 'none' && tf.classification.kind === 'none') continue;
        if (sf.classification.kind === 'explicit' && tf.classification.kind === 'explicit') {
          if (sf.classification.cycle !== tf.classification.cycle) {
            add({
              code: 'hour-cycle-changed',
              messageId: id,
              sourceLocation: s.location,
              targetLocation: t.location,
              argument: sf.name,
              path: sf.path,
              sourceHourCycle: sf.classification.cycle,
              targetHourCycle: tf.classification.cycle,
              sourceSkeleton: sf.classification.skeleton,
              targetSkeleton: tf.classification.skeleton,
            });
          }
          continue;
        }
        const unresolvedSide = sf.classification.kind === 'none' ? 'source' : 'target';
        const unresolvedReason =
          sf.classification.kind === 'none'
            ? sf.classification.reason
            : tf.classification.kind === 'none'
              ? tf.classification.reason
              : 'missing-hour-symbol';
        add({
          code: 'hour-cycle-unresolved',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          argument: sf.name,
          path: sf.path,
          ...(sf.classification.kind === 'explicit'
            ? {
                sourceHourCycle: sf.classification.cycle,
                sourceSkeleton: sf.classification.skeleton,
              }
            : sf.classification.skeleton !== undefined
              ? { sourceSkeleton: sf.classification.skeleton }
              : {}),
          ...(tf.classification.kind === 'explicit'
            ? {
                targetHourCycle: tf.classification.cycle,
                targetSkeleton: tf.classification.skeleton,
              }
            : tf.classification.skeleton !== undefined
              ? { targetSkeleton: tf.classification.skeleton }
              : {}),
          reason: `${unresolvedSide}-${unresolvedReason}`,
        });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.messageId, b.messageId) ||
      compare(JSON.stringify(a.path), JSON.stringify(b.path)) ||
      compare(a.argument ?? '', b.argument ?? '') ||
      compare(a.code, b.code),
  );
  return {
    targetLocale,
    validatorVersion: ICU_HOUR_CYCLE_PRESERVATION_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}

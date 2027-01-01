/** Offline comparison of explicitly normalized ICU number skeleton precision settings. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsObservationStatus,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_NUMBER_PRECISION_PARITY_VERSION = '1.0.0';

export const ICU_NUMBER_PRECISION_PARITY_LIMITS = {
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

export type IcuNumberPrecisionMetadata =
  | { readonly status: 'unavailable'; readonly reason?: string }
  | { readonly status: 'available'; readonly style?: string; readonly skeleton?: string };

export interface IcuNumberPrecisionArgument {
  readonly name: string;
  readonly kind:
    'number' | 'date' | 'time' | 'argument' | 'plural' | 'select' | 'selectordinal' | string;
  /** Omitted means default formatting with unspecified explicit precision. */
  readonly formatting?: IcuNumberPrecisionMetadata;
  readonly branches?: readonly IcuNumberPrecisionBranch[];
}

export interface IcuNumberPrecisionBranch {
  readonly selector: string;
  readonly arguments: readonly IcuNumberPrecisionArgument[];
}

export interface IcuNumberPrecisionObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly arguments?: readonly IcuNumberPrecisionArgument[];
  readonly reason?: string;
}

export interface IcuNumberPrecisionParityInput {
  readonly targetLocale: string;
  readonly source: readonly IcuNumberPrecisionObservation[];
  readonly target: readonly IcuNumberPrecisionObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export interface IcuNormalizedFractionPrecision {
  readonly minFractionDigits: number;
  /** Null represents unbounded maximum fraction digits (`.0+`, `.0*`, `precision-unlimited`). */
  readonly maxFractionDigits: number | null;
}

export type IcuNumberPrecisionDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'precision-metadata-unavailable'
  | 'precision-mode-unsupported'
  | 'precision-alignment-ambiguous'
  | 'integer-rounding-substituted'
  | 'precision-changed';

export interface IcuNumberPrecisionDiagnostic {
  readonly code: IcuNumberPrecisionDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly path?: readonly string[];
  readonly sourcePrecision?: IcuNormalizedFractionPrecision;
  readonly targetPrecision?: IcuNormalizedFractionPrecision;
  readonly sourceUnspecified?: boolean;
  readonly targetUnspecified?: boolean;
  readonly sourceSkeleton?: string;
  readonly targetSkeleton?: string;
  readonly sourceCount?: number;
  readonly targetCount?: number;
  readonly reason?: string;
}

export interface IcuNumberPrecisionParityResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuNumberPrecisionDiagnostic[];
}

type ParsedPrecision =
  | {
      readonly status: 'resolved';
      readonly precision: IcuNormalizedFractionPrecision;
      readonly skeleton: string;
    }
  | {
      readonly status: 'unspecified';
      readonly skeleton?: string;
    }
  | {
      readonly status: 'unavailable';
      readonly reason: string;
      readonly skeleton?: string;
    }
  | {
      readonly status: 'unsupported';
      readonly reason: string;
      readonly skeleton: string;
    };

interface RetainedPrecision {
  readonly key: string;
  readonly name: string;
  readonly path: readonly string[];
  readonly parsed: ParsedPrecision;
}

interface NormalizedObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly reason?: string;
  readonly unsupportedReason?: string;
  readonly precisions: Map<string, RetainedPrecision[]>;
}

const FORMATTED_KINDS = new Set<string>(['number', 'date', 'time']);
const BRANCHING_KINDS = new Set<string>(['plural', 'select', 'selectordinal']);
const SUPPORTED_KINDS = new Set<string>(['argument', ...FORMATTED_KINDS, ...BRANCHING_KINDS]);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pathKey = (name: string, path: readonly string[]): string => JSON.stringify([name, path]);

function retainPrecision(
  precisions: Map<string, RetainedPrecision[]>,
  entry: RetainedPrecision,
): void {
  const group = precisions.get(entry.key);
  if (group) group.push(entry);
  else precisions.set(entry.key, [entry]);
}

function precisionKey(parsed: ParsedPrecision): string {
  if (parsed.status === 'resolved')
    return `resolved:${parsed.precision.minFractionDigits}:${parsed.precision.maxFractionDigits ?? '*'}`;
  if (parsed.status === 'unspecified') return 'unspecified';
  return `${parsed.status}:${parsed.reason}`;
}

function isIntegerPrecision(precision: IcuNormalizedFractionPrecision): boolean {
  return precision.minFractionDigits === 0 && precision.maxFractionDigits === 0;
}

function normalizeSkeleton(raw: string): string {
  return raw
    .trim()
    .replace(/^::\s*/, '')
    .replace(/\s+/g, ' ');
}

function isCurrencyPrecisionStem(token: string): boolean {
  return (
    token === 'precision-currency-standard' ||
    token === 'precision-currency-cash' ||
    token.startsWith('precision-currency-standard/') ||
    token.startsWith('precision-currency-cash/')
  );
}

/**
 * Extracts effective fraction-digit precision from an explicitly normalized ICU number skeleton.
 * Keeps localized punctuation, grouping, currency selection, scale, sign, notation, unit, and
 * numbering system stems separate.
 */
function parseSkeletonPrecision(normalizedSkeleton: string): ParsedPrecision {
  if (!normalizedSkeleton) return { status: 'unspecified', skeleton: normalizedSkeleton };
  const tokens = normalizedSkeleton.split(' ');
  const resolved: IcuNormalizedFractionPrecision[] = [];
  let hasSignificant = false;
  let hasFraction = false;
  let unsupportedReason: string | undefined;

  for (const token of tokens) {
    if (token === 'precision-integer') {
      hasFraction = true;
      resolved.push({ minFractionDigits: 0, maxFractionDigits: 0 });
      continue;
    }
    if (token === 'precision-unlimited') {
      hasFraction = true;
      resolved.push({ minFractionDigits: 0, maxFractionDigits: null });
      continue;
    }
    if (token.startsWith('precision-increment/')) {
      unsupportedReason ??= 'precision-increment-unsupported';
      continue;
    }
    if (isCurrencyPrecisionStem(token)) {
      unsupportedReason ??= 'precision-currency-mode-unsupported';
      continue;
    }
    if (token.startsWith('@')) {
      hasSignificant = true;
      unsupportedReason ??= 'significant-digits-unsupported';
      continue;
    }
    if (token.startsWith('.')) {
      hasFraction = true;
      const slashIndex = token.indexOf('/');
      if (slashIndex >= 0) {
        const suffix = token.slice(slashIndex + 1);
        if (suffix.includes('@'))
          return {
            status: 'unsupported',
            reason: 'mixed-precision-unsupported',
            skeleton: normalizedSkeleton,
          };
        return {
          status: 'unsupported',
          reason: 'precision-option-unsupported',
          skeleton: normalizedSkeleton,
        };
      }
      const body = token.slice(1);
      if (body === '') {
        resolved.push({ minFractionDigits: 0, maxFractionDigits: 0 });
        continue;
      }
      const bounded = /^(0*)(#*)$/.exec(body);
      if (bounded) {
        const min = bounded[1]!.length;
        const optional = bounded[2]!.length;
        resolved.push({ minFractionDigits: min, maxFractionDigits: min + optional });
        continue;
      }
      const unbounded = /^(0*)[+*]$/.exec(body);
      if (unbounded) {
        resolved.push({ minFractionDigits: unbounded[1]!.length, maxFractionDigits: null });
        continue;
      }
      return {
        status: 'unsupported',
        reason: 'malformed-precision-token',
        skeleton: normalizedSkeleton,
      };
    }
    if (token.startsWith('precision-')) {
      unsupportedReason ??= 'precision-mode-unsupported';
    }
  }

  if (hasSignificant && hasFraction) {
    return {
      status: 'unsupported',
      reason: 'mixed-precision-unsupported',
      skeleton: normalizedSkeleton,
    };
  }
  if (unsupportedReason) {
    return {
      status: 'unsupported',
      reason: unsupportedReason,
      skeleton: normalizedSkeleton,
    };
  }
  if (resolved.length > 1) {
    return {
      status: 'unsupported',
      reason: 'multiple-precision-tokens',
      skeleton: normalizedSkeleton,
    };
  }
  if (resolved.length === 1) {
    return {
      status: 'resolved',
      precision: resolved[0]!,
      skeleton: normalizedSkeleton,
    };
  }
  return { status: 'unspecified', skeleton: normalizedSkeleton };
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
  const file = str(value.file, ICU_NUMBER_PRECISION_PARITY_LIMITS.maxFilePathLength);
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
  if (items.length > ICU_NUMBER_PRECISION_PARITY_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  let nodes = 0;
  let chars = 0;
  const count = () => {
    if (++nodes > ICU_NUMBER_PRECISION_PARITY_LIMITS.maxNodesPerInventory)
      throw new Error('resource limit');
  };
  const countText = (s: string) => {
    chars += s.length;
    if (chars > ICU_NUMBER_PRECISION_PARITY_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  const result = new Map<string, NormalizedObservation>();
  for (const raw of items) {
    count();
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    const id = str(raw.id, ICU_NUMBER_PRECISION_PARITY_LIMITS.maxMessageIdLength, true);
    countText(id);
    if (result.has(id)) throw new Error('duplicate message id');
    const loc = location(raw.location, seen);
    countText(loc.file);
    const status = raw.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported')
      throw new Error('invalid input');
    let reason: string | undefined;
    if (raw.reason !== undefined) {
      reason = str(raw.reason, ICU_NUMBER_PRECISION_PARITY_LIMITS.maxReasonLength, true);
      countText(reason);
    }
    let unsupportedReason: string | undefined;
    const precisions = new Map<string, RetainedPrecision[]>();
    if (status === 'parsed') {
      const walk = (args: unknown, path: readonly string[], depth: number): void => {
        dense(args);
        if (depth > ICU_NUMBER_PRECISION_PARITY_LIMITS.maxNestingDepth)
          throw new Error('resource limit');
        if (args.length > ICU_NUMBER_PRECISION_PARITY_LIMITS.maxArgumentsPerNode)
          throw new Error('resource limit');
        for (const item of args) {
          count();
          if (!plain(item) || seen.has(item)) throw new Error('invalid input');
          seen.add(item);
          const name = str(
            item.name,
            ICU_NUMBER_PRECISION_PARITY_LIMITS.maxArgumentNameLength,
            true,
          );
          const kind = str(
            item.kind,
            ICU_NUMBER_PRECISION_PARITY_LIMITS.maxArgumentNameLength,
            true,
          );
          countText(name);
          countText(kind);
          if (!SUPPORTED_KINDS.has(kind)) unsupportedReason ??= 'unsupported-argument-kind';
          if (item.formatting !== undefined) {
            if (!FORMATTED_KINDS.has(kind) || !plain(item.formatting) || seen.has(item.formatting))
              throw new Error('invalid input');
            seen.add(item.formatting);
            if (item.formatting.status === 'unavailable') {
              const formatReason =
                item.formatting.reason === undefined
                  ? undefined
                  : str(
                      item.formatting.reason,
                      ICU_NUMBER_PRECISION_PARITY_LIMITS.maxReasonLength,
                      true,
                    );
              if (formatReason !== undefined) countText(formatReason);
              if (kind === 'number') {
                retainPrecision(precisions, {
                  key: pathKey(name, path),
                  name,
                  path: [...path],
                  parsed: {
                    status: 'unavailable',
                    reason: formatReason ?? 'format-metadata-unavailable',
                  },
                });
              }
            } else if (item.formatting.status === 'available') {
              const style =
                item.formatting.style === undefined
                  ? undefined
                  : str(
                      item.formatting.style,
                      ICU_NUMBER_PRECISION_PARITY_LIMITS.maxSelectorLength,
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
                        ICU_NUMBER_PRECISION_PARITY_LIMITS.maxSelectorLength,
                        true,
                      ),
                    );
              if (style !== undefined) countText(style);
              if (skeleton !== undefined) countText(skeleton);
              if (style === undefined && skeleton === undefined) throw new Error('invalid input');
              if (kind === 'number') {
                const parsed: ParsedPrecision =
                  skeleton !== undefined
                    ? parseSkeletonPrecision(skeleton)
                    : {
                        status: 'unavailable',
                        reason: 'named-style-without-skeleton',
                      };
                retainPrecision(precisions, {
                  key: pathKey(name, path),
                  name,
                  path: [...path],
                  parsed,
                });
              }
            } else throw new Error('invalid input');
          } else if (kind === 'number') {
            retainPrecision(precisions, {
              key: pathKey(name, path),
              name,
              path: [...path],
              parsed: { status: 'unspecified' },
            });
          }
          if (item.branches !== undefined) {
            dense(item.branches);
            if (item.branches.length > ICU_NUMBER_PRECISION_PARITY_LIMITS.maxBranchesPerArgument)
              throw new Error('resource limit');
            if (!BRANCHING_KINDS.has(kind) && item.branches.length > 0)
              unsupportedReason ??= 'unexpected-branches';
            for (const branch of item.branches) {
              count();
              if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);
              const selector = str(
                branch.selector,
                ICU_NUMBER_PRECISION_PARITY_LIMITS.maxSelectorLength,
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
      precisions,
    });
  }
  return result;
}

/**
 * Compares explicitly normalized ICU number skeleton precision settings for matching `number`
 * arguments in the same branch path. Does not format real messages or consult host locale data.
 */
export function compareIcuNumberPrecisionParity(
  input: IcuNumberPrecisionParityInput,
): IcuNumberPrecisionParityResult {
  if (!plain(input)) throw new Error('invalid input');
  const targetLocale = str(input.targetLocale, ICU_NUMBER_PRECISION_PARITY_LIMITS.maxLocaleLength);
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  const seen = new Set<object>([input]);
  const source = normalizeInventory(input.source, seen);
  const target = normalizeInventory(input.target, seen);
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_NUMBER_PRECISION_PARITY_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const ids = new Set<string>();
  let requiredChars = 0;
  for (const rawId of input.requiredMessageIds) {
    const id = str(rawId, ICU_NUMBER_PRECISION_PARITY_LIMITS.maxMessageIdLength, true);
    requiredChars += id.length;
    if (requiredChars > ICU_NUMBER_PRECISION_PARITY_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    if (ids.has(id)) throw new Error('duplicate required message id');
    ids.add(id);
  }
  const diagnostics: IcuNumberPrecisionDiagnostic[] = [];
  const add = (d: IcuNumberPrecisionDiagnostic) => {
    if (diagnostics.length >= ICU_NUMBER_PRECISION_PARITY_LIMITS.maxDiagnostics)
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

    const keys = [...new Set([...s.precisions.keys(), ...t.precisions.keys()])].sort(compare);
    for (const key of keys) {
      const sourceEntries = s.precisions.get(key) ?? [];
      const targetEntries = t.precisions.get(key) ?? [];
      if (sourceEntries.length === 0 || targetEntries.length === 0) continue;

      const sample = sourceEntries[0]!;
      let reportedUncertainty = false;

      for (const [side, entries] of [
        ['source', sourceEntries],
        ['target', targetEntries],
      ] as const) {
        for (const entry of entries) {
          if (entry.parsed.status === 'unavailable') {
            reportedUncertainty = true;
            add({
              code: 'precision-metadata-unavailable',
              messageId: id,
              sourceLocation: s.location,
              targetLocation: t.location,
              argument: entry.name,
              path: entry.path,
              reason: `${side}-${entry.parsed.reason}`,
            });
          } else if (entry.parsed.status === 'unsupported') {
            reportedUncertainty = true;
            add({
              code: 'precision-mode-unsupported',
              messageId: id,
              sourceLocation: s.location,
              targetLocation: t.location,
              argument: entry.name,
              path: entry.path,
              ...(side === 'source'
                ? { sourceSkeleton: entry.parsed.skeleton }
                : { targetSkeleton: entry.parsed.skeleton }),
              reason: `${side}-${entry.parsed.reason}`,
            });
          }
        }
      }
      if (reportedUncertainty) continue;

      const sortedSource = [...sourceEntries].sort((a, b) =>
        compare(precisionKey(a.parsed), precisionKey(b.parsed)),
      );
      const remainingTarget = [...targetEntries].sort((a, b) =>
        compare(precisionKey(a.parsed), precisionKey(b.parsed)),
      );
      const unmatchedSource: RetainedPrecision[] = [];
      for (const entry of sortedSource) {
        const match = remainingTarget.findIndex(
          (candidate) => precisionKey(candidate.parsed) === precisionKey(entry.parsed),
        );
        if (match >= 0) remainingTarget.splice(match, 1);
        else unmatchedSource.push(entry);
      }

      if (unmatchedSource.length === 0 || remainingTarget.length === 0) continue;

      if (unmatchedSource.length > 1 || remainingTarget.length > 1) {
        add({
          code: 'precision-alignment-ambiguous',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          argument: sample.name,
          path: sample.path,
          sourceCount: unmatchedSource.length,
          targetCount: remainingTarget.length,
          reason: 'multiple-unmatched-occurrences-in-same-branch',
        });
        continue;
      }

      const sp = unmatchedSource[0]!.parsed;
      const tp = remainingTarget[0]!.parsed;
      if (
        (sp.status !== 'resolved' && sp.status !== 'unspecified') ||
        (tp.status !== 'resolved' && tp.status !== 'unspecified')
      )
        continue;

      const code: IcuNumberPrecisionDiagnosticCode =
        tp.status === 'resolved' && isIntegerPrecision(tp.precision)
          ? 'integer-rounding-substituted'
          : 'precision-changed';

      add({
        code,
        messageId: id,
        sourceLocation: s.location,
        targetLocation: t.location,
        argument: sample.name,
        path: sample.path,
        ...(sp.status === 'resolved'
          ? { sourcePrecision: sp.precision }
          : { sourceUnspecified: true }),
        ...(tp.status === 'resolved'
          ? { targetPrecision: tp.precision }
          : { targetUnspecified: true }),
        ...(sp.skeleton !== undefined ? { sourceSkeleton: sp.skeleton } : {}),
        ...(tp.skeleton !== undefined ? { targetSkeleton: tp.skeleton } : {}),
      });
    }
  }

  diagnostics.sort(
    (a, b) =>
      compare(a.messageId, b.messageId) ||
      compare(JSON.stringify(a.path), JSON.stringify(b.path)) ||
      compare(a.argument ?? '', b.argument ?? '') ||
      compare(a.code, b.code) ||
      compare(a.reason ?? '', b.reason ?? ''),
  );

  return {
    targetLocale,
    validatorVersion: ICU_NUMBER_PRECISION_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}

/** Offline comparison of explicit ICU number skeleton sign display transitions. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsObservationStatus,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';
import type { IcuFormatStyleObservation } from './icu-format-style-parity.js';

export const ICU_NUMBER_SIGN_DISPLAY_VERSION = '1.0.0';

export const ICU_NUMBER_SIGN_DISPLAY_LIMITS = {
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

export interface IcuNumberSignDisplayInput {
  readonly targetLocale: string;
  readonly source: readonly IcuFormatStyleObservation[];
  readonly target: readonly IcuFormatStyleObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type IcuNumberSignDisplayDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'format-metadata-unavailable'
  | 'sign-display-inconclusive'
  | 'sign-display-lost';

export interface IcuNumberSignDisplayDiagnostic {
  readonly code: IcuNumberSignDisplayDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly path?: readonly string[];
  readonly sourceSignDisplay?: string;
  readonly targetSignDisplay?: string;
  readonly sourceSkeleton?: string;
  readonly targetSkeleton?: string;
  readonly sourceExplicit?: boolean;
  readonly targetExplicit?: boolean;
  readonly reason?: string;
}

export interface IcuNumberSignDisplayResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuNumberSignDisplayDiagnostic[];
}

type SignClassification =
  | {
      readonly status: 'known';
      readonly token: string;
      readonly preservesSign: boolean;
      readonly explicit: boolean;
      readonly skeleton?: string;
    }
  | {
      readonly status: 'style-only';
      readonly style: string;
    }
  | {
      readonly status: 'default';
    }
  | {
      readonly status: 'inconclusive';
      readonly reason: 'unsupported-sign-token' | 'conflicting-sign-tokens';
      readonly skeleton: string;
    };

interface RetainedNumber {
  readonly key: string;
  readonly name: string;
  readonly path: readonly string[];
  readonly classification: SignClassification;
}

interface NormalizedObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly reason?: string;
  readonly unsupportedReason?: string;
  readonly numbers: Map<string, RetainedNumber[]>;
  readonly unavailableNumbers: RetainedNumber[];
}

const SIGN_PRESERVING_TOKENS = new Set<string>([
  'sign-auto',
  'sign-always',
  'sign-except-zero',
  'sign-accounting',
  'sign-accounting-always',
  'sign-accounting-except-zero',
  'sign-negative',
  'sign-accounting-negative',
]);

const SIGN_NEVER_TOKEN = 'sign-never';

const CONCISE_SIGN_TOKENS = new Set<string>(['+!', '+_', '+?', '+-', '()', '()!', '()?', '()-']);

const BRANCHING_KINDS = new Set<string>(['plural', 'select', 'selectordinal']);
const SUPPORTED_KINDS = new Set<string>(['argument', 'number', 'date', 'time', ...BRANCHING_KINDS]);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pathKey = (name: string, path: readonly string[]) => JSON.stringify([name, path]);

function classifySkeleton(skeleton: string): SignClassification {
  const tokens = skeleton.length === 0 ? [] : skeleton.split(' ');
  const found: string[] = [];
  for (const token of tokens) {
    if (token.length === 0) continue;
    const lower = token.toLowerCase();
    if (SIGN_PRESERVING_TOKENS.has(token) || token === SIGN_NEVER_TOKEN) {
      found.push(token);
      continue;
    }
    if (lower.startsWith('sign-') || CONCISE_SIGN_TOKENS.has(token)) {
      return { status: 'inconclusive', reason: 'unsupported-sign-token', skeleton };
    }
  }
  if (found.length > 1) {
    return { status: 'inconclusive', reason: 'conflicting-sign-tokens', skeleton };
  }
  if (found.length === 1) {
    const token = found[0]!;
    return {
      status: 'known',
      token,
      preservesSign: token !== SIGN_NEVER_TOKEN,
      explicit: true,
      skeleton,
    };
  }
  return {
    status: 'known',
    token: 'sign-auto',
    preservesSign: true,
    explicit: false,
    skeleton,
  };
}

function classificationKey(c: SignClassification): string {
  switch (c.status) {
    case 'known':
      return JSON.stringify([c.status, c.token, c.explicit]);
    case 'style-only':
      return JSON.stringify([c.status, c.style]);
    case 'default':
      return JSON.stringify([c.status]);
    case 'inconclusive':
      return JSON.stringify([c.status, c.reason, c.skeleton]);
  }
}

function skeletonOf(c: SignClassification): string | undefined {
  if (c.status === 'known' || c.status === 'inconclusive') return c.skeleton;
  return undefined;
}

function hasExplicitSignToken(c: SignClassification): boolean {
  return (c.status === 'known' && c.explicit) || c.status === 'inconclusive';
}

function retainNumber(numbers: Map<string, RetainedNumber[]>, entry: RetainedNumber): void {
  const group = numbers.get(entry.key);
  if (group) group.push(entry);
  else numbers.set(entry.key, [entry]);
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
  const file = str(value.file, ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxFilePathLength);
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
  if (items.length > ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  let nodes = 0;
  let chars = 0;
  const count = () => {
    if (++nodes > ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxNodesPerInventory)
      throw new Error('resource limit');
  };
  const countText = (s: string) => {
    chars += s.length;
    if (chars > ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  const result = new Map<string, NormalizedObservation>();
  for (const raw of items) {
    count();
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    const id = str(raw.id, ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxMessageIdLength, true);
    countText(id);
    if (result.has(id)) throw new Error('duplicate message id');
    const loc = location(raw.location, seen);
    countText(loc.file);
    const status = raw.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported')
      throw new Error('invalid input');
    let reason: string | undefined;
    if (raw.reason !== undefined) {
      reason = str(raw.reason, ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxReasonLength, true);
      countText(reason);
    }
    let unsupportedReason: string | undefined;
    const numbers = new Map<string, RetainedNumber[]>();
    const unavailableNumbers: RetainedNumber[] = [];
    if (status === 'parsed') {
      const walk = (args: unknown, path: readonly string[], depth: number): void => {
        dense(args);
        if (depth > ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxNestingDepth)
          throw new Error('resource limit');
        if (args.length > ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxArgumentsPerNode)
          throw new Error('resource limit');
        for (const item of args) {
          count();
          if (!plain(item) || seen.has(item)) throw new Error('invalid input');
          seen.add(item);
          const name = str(item.name, ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxArgumentNameLength, true);
          const kind = str(item.kind, ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxArgumentNameLength, true);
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
                  str(item.formatting.reason, ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxReasonLength, true),
                );
              if (kind === 'number') {
                unavailableNumbers.push({
                  key: pathKey(name, path),
                  name,
                  path: [...path],
                  classification: { status: 'default' },
                });
              }
            } else if (item.formatting.status === 'available') {
              const style =
                item.formatting.style === undefined
                  ? undefined
                  : str(
                      item.formatting.style,
                      ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxSelectorLength,
                      true,
                    )
                      .trim()
                      .replace(/\s+/g, ' ');
              const skeleton =
                item.formatting.skeleton === undefined
                  ? undefined
                  : str(
                      item.formatting.skeleton,
                      ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxSelectorLength,
                      true,
                    )
                      .trim()
                      .replace(/^::\s*/, '')
                      .replace(/\s+/g, ' ');
              if (style !== undefined) countText(style);
              if (skeleton !== undefined) countText(skeleton);
              if (style === undefined && skeleton === undefined) throw new Error('invalid input');
              if (kind === 'number') {
                const classification: SignClassification =
                  skeleton !== undefined
                    ? classifySkeleton(skeleton)
                    : { status: 'style-only', style: style! };
                retainNumber(numbers, {
                  key: pathKey(name, path),
                  name,
                  path: [...path],
                  classification,
                });
              }
            } else throw new Error('invalid input');
          } else if (kind === 'number') {
            retainNumber(numbers, {
              key: pathKey(name, path),
              name,
              path: [...path],
              classification: { status: 'default' },
            });
          }
          if (item.branches !== undefined) {
            dense(item.branches);
            if (item.branches.length > ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxBranchesPerArgument)
              throw new Error('resource limit');
            if (!BRANCHING_KINDS.has(kind) && item.branches.length > 0)
              unsupportedReason ??= 'unexpected-branches';
            for (const branch of item.branches) {
              count();
              if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);
              const selector = str(
                branch.selector,
                ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxSelectorLength,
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
      numbers,
      unavailableNumbers,
    });
  }
  return result;
}

/**
 * Compares explicit ICU number skeleton sign display tokens across source and target
 * FormatJS observations at identical message, selector path, and numeric argument name.
 * Emits bounded `static_tool` diagnostics without executing message formatting.
 */
export function compareIcuNumberSignDisplay(
  input: IcuNumberSignDisplayInput,
): IcuNumberSignDisplayResult {
  if (!plain(input)) throw new Error('invalid input');
  const targetLocale = str(input.targetLocale, ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxLocaleLength);
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  const seen = new Set<object>([input]);
  const source = normalizeInventory(input.source, seen);
  const target = normalizeInventory(input.target, seen);
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const ids = new Set<string>();
  let requiredChars = 0;
  for (const rawId of input.requiredMessageIds) {
    const id = str(rawId, ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxMessageIdLength, true);
    requiredChars += id.length;
    if (requiredChars > ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    if (ids.has(id)) throw new Error('duplicate required message id');
    ids.add(id);
  }
  const diagnostics: IcuNumberSignDisplayDiagnostic[] = [];
  const add = (d: IcuNumberSignDisplayDiagnostic) => {
    if (diagnostics.length >= ICU_NUMBER_SIGN_DISPLAY_LIMITS.maxDiagnostics)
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
    for (const [side, observation] of [
      ['source', s],
      ['target', t],
    ] as const) {
      const counterpart = side === 'source' ? t : s;
      const retainedKeys = new Set([
        ...counterpart.numbers.keys(),
        ...counterpart.unavailableNumbers.map((entry) => entry.key),
      ]);
      for (const entry of observation.unavailableNumbers) {
        if (!retainedKeys.has(entry.key)) continue;
        add({
          code: 'format-metadata-unavailable',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          argument: entry.name,
          path: entry.path,
          reason: `${side}-format-metadata-unavailable`,
        });
      }
    }
    const keys = [...new Set([...s.numbers.keys(), ...t.numbers.keys()])].sort(compare);
    for (const key of keys) {
      if (
        s.unavailableNumbers.some((entry) => entry.key === key) ||
        t.unavailableNumbers.some((entry) => entry.key === key)
      )
        continue;
      const sourceEntries = [...(s.numbers.get(key) ?? [])].sort((a, b) =>
        compare(classificationKey(a.classification), classificationKey(b.classification)),
      );
      const targetEntries = [...(t.numbers.get(key) ?? [])].sort((a, b) =>
        compare(classificationKey(a.classification), classificationKey(b.classification)),
      );
      const remainingTarget = [...targetEntries];
      const unmatchedSource: RetainedNumber[] = [];
      for (const entry of sourceEntries) {
        const match = remainingTarget.findIndex(
          (candidate) =>
            classificationKey(candidate.classification) === classificationKey(entry.classification),
        );
        if (match >= 0) remainingTarget.splice(match, 1);
        else unmatchedSource.push(entry);
      }
      const pairs = unmatchedSource.slice(0, remainingTarget.length).map((sn, index) => ({
        sn,
        tn: remainingTarget[index]!,
      }));
      for (const { sn, tn } of pairs) {
        const sc = sn.classification;
        const tc = tn.classification;
        const sourceSkeleton = skeletonOf(sc);
        const targetSkeleton = skeletonOf(tc);
        const base = {
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          argument: sn.name,
          path: sn.path,
          ...(sourceSkeleton !== undefined ? { sourceSkeleton } : {}),
          ...(targetSkeleton !== undefined ? { targetSkeleton } : {}),
        };
        if (sc.status === 'inconclusive' || tc.status === 'inconclusive') {
          const reason =
            sc.status === 'inconclusive'
              ? sc.reason
              : (tc as Extract<SignClassification, { status: 'inconclusive' }>).reason;
          add({ code: 'sign-display-inconclusive', ...base, reason });
          continue;
        }
        if (
          (sc.status === 'style-only' && hasExplicitSignToken(tc)) ||
          (tc.status === 'style-only' && hasExplicitSignToken(sc))
        ) {
          add({ code: 'sign-display-inconclusive', ...base, reason: 'style-without-skeleton' });
          continue;
        }
        if (sc.status === 'known' && tc.status === 'known') {
          if (sc.preservesSign && !tc.preservesSign) {
            add({
              code: 'sign-display-lost',
              ...base,
              sourceSignDisplay: sc.token,
              targetSignDisplay: tc.token,
              sourceExplicit: sc.explicit,
              targetExplicit: tc.explicit,
            });
          }
        }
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
    validatorVersion: ICU_NUMBER_SIGN_DISPLAY_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}

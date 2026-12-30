/** Offline comparison of parsed FormatJS number/date/time formatting metadata. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsObservationStatus,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_FORMAT_STYLE_PARITY_VERSION = '1.0.0';

export const ICU_FORMAT_STYLE_PARITY_LIMITS = {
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

export type IcuFormatStyleKind = 'number' | 'date' | 'time';

export type IcuFormatStyleMetadata =
  | { readonly status: 'unavailable'; readonly reason?: string }
  | { readonly status: 'available'; readonly style?: string; readonly skeleton?: string };

export interface IcuFormatStyleArgument {
  readonly name: string;
  readonly kind: IcuFormatStyleKind | 'argument' | 'plural' | 'select' | 'selectordinal' | string;
  /** Omitted means default formatting. Unavailable means the parser did not expose metadata. */
  readonly formatting?: IcuFormatStyleMetadata;
  readonly branches?: readonly IcuFormatStyleBranch[];
}

export interface IcuFormatStyleBranch {
  readonly selector: string;
  readonly arguments: readonly IcuFormatStyleArgument[];
}

export interface IcuFormatStyleObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly arguments?: readonly IcuFormatStyleArgument[];
  readonly reason?: string;
}

export interface IcuFormatStyleParityInput {
  readonly targetLocale: string;
  readonly source: readonly IcuFormatStyleObservation[];
  readonly target: readonly IcuFormatStyleObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type IcuFormatStyleDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'format-metadata-unavailable'
  | 'format-style-changed'
  | 'format-skeleton-changed';

export interface IcuFormatStyleDiagnostic {
  readonly code: IcuFormatStyleDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly argumentKind?: IcuFormatStyleKind;
  readonly path?: readonly string[];
  readonly sourceStyle?: string;
  readonly targetStyle?: string;
  readonly sourceSkeleton?: string;
  readonly targetSkeleton?: string;
  readonly sourceDefault?: boolean;
  readonly targetDefault?: boolean;
  readonly reason?: string;
}

export interface IcuFormatStyleParityResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuFormatStyleDiagnostic[];
}

interface FormatValue {
  readonly style?: string;
  readonly skeleton?: string;
  readonly isDefault: boolean;
}

interface RetainedFormat {
  readonly key: string;
  readonly name: string;
  readonly kind: IcuFormatStyleKind;
  readonly path: readonly string[];
  readonly value: FormatValue;
}

interface NormalizedObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly reason?: string;
  readonly unsupportedReason?: string;
  readonly formats: Map<string, RetainedFormat[]>;
  readonly unavailableFormats: RetainedFormat[];
}

const FORMATTED_KINDS = new Set<string>(['number', 'date', 'time']);
const BRANCHING_KINDS = new Set<string>(['plural', 'select', 'selectordinal']);
const SUPPORTED_KINDS = new Set<string>(['argument', ...FORMATTED_KINDS, ...BRANCHING_KINDS]);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pathKey = (name: string, kind: string, path: readonly string[]) =>
  JSON.stringify([name, kind, path]);

function retainFormat(formats: Map<string, RetainedFormat[]>, format: RetainedFormat): void {
  const group = formats.get(format.key);
  if (group) group.push(format);
  else formats.set(format.key, [format]);
}

function formatValueKey(value: FormatValue): string {
  return JSON.stringify([value.style ?? null, value.skeleton ?? null, value.isDefault]);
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
  const file = str(value.file, ICU_FORMAT_STYLE_PARITY_LIMITS.maxFilePathLength);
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
  if (items.length > ICU_FORMAT_STYLE_PARITY_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  let nodes = 0;
  let chars = 0;
  const count = () => {
    if (++nodes > ICU_FORMAT_STYLE_PARITY_LIMITS.maxNodesPerInventory)
      throw new Error('resource limit');
  };
  const countText = (s: string) => {
    chars += s.length;
    if (chars > ICU_FORMAT_STYLE_PARITY_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  const result = new Map<string, NormalizedObservation>();
  for (const raw of items) {
    count();
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    const id = str(raw.id, ICU_FORMAT_STYLE_PARITY_LIMITS.maxMessageIdLength, true);
    countText(id);
    if (result.has(id)) throw new Error('duplicate message id');
    const loc = location(raw.location, seen);
    countText(loc.file);
    const status = raw.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported')
      throw new Error('invalid input');
    let reason: string | undefined;
    if (raw.reason !== undefined) {
      reason = str(raw.reason, ICU_FORMAT_STYLE_PARITY_LIMITS.maxReasonLength, true);
      countText(reason);
    }
    let unsupportedReason: string | undefined;
    const formats = new Map<string, RetainedFormat[]>();
    const unavailableFormats: RetainedFormat[] = [];
    if (status === 'parsed') {
      const walk = (args: unknown, path: readonly string[], depth: number): void => {
        dense(args);
        if (depth > ICU_FORMAT_STYLE_PARITY_LIMITS.maxNestingDepth)
          throw new Error('resource limit');
        if (args.length > ICU_FORMAT_STYLE_PARITY_LIMITS.maxArgumentsPerNode)
          throw new Error('resource limit');
        for (const item of args) {
          count();
          if (!plain(item) || seen.has(item)) throw new Error('invalid input');
          seen.add(item);
          const name = str(item.name, ICU_FORMAT_STYLE_PARITY_LIMITS.maxArgumentNameLength, true);
          const kind = str(item.kind, ICU_FORMAT_STYLE_PARITY_LIMITS.maxArgumentNameLength, true);
          countText(name);
          countText(kind);
          if (!SUPPORTED_KINDS.has(kind)) unsupportedReason ??= 'unsupported-argument-kind';
          if (item.formatting !== undefined) {
            if (!FORMATTED_KINDS.has(kind) || !plain(item.formatting) || seen.has(item.formatting))
              throw new Error('invalid input');
            seen.add(item.formatting);
            if (item.formatting.status === 'unavailable') {
              if (item.formatting.reason !== undefined)
                countText(
                  str(item.formatting.reason, ICU_FORMAT_STYLE_PARITY_LIMITS.maxReasonLength, true),
                );
              const formattedKind = kind as IcuFormatStyleKind;
              const key = pathKey(name, kind, path);
              unavailableFormats.push({
                key,
                name,
                kind: formattedKind,
                path: [...path],
                value: { isDefault: false },
              });
            } else if (item.formatting.status === 'available') {
              const style =
                item.formatting.style === undefined
                  ? undefined
                  : str(
                      item.formatting.style,
                      ICU_FORMAT_STYLE_PARITY_LIMITS.maxSelectorLength,
                      true,
                    )
                      .trim()
                      .replace(/\s+/g, ' ');
              const skeleton =
                item.formatting.skeleton === undefined
                  ? undefined
                  : str(
                      item.formatting.skeleton,
                      ICU_FORMAT_STYLE_PARITY_LIMITS.maxSelectorLength,
                      true,
                    )
                      .trim()
                      .replace(/^::\s*/, '')
                      .replace(/\s+/g, ' ');
              if (style !== undefined) countText(style);
              if (skeleton !== undefined) countText(skeleton);
              if (style === undefined && skeleton === undefined) throw new Error('invalid input');
              const formattedKind = kind as IcuFormatStyleKind;
              const key = pathKey(name, kind, path);
              retainFormat(formats, {
                key,
                name,
                kind: formattedKind,
                path: [...path],
                value: {
                  ...(style !== undefined ? { style } : {}),
                  ...(skeleton !== undefined ? { skeleton } : {}),
                  isDefault: false,
                },
              });
            } else throw new Error('invalid input');
          } else if (FORMATTED_KINDS.has(kind)) {
            const formattedKind = kind as IcuFormatStyleKind;
            const key = pathKey(name, kind, path);
            retainFormat(formats, {
              key,
              name,
              kind: formattedKind,
              path: [...path],
              value: { isDefault: true },
            });
          }
          if (item.branches !== undefined) {
            dense(item.branches);
            if (item.branches.length > ICU_FORMAT_STYLE_PARITY_LIMITS.maxBranchesPerArgument)
              throw new Error('resource limit');
            if (!BRANCHING_KINDS.has(kind) && item.branches.length > 0)
              unsupportedReason ??= 'unexpected-branches';
            for (const branch of item.branches) {
              count();
              if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);
              const selector = str(
                branch.selector,
                ICU_FORMAT_STYLE_PARITY_LIMITS.maxSelectorLength,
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
      formats,
      unavailableFormats,
    });
  }
  return result;
}

/** Compares formatting metadata for retained number/date/time arguments at identical branch paths. */
export function compareIcuFormatStyleParity(
  input: IcuFormatStyleParityInput,
): IcuFormatStyleParityResult {
  if (!plain(input)) throw new Error('invalid input');
  const targetLocale = str(input.targetLocale, ICU_FORMAT_STYLE_PARITY_LIMITS.maxLocaleLength);
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  const seen = new Set<object>([input]);
  const source = normalizeInventory(input.source, seen);
  const target = normalizeInventory(input.target, seen);
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_FORMAT_STYLE_PARITY_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const ids = new Set<string>();
  let requiredChars = 0;
  for (const rawId of input.requiredMessageIds) {
    const id = str(rawId, ICU_FORMAT_STYLE_PARITY_LIMITS.maxMessageIdLength, true);
    requiredChars += id.length;
    if (requiredChars > ICU_FORMAT_STYLE_PARITY_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    if (ids.has(id)) throw new Error('duplicate required message id');
    ids.add(id);
  }
  const diagnostics: IcuFormatStyleDiagnostic[] = [];
  const add = (d: IcuFormatStyleDiagnostic) => {
    if (diagnostics.length >= ICU_FORMAT_STYLE_PARITY_LIMITS.maxDiagnostics)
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
        ...counterpart.formats.keys(),
        ...counterpart.unavailableFormats.map((format) => format.key),
      ]);
      for (const format of observation.unavailableFormats) {
        if (!retainedKeys.has(format.key)) continue;
        add({
          code: 'format-metadata-unavailable',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          argument: format.name,
          argumentKind: format.kind,
          path: format.path,
          reason: `${side}-format-metadata-unavailable`,
        });
      }
    }
    const keys = [...new Set([...s.formats.keys(), ...t.formats.keys()])].sort(compare);
    for (const key of keys) {
      const sourceFormats = [...(s.formats.get(key) ?? [])].sort((a, b) =>
        compare(formatValueKey(a.value), formatValueKey(b.value)),
      );
      const targetFormats = [...(t.formats.get(key) ?? [])].sort((a, b) =>
        compare(formatValueKey(a.value), formatValueKey(b.value)),
      );
      if (
        s.unavailableFormats.some((format) => format.key === key) ||
        t.unavailableFormats.some((format) => format.key === key)
      )
        continue;
      const remainingTarget = [...targetFormats];
      const unmatchedSource: RetainedFormat[] = [];
      for (const format of sourceFormats) {
        const match = remainingTarget.findIndex(
          (candidate) => formatValueKey(candidate.value) === formatValueKey(format.value),
        );
        if (match >= 0) remainingTarget.splice(match, 1);
        else unmatchedSource.push(format);
      }
      const pairs = unmatchedSource.slice(0, remainingTarget.length).map((sf, index) => ({
        sf,
        tf: remainingTarget[index]!,
      }));
      for (const { sf, tf } of pairs) {
        if (sf.value.style !== tf.value.style)
          add({
            code: 'format-style-changed',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: sf.name,
            argumentKind: sf.kind,
            path: sf.path,
            ...(sf.value.style !== undefined ? { sourceStyle: sf.value.style } : {}),
            ...(tf.value.style !== undefined ? { targetStyle: tf.value.style } : {}),
            sourceDefault: sf.value.isDefault,
            targetDefault: tf.value.isDefault,
          });
        if (sf.value.skeleton !== tf.value.skeleton)
          add({
            code: 'format-skeleton-changed',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: sf.name,
            argumentKind: sf.kind,
            path: sf.path,
            ...(sf.value.skeleton !== undefined ? { sourceSkeleton: sf.value.skeleton } : {}),
            ...(tf.value.skeleton !== undefined ? { targetSkeleton: tf.value.skeleton } : {}),
            sourceDefault: sf.value.isDefault,
            targetDefault: tf.value.isDefault,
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
    validatorVersion: ICU_FORMAT_STYLE_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}

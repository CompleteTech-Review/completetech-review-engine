/** Offline check that translated ICU time skeletons preserve source time-zone fields. */

import type {
  FormatJsObservationStatus,
  FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';
import { ICU_FORMAT_STYLE_PARITY_LIMITS } from './icu-format-style-parity.js';

export const ICU_TIME_ZONE_FIELD_LOSS_VERSION = '1.0.0';

export const ICU_TIME_ZONE_FIELD_LOSS_LIMITS = {
  ...ICU_FORMAT_STYLE_PARITY_LIMITS,
} as const;

export type IcuTimeZoneFieldFamily = 'none' | 'named' | 'offset' | 'both';

export type IcuTimeZoneFieldLossMetadata =
  | { readonly status: 'unavailable'; readonly reason?: string }
  | { readonly status: 'available'; readonly style?: string; readonly skeleton?: string };

export interface IcuTimeZoneFieldLossArgument {
  readonly name: string;
  readonly kind:
    'time' | 'date' | 'number' | 'argument' | 'plural' | 'select' | 'selectordinal' | string;
  /** Omitted means default formatting. Unavailable means the parser did not expose metadata. */
  readonly formatting?: IcuTimeZoneFieldLossMetadata;
  readonly branches?: readonly IcuTimeZoneFieldLossBranch[];
}

export interface IcuTimeZoneFieldLossBranch {
  readonly selector: string;
  readonly arguments: readonly IcuTimeZoneFieldLossArgument[];
}

export interface IcuTimeZoneFieldLossObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly arguments?: readonly IcuTimeZoneFieldLossArgument[];
  readonly reason?: string;
}

export interface IcuTimeZoneFieldLossInput {
  readonly targetLocale: string;
  readonly source: readonly IcuTimeZoneFieldLossObservation[];
  readonly target: readonly IcuTimeZoneFieldLossObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type IcuTimeZoneFieldLossDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'format-metadata-unavailable'
  | 'time-zone-field-lost'
  | 'time-zone-field-family-changed';

export interface IcuTimeZoneFieldLossDiagnostic {
  readonly code: IcuTimeZoneFieldLossDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly path?: readonly string[];
  readonly sourceZoneFamily?: IcuTimeZoneFieldFamily;
  readonly targetZoneFamily?: IcuTimeZoneFieldFamily;
  readonly sourceZoneFields?: readonly string[];
  readonly targetZoneFields?: readonly string[];
  readonly sourceSkeleton?: string;
  readonly targetSkeleton?: string;
  readonly sourceStyle?: string;
  readonly targetStyle?: string;
  readonly sourceDefault?: boolean;
  readonly targetDefault?: boolean;
  readonly reason?: string;
}

export interface IcuTimeZoneFieldLossResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuTimeZoneFieldLossDiagnostic[];
}

interface ParsedZoneFields {
  readonly ok: true;
  readonly family: IcuTimeZoneFieldFamily;
  readonly fields: readonly string[];
}

interface UnparseableZoneFields {
  readonly ok: false;
  readonly reason: 'unterminated-quote';
}

type ZoneFieldParseResult = ParsedZoneFields | UnparseableZoneFields;

interface TimeFormatValue {
  readonly style?: string;
  readonly skeleton?: string;
  readonly isDefault: boolean;
  readonly zone?: ZoneFieldParseResult;
}

interface RetainedTimeFormat {
  readonly key: string;
  readonly name: string;
  readonly path: readonly string[];
  readonly value: TimeFormatValue;
}

interface NormalizedObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly reason?: string;
  readonly unsupportedReason?: string;
  readonly formats: Map<string, RetainedTimeFormat[]>;
  readonly unavailableFormats: RetainedTimeFormat[];
}

const FORMATTED_KINDS = new Set<string>(['number', 'date', 'time']);
const BRANCHING_KINDS = new Set<string>(['plural', 'select', 'selectordinal']);
const SUPPORTED_KINDS = new Set<string>(['argument', ...FORMATTED_KINDS, ...BRANCHING_KINDS]);

/**
 * CLDR / UTS #35 time-zone field symbols:
 * - Named zone: z (specific non-location), v (generic non-location), V (zone ID / exemplar city / generic location)
 * - Numeric offset: O (localized GMT), Z (RFC 822 / GMT / ISO offset), X (ISO offset with Z), x (ISO offset without Z)
 */
const NAMED_ZONE_SYMBOLS = new Set(['z', 'v', 'V']);
const OFFSET_ZONE_SYMBOLS = new Set(['O', 'Z', 'X', 'x']);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pathKey = (name: string, path: readonly string[]) => JSON.stringify([name, path]);

function isAsciiLetter(char: string): boolean {
  const code = char.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function parseSkeletonZoneFields(skeleton: string): ZoneFieldParseResult {
  const fields: string[] = [];
  let hasNamed = false;
  let hasOffset = false;
  let inQuote = false;
  let i = 0;

  while (i < skeleton.length) {
    const ch = skeleton[i]!;
    if (ch === "'") {
      if (i + 1 < skeleton.length && skeleton[i + 1] === "'") {
        i += 2;
        continue;
      }
      inQuote = !inQuote;
      i += 1;
      continue;
    }
    if (inQuote) {
      i += 1;
      continue;
    }
    if (isAsciiLetter(ch)) {
      let end = i + 1;
      while (end < skeleton.length && skeleton[end] === ch) end += 1;
      if (NAMED_ZONE_SYMBOLS.has(ch)) {
        hasNamed = true;
        fields.push(skeleton.slice(i, end));
      } else if (OFFSET_ZONE_SYMBOLS.has(ch)) {
        hasOffset = true;
        fields.push(skeleton.slice(i, end));
      }
      i = end;
      continue;
    }
    i += 1;
  }

  if (inQuote) return { ok: false, reason: 'unterminated-quote' };

  const uniqueFields = [...new Set(fields)].sort(compare);
  const family: IcuTimeZoneFieldFamily =
    hasNamed && hasOffset ? 'both' : hasNamed ? 'named' : hasOffset ? 'offset' : 'none';
  return { ok: true, family, fields: uniqueFields };
}

function retainFormat(
  formats: Map<string, RetainedTimeFormat[]>,
  format: RetainedTimeFormat,
): void {
  const group = formats.get(format.key);
  if (group) group.push(format);
  else formats.set(format.key, [format]);
}

function formatSignature(value: TimeFormatValue): string {
  if (value.zone && !value.zone.ok) return JSON.stringify(['unparseable', value.zone.reason]);
  return JSON.stringify([
    value.isDefault,
    value.style ?? null,
    value.skeleton !== undefined,
    value.zone?.family ?? null,
    value.zone?.fields ?? null,
  ]);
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
  const file = str(value.file, ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxFilePathLength);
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
  if (items.length > ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  let nodes = 0;
  let chars = 0;
  const count = () => {
    if (++nodes > ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxNodesPerInventory)
      throw new Error('resource limit');
  };
  const countText = (s: string) => {
    chars += s.length;
    if (chars > ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  const result = new Map<string, NormalizedObservation>();
  for (const raw of items) {
    count();
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    const id = str(raw.id, ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxMessageIdLength, true);
    countText(id);
    if (result.has(id)) throw new Error('duplicate message id');
    const loc = location(raw.location, seen);
    countText(loc.file);
    const status = raw.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported')
      throw new Error('invalid input');
    let reason: string | undefined;
    if (raw.reason !== undefined) {
      reason = str(raw.reason, ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxReasonLength, true);
      countText(reason);
    }
    let unsupportedReason: string | undefined;
    const formats = new Map<string, RetainedTimeFormat[]>();
    const unavailableFormats: RetainedTimeFormat[] = [];
    if (status === 'parsed') {
      const walk = (args: unknown, path: readonly string[], depth: number): void => {
        dense(args);
        if (depth > ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxNestingDepth)
          throw new Error('resource limit');
        if (args.length > ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxArgumentsPerNode)
          throw new Error('resource limit');
        for (const item of args) {
          count();
          if (!plain(item) || seen.has(item)) throw new Error('invalid input');
          seen.add(item);
          const name = str(item.name, ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxArgumentNameLength, true);
          const kind = str(item.kind, ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxArgumentNameLength, true);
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
                  str(
                    item.formatting.reason,
                    ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxReasonLength,
                    true,
                  ),
                );
              if (kind === 'time') {
                const key = pathKey(name, path);
                unavailableFormats.push({
                  key,
                  name,
                  path: [...path],
                  value: { isDefault: false },
                });
              }
            } else if (item.formatting.status === 'available') {
              const style =
                item.formatting.style === undefined
                  ? undefined
                  : str(
                      item.formatting.style,
                      ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxSelectorLength,
                      true,
                    )
                      .trim()
                      .replace(/\s+/g, ' ');
              const skeleton =
                item.formatting.skeleton === undefined
                  ? undefined
                  : str(
                      item.formatting.skeleton,
                      ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxSelectorLength,
                      true,
                    )
                      .trim()
                      .replace(/^::\s*/, '')
                      .replace(/\s+/g, ' ');
              if (style !== undefined) countText(style);
              if (skeleton !== undefined) countText(skeleton);
              if (style === undefined && skeleton === undefined) throw new Error('invalid input');
              if (kind === 'time') {
                const key = pathKey(name, path);
                retainFormat(formats, {
                  key,
                  name,
                  path: [...path],
                  value: {
                    ...(style !== undefined ? { style } : {}),
                    ...(skeleton !== undefined ? { skeleton } : {}),
                    ...(skeleton !== undefined ? { zone: parseSkeletonZoneFields(skeleton) } : {}),
                    isDefault: false,
                  },
                });
              }
            } else throw new Error('invalid input');
          } else if (kind === 'time') {
            const key = pathKey(name, path);
            retainFormat(formats, {
              key,
              name,
              path: [...path],
              value: { isDefault: true },
            });
          }
          if (item.branches !== undefined) {
            dense(item.branches);
            if (item.branches.length > ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxBranchesPerArgument)
              throw new Error('resource limit');
            if (!BRANCHING_KINDS.has(kind) && item.branches.length > 0)
              unsupportedReason ??= 'unexpected-branches';
            for (const branch of item.branches) {
              count();
              if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);
              const selector = str(
                branch.selector,
                ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxSelectorLength,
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

/**
 * Compares explicit time-zone fields in caller-parsed ICU time skeletons
 * across matching message IDs, time argument names, and selector branch paths.
 */
export function compareIcuTimeZoneFieldLoss(
  input: IcuTimeZoneFieldLossInput,
): IcuTimeZoneFieldLossResult {
  if (!plain(input)) throw new Error('invalid input');
  const targetLocale = str(input.targetLocale, ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxLocaleLength);
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  const seen = new Set<object>([input]);
  const source = normalizeInventory(input.source, seen);
  const target = normalizeInventory(input.target, seen);
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const ids = new Set<string>();
  let requiredChars = 0;
  for (const rawId of input.requiredMessageIds) {
    const id = str(rawId, ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxMessageIdLength, true);
    requiredChars += id.length;
    if (requiredChars > ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    if (ids.has(id)) throw new Error('duplicate required message id');
    ids.add(id);
  }

  const diagnostics: IcuTimeZoneFieldLossDiagnostic[] = [];
  const add = (d: IcuTimeZoneFieldLossDiagnostic) => {
    if (diagnostics.length >= ICU_TIME_ZONE_FIELD_LOSS_LIMITS.maxDiagnostics)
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
          path: format.path,
          reason: `${side}-format-metadata-unavailable`,
        });
      }
    }

    const keys = [...new Set([...s.formats.keys(), ...t.formats.keys()])].sort(compare);
    for (const key of keys) {
      if (
        s.unavailableFormats.some((format) => format.key === key) ||
        t.unavailableFormats.some((format) => format.key === key)
      )
        continue;

      const sourceFormats = [...(s.formats.get(key) ?? [])].sort((a, b) =>
        compare(formatSignature(a.value), formatSignature(b.value)),
      );
      const targetFormats = [...(t.formats.get(key) ?? [])].sort((a, b) =>
        compare(formatSignature(a.value), formatSignature(b.value)),
      );

      const remainingTarget = [...targetFormats];
      const unmatchedSource: RetainedTimeFormat[] = [];
      for (const format of sourceFormats) {
        const match = remainingTarget.findIndex(
          (candidate) => formatSignature(candidate.value) === formatSignature(format.value),
        );
        if (match >= 0) remainingTarget.splice(match, 1);
        else unmatchedSource.push(format);
      }

      const pairs = unmatchedSource.slice(0, remainingTarget.length).map((sf, index) => ({
        sf,
        tf: remainingTarget[index]!,
      }));

      for (const { sf, tf } of pairs) {
        const sZone = sf.value.zone;
        const tZone = tf.value.zone;

        if (sZone && !sZone.ok) {
          add({
            code: 'format-metadata-unavailable',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: sf.name,
            path: sf.path,
            reason: `source-skeleton-${sZone.reason}`,
          });
          continue;
        }
        if (tZone && !tZone.ok) {
          add({
            code: 'format-metadata-unavailable',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: sf.name,
            path: sf.path,
            reason: `target-skeleton-${tZone.reason}`,
          });
          continue;
        }

        // Source did not request an explicit time-zone display via skeleton.
        if (!sZone || sZone.family === 'none') continue;

        // Target uses a named style without an explicit skeleton; do not infer CLDR expansion.
        if (!tZone && !tf.value.isDefault) {
          add({
            code: 'format-metadata-unavailable',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: sf.name,
            path: sf.path,
            sourceZoneFamily: sZone.family,
            sourceZoneFields: sZone.fields,
            ...(sf.value.skeleton !== undefined ? { sourceSkeleton: sf.value.skeleton } : {}),
            ...(tf.value.style !== undefined ? { targetStyle: tf.value.style } : {}),
            sourceDefault: sf.value.isDefault,
            targetDefault: tf.value.isDefault,
            reason: 'target-skeleton-unavailable',
          });
          continue;
        }

        const targetFamily: IcuTimeZoneFieldFamily = tZone ? tZone.family : 'none';
        if (targetFamily === 'none') {
          add({
            code: 'time-zone-field-lost',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: sf.name,
            path: sf.path,
            sourceZoneFamily: sZone.family,
            targetZoneFamily: 'none',
            sourceZoneFields: sZone.fields,
            ...(tZone ? { targetZoneFields: tZone.fields } : {}),
            ...(sf.value.skeleton !== undefined ? { sourceSkeleton: sf.value.skeleton } : {}),
            ...(tf.value.skeleton !== undefined ? { targetSkeleton: tf.value.skeleton } : {}),
            sourceDefault: sf.value.isDefault,
            targetDefault: tf.value.isDefault,
          });
          continue;
        }

        const familySwitched =
          (sZone.family === 'named' && targetFamily === 'offset') ||
          (sZone.family === 'offset' && targetFamily === 'named') ||
          (sZone.family === 'both' && (targetFamily === 'named' || targetFamily === 'offset'));

        if (familySwitched) {
          add({
            code: 'time-zone-field-family-changed',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: sf.name,
            path: sf.path,
            sourceZoneFamily: sZone.family,
            targetZoneFamily: targetFamily,
            sourceZoneFields: sZone.fields,
            ...(tZone ? { targetZoneFields: tZone.fields } : {}),
            ...(sf.value.skeleton !== undefined ? { sourceSkeleton: sf.value.skeleton } : {}),
            ...(tf.value.skeleton !== undefined ? { targetSkeleton: tf.value.skeleton } : {}),
            sourceDefault: sf.value.isDefault,
            targetDefault: tf.value.isDefault,
          });
        }
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compare(a.messageId, b.messageId) ||
      compare(JSON.stringify(a.path), JSON.stringify(b.path)) ||
      compare(a.argument ?? '', b.argument ?? '') ||
      compare(a.code, b.code) ||
      compare(a.sourceZoneFamily ?? '', b.sourceZoneFamily ?? '') ||
      compare(a.targetZoneFamily ?? '', b.targetZoneFamily ?? '') ||
      compare(a.reason ?? '', b.reason ?? ''),
  );

  return {
    targetLocale,
    validatorVersion: ICU_TIME_ZONE_FIELD_LOSS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}

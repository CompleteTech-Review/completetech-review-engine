/** Offline semantic field-loss check for parsed ICU date and time skeletons. */

import type {
  FormatJsObservationStatus,
  FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';
import {
  ICU_FORMAT_STYLE_PARITY_LIMITS,
  type IcuFormatStyleParityInput,
} from './icu-format-style-parity.js';

export const ICU_DATE_FIELD_PRESERVATION_VERSION = '1.0.0';

export const ICU_DATE_FIELD_PRESERVATION_LIMITS = ICU_FORMAT_STYLE_PARITY_LIMITS;

export type IcuDateFieldKind = 'date' | 'time';

export type IcuDateSemanticField =
  | 'era'
  | 'year'
  | 'quarter'
  | 'month'
  | 'day'
  | 'weekday'
  | 'dayPeriod'
  | 'hour'
  | 'minute'
  | 'second'
  | 'fractionalSecond'
  | 'timeZone';

export type IcuDateFieldPreservationDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'format-metadata-unavailable'
  | 'date-style-uncertain'
  | 'unsupported-skeleton-field'
  | 'date-field-lost';

export interface IcuDateFieldPreservationDiagnostic {
  readonly code: IcuDateFieldPreservationDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly argumentKind?: IcuDateFieldKind;
  readonly path?: readonly string[];
  readonly sourceStyle?: string;
  readonly targetStyle?: string;
  readonly sourceSkeleton?: string;
  readonly targetSkeleton?: string;
  readonly sourceFields?: readonly IcuDateSemanticField[];
  readonly targetFields?: readonly IcuDateSemanticField[];
  readonly missingFields?: readonly IcuDateSemanticField[];
  readonly reason?: string;
}

export interface IcuDateFieldPreservationResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuDateFieldPreservationDiagnostic[];
}

interface FieldSpec {
  readonly field: IcuDateSemanticField;
  readonly min: number;
  readonly max: number;
  readonly allowed?: readonly number[];
}

const FIELD_ORDER: readonly IcuDateSemanticField[] = [
  'era',
  'year',
  'quarter',
  'month',
  'day',
  'weekday',
  'dayPeriod',
  'hour',
  'minute',
  'second',
  'fractionalSecond',
  'timeZone',
];

const FIELD_RANK = new Map<IcuDateSemanticField, number>(
  FIELD_ORDER.map((field, index) => [field, index]),
);

const FIELD_SPECS: Readonly<Record<string, FieldSpec>> = {
  G: { field: 'era', min: 1, max: 5 },
  y: { field: 'year', min: 1, max: 4 },
  Q: { field: 'quarter', min: 1, max: 5 },
  q: { field: 'quarter', min: 1, max: 5 },
  M: { field: 'month', min: 1, max: 5 },
  L: { field: 'month', min: 1, max: 5 },
  d: { field: 'day', min: 1, max: 2 },
  E: { field: 'weekday', min: 1, max: 6 },
  e: { field: 'weekday', min: 1, max: 6 },
  c: { field: 'weekday', min: 1, max: 6 },
  a: { field: 'dayPeriod', min: 1, max: 5 },
  h: { field: 'hour', min: 1, max: 2 },
  H: { field: 'hour', min: 1, max: 2 },
  K: { field: 'hour', min: 1, max: 2 },
  k: { field: 'hour', min: 1, max: 2 },
  m: { field: 'minute', min: 1, max: 2 },
  s: { field: 'second', min: 1, max: 2 },
  S: { field: 'fractionalSecond', min: 1, max: 6 },
  z: { field: 'timeZone', min: 1, max: 4 },
  Z: { field: 'timeZone', min: 1, max: 5 },
  O: { field: 'timeZone', min: 1, max: 4, allowed: [1, 4] },
  v: { field: 'timeZone', min: 1, max: 4, allowed: [1, 4] },
  V: { field: 'timeZone', min: 1, max: 4 },
  x: { field: 'timeZone', min: 1, max: 5 },
  X: { field: 'timeZone', min: 1, max: 5 },
};

const DATE_TIME_KINDS = new Set<string>(['date', 'time']);
const BRANCHING_KINDS = new Set<string>(['plural', 'select', 'selectordinal']);
const SUPPORTED_KINDS = new Set<string>(['argument', 'number', 'date', 'time', ...BRANCHING_KINDS]);
const INCONCLUSIVE_CODES = new Set<IcuDateFieldPreservationDiagnosticCode>([
  'unknown-message',
  'syntax-unavailable',
  'unsupported-syntax',
  'format-metadata-unavailable',
  'date-style-uncertain',
  'unsupported-skeleton-field',
]);

type ParsedSkeleton =
  | {
      readonly ok: true;
      readonly fields: readonly IcuDateSemanticField[];
      readonly fieldsKey: string;
    }
  | { readonly ok: false; readonly reason: string };

type DateEntry =
  | {
      readonly kind: 'skeleton';
      readonly skeleton: string;
      readonly fields: readonly IcuDateSemanticField[];
      readonly fieldsKey: string;
    }
  | { readonly kind: 'unsupported-skeleton'; readonly skeleton: string; readonly reason: string }
  | { readonly kind: 'named-style'; readonly style: string }
  | { readonly kind: 'default' }
  | { readonly kind: 'unavailable' };

interface RetainedDateGroup {
  readonly name: string;
  readonly argumentKind: IcuDateFieldKind;
  readonly path: readonly string[];
  readonly entries: DateEntry[];
}

interface NormalizedObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly reason?: string;
  readonly unsupportedReason?: string;
  readonly groups: Map<string, RetainedDateGroup>;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pathKey = (name: string, kind: string, path: readonly string[]): string =>
  JSON.stringify([name, kind, path]);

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
  const file = str(value.file, ICU_DATE_FIELD_PRESERVATION_LIMITS.maxFilePathLength);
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

function parseSkeleton(skeleton: string): ParsedSkeleton {
  if (!skeleton) return { ok: false, reason: 'empty-skeleton' };
  const fields = new Set<IcuDateSemanticField>();
  let index = 0;
  while (index < skeleton.length) {
    const ch = skeleton[index]!;
    if (ch === ' ') {
      index++;
      continue;
    }
    const spec = Object.hasOwn(FIELD_SPECS, ch) ? FIELD_SPECS[ch] : undefined;
    if (!spec) return { ok: false, reason: `unsupported-skeleton-field:${ch}` };
    let end = index + 1;
    while (end < skeleton.length && skeleton[end] === ch) end++;
    const width = end - index;
    const validWidth = spec.allowed
      ? spec.allowed.includes(width)
      : width >= spec.min && width <= spec.max;
    if (!validWidth) return { ok: false, reason: `unsupported-skeleton-width:${ch}` };
    if (fields.has(spec.field))
      return { ok: false, reason: `duplicate-skeleton-field:${spec.field}` };
    fields.add(spec.field);
    index = end;
  }
  if (fields.size === 0) return { ok: false, reason: 'empty-skeleton' };
  const ordered = [...fields].sort((a, b) => FIELD_RANK.get(a)! - FIELD_RANK.get(b)!);
  return { ok: true, fields: ordered, fieldsKey: JSON.stringify(ordered) };
}

function retainEntry(
  groups: Map<string, RetainedDateGroup>,
  name: string,
  argumentKind: IcuDateFieldKind,
  path: readonly string[],
  entry: DateEntry,
): void {
  const key = pathKey(name, argumentKind, path);
  const existing = groups.get(key);
  if (existing) existing.entries.push(entry);
  else groups.set(key, { name, argumentKind, path: [...path], entries: [entry] });
}

function normalizeInventory(items: unknown, seen: Set<object>): Map<string, NormalizedObservation> {
  dense(items);
  if (items.length > ICU_DATE_FIELD_PRESERVATION_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  let nodes = 0;
  let chars = 0;
  const count = () => {
    if (++nodes > ICU_DATE_FIELD_PRESERVATION_LIMITS.maxNodesPerInventory)
      throw new Error('resource limit');
  };
  const countText = (s: string) => {
    chars += s.length;
    if (chars > ICU_DATE_FIELD_PRESERVATION_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  const result = new Map<string, NormalizedObservation>();
  for (const raw of items) {
    count();
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    const id = str(raw.id, ICU_DATE_FIELD_PRESERVATION_LIMITS.maxMessageIdLength, true);
    countText(id);
    if (result.has(id)) throw new Error('duplicate message id');
    const loc = location(raw.location, seen);
    countText(loc.file);
    const status = raw.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported')
      throw new Error('invalid input');
    let reason: string | undefined;
    if (raw.reason !== undefined) {
      reason = str(raw.reason, ICU_DATE_FIELD_PRESERVATION_LIMITS.maxReasonLength, true);
      countText(reason);
    }
    let unsupportedReason: string | undefined;
    const groups = new Map<string, RetainedDateGroup>();
    const distinctNames = new Set<string>();
    if (status === 'parsed') {
      const walk = (args: unknown, path: readonly string[], depth: number): void => {
        dense(args);
        if (depth > ICU_DATE_FIELD_PRESERVATION_LIMITS.maxNestingDepth)
          throw new Error('resource limit');
        if (args.length > ICU_DATE_FIELD_PRESERVATION_LIMITS.maxArgumentsPerNode)
          throw new Error('resource limit');
        for (const item of args) {
          count();
          if (!plain(item) || seen.has(item)) throw new Error('invalid input');
          seen.add(item);
          const name = str(
            item.name,
            ICU_DATE_FIELD_PRESERVATION_LIMITS.maxArgumentNameLength,
            true,
          );
          const kind = str(
            item.kind,
            ICU_DATE_FIELD_PRESERVATION_LIMITS.maxArgumentNameLength,
            true,
          );
          countText(name);
          countText(kind);
          distinctNames.add(name);
          if (
            distinctNames.size > ICU_DATE_FIELD_PRESERVATION_LIMITS.maxDistinctArgumentsPerMessage
          )
            throw new Error('resource limit');
          if (!SUPPORTED_KINDS.has(kind)) unsupportedReason ??= 'unsupported-argument-kind';
          if (item.formatting !== undefined) {
            if (
              !(kind === 'number' || DATE_TIME_KINDS.has(kind)) ||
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
                    ICU_DATE_FIELD_PRESERVATION_LIMITS.maxReasonLength,
                    true,
                  ),
                );
              if (DATE_TIME_KINDS.has(kind))
                retainEntry(groups, name, kind as IcuDateFieldKind, path, { kind: 'unavailable' });
            } else if (item.formatting.status === 'available') {
              const style =
                item.formatting.style === undefined
                  ? undefined
                  : str(
                      item.formatting.style,
                      ICU_DATE_FIELD_PRESERVATION_LIMITS.maxSelectorLength,
                      true,
                    )
                      .trim()
                      .replace(/\s+/g, ' ');
              const skeleton =
                item.formatting.skeleton === undefined
                  ? undefined
                  : str(
                      item.formatting.skeleton,
                      ICU_DATE_FIELD_PRESERVATION_LIMITS.maxSelectorLength,
                      true,
                    )
                      .trim()
                      .replace(/^::\s*/, '')
                      .replace(/\s+/g, ' ');
              if (style !== undefined) countText(style);
              if (skeleton !== undefined) countText(skeleton);
              if (style === undefined && skeleton === undefined) throw new Error('invalid input');
              if (DATE_TIME_KINDS.has(kind)) {
                const argumentKind = kind as IcuDateFieldKind;
                if (style !== undefined) {
                  retainEntry(groups, name, argumentKind, path, { kind: 'named-style', style });
                } else {
                  const parsed = parseSkeleton(skeleton!);
                  retainEntry(
                    groups,
                    name,
                    argumentKind,
                    path,
                    parsed.ok
                      ? {
                          kind: 'skeleton',
                          skeleton: skeleton!,
                          fields: parsed.fields,
                          fieldsKey: parsed.fieldsKey,
                        }
                      : {
                          kind: 'unsupported-skeleton',
                          skeleton: skeleton!,
                          reason: parsed.reason,
                        },
                  );
                }
              }
            } else throw new Error('invalid input');
          } else if (DATE_TIME_KINDS.has(kind)) {
            retainEntry(groups, name, kind as IcuDateFieldKind, path, { kind: 'default' });
          }
          if (item.branches !== undefined) {
            dense(item.branches);
            if (item.branches.length > ICU_DATE_FIELD_PRESERVATION_LIMITS.maxBranchesPerArgument)
              throw new Error('resource limit');
            if (!BRANCHING_KINDS.has(kind) && item.branches.length > 0)
              unsupportedReason ??= 'unexpected-branches';
            for (const branch of item.branches) {
              count();
              if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);
              const selector = str(
                branch.selector,
                ICU_DATE_FIELD_PRESERVATION_LIMITS.maxSelectorLength,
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
      groups,
    });
  }
  return result;
}

type SkeletonEntry = Extract<DateEntry, { readonly kind: 'skeleton' }>;

/**
 * Checks semantic field loss in parsed ICU date and time skeletons across
 * required source and translated messages without formatting real dates or
 * assuming locale defaults.
 */
export function compareIcuDateFieldPreservation(
  input: IcuFormatStyleParityInput,
): IcuDateFieldPreservationResult {
  if (!plain(input)) throw new Error('invalid input');
  const targetLocale = str(input.targetLocale, ICU_DATE_FIELD_PRESERVATION_LIMITS.maxLocaleLength);
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  const seen = new Set<object>([input]);
  const source = normalizeInventory(input.source, seen);
  const target = normalizeInventory(input.target, seen);
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_DATE_FIELD_PRESERVATION_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const ids = new Set<string>();
  let requiredChars = 0;
  for (const rawId of input.requiredMessageIds) {
    const id = str(rawId, ICU_DATE_FIELD_PRESERVATION_LIMITS.maxMessageIdLength, true);
    requiredChars += id.length;
    if (requiredChars > ICU_DATE_FIELD_PRESERVATION_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    if (ids.has(id)) throw new Error('duplicate required message id');
    ids.add(id);
  }

  const diagnostics: IcuDateFieldPreservationDiagnostic[] = [];
  const add = (d: IcuDateFieldPreservationDiagnostic) => {
    if (diagnostics.length >= ICU_DATE_FIELD_PRESERVATION_LIMITS.maxDiagnostics)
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
        targetLocation: t!.location,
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
    const inconclusive = (o: NormalizedObservation) => {
      if (o.status === 'unavailable')
        add({
          code: 'syntax-unavailable',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          ...(o.reason !== undefined ? { reason: o.reason } : {}),
        });
      else if (o.status === 'unsupported' || o.unsupportedReason)
        add({
          code: 'unsupported-syntax',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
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
      if (s.status !== 'parsed' || s.unsupportedReason) inconclusive(s);
      if (t.status !== 'parsed' || t.unsupportedReason) inconclusive(t);
      continue;
    }

    const sharedKeys = [...s.groups.keys()].filter((key) => t.groups.has(key)).sort(compare);
    for (const key of sharedKeys) {
      const sg = s.groups.get(key)!;
      const tg = t.groups.get(key)!;
      const hasUncertain =
        sg.entries.some((entry) => entry.kind !== 'skeleton') ||
        tg.entries.some((entry) => entry.kind !== 'skeleton');
      if (hasUncertain) {
        for (const [side, group] of [
          ['source', sg],
          ['target', tg],
        ] as const) {
          for (const entry of group.entries) {
            if (entry.kind === 'unavailable')
              add({
                code: 'format-metadata-unavailable',
                messageId: id,
                sourceLocation: s.location,
                targetLocation: t.location,
                argument: group.name,
                argumentKind: group.argumentKind,
                path: group.path,
                reason: `${side}-format-metadata-unavailable`,
              });
            else if (entry.kind === 'named-style')
              add({
                code: 'date-style-uncertain',
                messageId: id,
                sourceLocation: s.location,
                targetLocation: t.location,
                argument: group.name,
                argumentKind: group.argumentKind,
                path: group.path,
                ...(side === 'source'
                  ? { sourceStyle: entry.style }
                  : { targetStyle: entry.style }),
                reason: `${side}-named-style-uncertain`,
              });
            else if (entry.kind === 'default')
              add({
                code: 'date-style-uncertain',
                messageId: id,
                sourceLocation: s.location,
                targetLocation: t.location,
                argument: group.name,
                argumentKind: group.argumentKind,
                path: group.path,
                reason: `${side}-default-format-uncertain`,
              });
            else if (entry.kind === 'unsupported-skeleton')
              add({
                code: 'unsupported-skeleton-field',
                messageId: id,
                sourceLocation: s.location,
                targetLocation: t.location,
                argument: group.name,
                argumentKind: group.argumentKind,
                path: group.path,
                ...(side === 'source'
                  ? { sourceSkeleton: entry.skeleton }
                  : { targetSkeleton: entry.skeleton }),
                reason: `${side}-${entry.reason}`,
              });
          }
        }
        continue;
      }

      const sortSkeletons = (entries: readonly DateEntry[]): SkeletonEntry[] =>
        (entries as readonly SkeletonEntry[])
          .slice()
          .sort((a, b) => compare(a.fieldsKey, b.fieldsKey) || compare(a.skeleton, b.skeleton));

      const sourceSkeletons = sortSkeletons(sg.entries);
      const remainingTarget = sortSkeletons(tg.entries);
      const unmatchedSource: SkeletonEntry[] = [];
      for (const sf of sourceSkeletons) {
        const match = remainingTarget.findIndex(
          (candidate) => candidate.fieldsKey === sf.fieldsKey,
        );
        if (match >= 0) remainingTarget.splice(match, 1);
        else unmatchedSource.push(sf);
      }

      const pairCount = Math.min(unmatchedSource.length, remainingTarget.length);
      for (let i = 0; i < pairCount; i++) {
        const sf = unmatchedSource[i]!;
        const tf = remainingTarget[i]!;
        const targetFieldSet = new Set(tf.fields);
        const missingFields = sf.fields.filter((field) => !targetFieldSet.has(field));
        if (missingFields.length > 0)
          add({
            code: 'date-field-lost',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: sg.name,
            argumentKind: sg.argumentKind,
            path: sg.path,
            sourceSkeleton: sf.skeleton,
            targetSkeleton: tf.skeleton,
            sourceFields: sf.fields,
            targetFields: tf.fields,
            missingFields,
          });
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compare(a.messageId, b.messageId) ||
      compare(JSON.stringify(a.path), JSON.stringify(b.path)) ||
      compare(a.argument ?? '', b.argument ?? '') ||
      compare(a.code, b.code) ||
      compare(a.reason ?? '', b.reason ?? '') ||
      compare(a.sourceSkeleton ?? '', b.sourceSkeleton ?? '') ||
      compare(a.targetSkeleton ?? '', b.targetSkeleton ?? ''),
  );

  const status = diagnostics.some((d) => INCONCLUSIVE_CODES.has(d.code))
    ? 'inconclusive'
    : 'checked';

  return {
    targetLocale,
    validatorVersion: ICU_DATE_FIELD_PRESERVATION_VERSION,
    evidenceLevel: 'static_tool',
    status,
    diagnostics,
  };
}

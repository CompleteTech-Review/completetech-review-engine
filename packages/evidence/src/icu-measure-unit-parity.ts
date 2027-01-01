/** Offline comparison of explicit ICU number-skeleton measure units across matching branches. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsObservationStatus,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_MEASURE_UNIT_PARITY_VERSION = '1.0.0';

export const ICU_MEASURE_UNIT_PARITY_LIMITS = {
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

export type IcuMeasureUnitFormatting =
  | { readonly status: 'unavailable'; readonly reason?: string }
  | { readonly status: 'available'; readonly style?: string; readonly skeleton?: string };

export interface IcuMeasureUnitBranch {
  readonly selector: string;
  readonly arguments: readonly IcuMeasureUnitArgument[];
}

export interface IcuMeasureUnitArgument {
  readonly name: string;
  readonly kind:
    'number' | 'date' | 'time' | 'argument' | 'plural' | 'select' | 'selectordinal' | string;
  /** Omitted means default formatting. Unavailable means the parser did not expose metadata. */
  readonly formatting?: IcuMeasureUnitFormatting;
  readonly branches?: readonly IcuMeasureUnitBranch[];
}

export interface IcuMeasureUnitObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly arguments?: readonly IcuMeasureUnitArgument[];
  readonly reason?: string;
}

export interface IcuMeasureUnitParityInput {
  readonly targetLocale: string;
  readonly source: readonly IcuMeasureUnitObservation[];
  readonly target: readonly IcuMeasureUnitObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type IcuMeasureUnitDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'format-metadata-unavailable'
  | 'missing-source-branch'
  | 'unsupported-compound-skeleton'
  | 'unit-removed'
  | 'unit-added'
  | 'unit-dimension-changed'
  | 'measure-unit-changed'
  | 'denominator-unit-changed';

export interface IcuMeasureUnitDiagnostic {
  readonly code: IcuMeasureUnitDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly path?: readonly string[];
  readonly sourceUnit?: string;
  readonly targetUnit?: string;
  readonly sourcePerUnit?: string;
  readonly targetPerUnit?: string;
  readonly reason?: string;
}

export interface IcuMeasureUnitParityResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuMeasureUnitDiagnostic[];
}

type ParsedUnit =
  | {
      readonly kind: 'ok';
      readonly measureUnit?: string;
      readonly dimension?: string;
      readonly perMeasureUnit?: string;
    }
  | { readonly kind: 'unsupported'; readonly reason: string };

interface RetainedUnit {
  readonly key: string;
  readonly name: string;
  readonly path: readonly string[];
  readonly unit: ParsedUnit;
}

interface NormalizedObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly reason?: string;
  readonly unsupportedReason?: string;
  readonly branchPaths: Map<string, readonly string[]>;
  readonly units: Map<string, RetainedUnit[]>;
  readonly unavailableUnits: RetainedUnit[];
}

const BRANCHING_KINDS = new Set<string>(['plural', 'select', 'selectordinal']);
const SUPPORTED_KINDS = new Set<string>(['argument', 'number', 'date', 'time', ...BRANCHING_KINDS]);
const UNIT_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const serializePath = (path: readonly string[]): string => JSON.stringify(path);
const argumentKey = (name: string, path: readonly string[]): string => JSON.stringify([name, path]);

function unitValueKey(unit: ParsedUnit): string {
  if (unit.kind === 'unsupported') return JSON.stringify(['unsupported', unit.reason]);
  return JSON.stringify(['ok', unit.measureUnit ?? null, unit.perMeasureUnit ?? null]);
}

function retainUnit(units: Map<string, RetainedUnit[]>, entry: RetainedUnit): void {
  const group = units.get(entry.key);
  if (group) group.push(entry);
  else units.set(entry.key, [entry]);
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
  const file = str(value.file, ICU_MEASURE_UNIT_PARITY_LIMITS.maxFilePathLength);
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

/**
 * Extracts explicit measure-unit and per-measure-unit tokens from an ICU number skeleton.
 * Single-quoted literals are skipped so translated text is never interpreted as unit tokens.
 * Width, precision, grouping, rounding, sign, and notation tokens are ignored.
 */
function parseMeasureUnitSkeleton(rawSkeleton: string): ParsedUnit {
  const skeleton = rawSkeleton.trim().replace(/^::\s*/, '');
  const tokens: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < skeleton.length; i++) {
    const ch = skeleton[i]!;
    if (ch === "'") {
      if (skeleton[i + 1] === "'") {
        i++;
        continue;
      }
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (inQuotes) return { kind: 'unsupported', reason: 'unterminated-quote' };
  if (current.length > 0) tokens.push(current);

  let measureUnit: string | undefined;
  let dimension: string | undefined;
  let perMeasureUnit: string | undefined;
  let hasConflictingUnitStem = false;

  for (const token of tokens) {
    if (token === 'measure-unit') {
      return { kind: 'unsupported', reason: 'malformed-measure-unit' };
    }
    if (token.startsWith('measure-unit/')) {
      if (measureUnit !== undefined) {
        return { kind: 'unsupported', reason: 'duplicate-measure-unit' };
      }
      const value = token.slice('measure-unit/'.length);
      if (!UNIT_ID_PATTERN.test(value)) {
        return { kind: 'unsupported', reason: 'malformed-measure-unit' };
      }
      if (value.includes('-and-')) {
        return { kind: 'unsupported', reason: 'compound-mixed-unit' };
      }
      measureUnit = value;
      dimension = value.slice(0, value.indexOf('-'));
      continue;
    }
    if (token === 'per-measure-unit') {
      return { kind: 'unsupported', reason: 'malformed-per-measure-unit' };
    }
    if (token.startsWith('per-measure-unit/')) {
      if (perMeasureUnit !== undefined) {
        return { kind: 'unsupported', reason: 'duplicate-per-measure-unit' };
      }
      const value = token.slice('per-measure-unit/'.length);
      if (!UNIT_ID_PATTERN.test(value)) {
        return { kind: 'unsupported', reason: 'malformed-per-measure-unit' };
      }
      if (value.includes('-and-') || value.includes('-per-')) {
        return { kind: 'unsupported', reason: 'compound-per-measure-unit' };
      }
      perMeasureUnit = value;
      continue;
    }
    if (
      token === 'currency' ||
      token.startsWith('currency/') ||
      token === 'percent' ||
      token === 'permille' ||
      token === 'usage' ||
      token.startsWith('usage/')
    ) {
      hasConflictingUnitStem = true;
    }
  }

  if (perMeasureUnit !== undefined && measureUnit === undefined) {
    return { kind: 'unsupported', reason: 'orphan-per-measure-unit' };
  }
  if (measureUnit !== undefined && perMeasureUnit !== undefined && measureUnit.includes('-per-')) {
    return { kind: 'unsupported', reason: 'compound-double-denominator' };
  }
  if (measureUnit !== undefined && hasConflictingUnitStem) {
    return { kind: 'unsupported', reason: 'conflicting-unit-token' };
  }

  return {
    kind: 'ok',
    ...(measureUnit !== undefined && dimension !== undefined ? { measureUnit, dimension } : {}),
    ...(perMeasureUnit !== undefined ? { perMeasureUnit } : {}),
  };
}

function normalizeInventory(items: unknown, seen: Set<object>): Map<string, NormalizedObservation> {
  dense(items);
  if (items.length > ICU_MEASURE_UNIT_PARITY_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  let nodes = 0;
  let chars = 0;
  const count = () => {
    if (++nodes > ICU_MEASURE_UNIT_PARITY_LIMITS.maxNodesPerInventory)
      throw new Error('resource limit');
  };
  const countText = (s: string) => {
    chars += s.length;
    if (chars > ICU_MEASURE_UNIT_PARITY_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  const result = new Map<string, NormalizedObservation>();
  for (const raw of items) {
    count();
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    const id = str(raw.id, ICU_MEASURE_UNIT_PARITY_LIMITS.maxMessageIdLength, true);
    countText(id);
    if (result.has(id)) throw new Error('duplicate message id');
    const loc = location(raw.location, seen);
    countText(loc.file);
    const status = raw.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported')
      throw new Error('invalid input');
    let reason: string | undefined;
    if (raw.reason !== undefined) {
      reason = str(raw.reason, ICU_MEASURE_UNIT_PARITY_LIMITS.maxReasonLength, true);
      countText(reason);
    }
    let unsupportedReason: string | undefined;
    const branchPaths = new Map<string, readonly string[]>();
    const units = new Map<string, RetainedUnit[]>();
    const unavailableUnits: RetainedUnit[] = [];
    const distinctNames = new Set<string>();
    if (status === 'parsed') {
      const walk = (args: unknown, path: readonly string[], depth: number): void => {
        dense(args);
        if (depth > ICU_MEASURE_UNIT_PARITY_LIMITS.maxNestingDepth)
          throw new Error('resource limit');
        if (args.length > ICU_MEASURE_UNIT_PARITY_LIMITS.maxArgumentsPerNode)
          throw new Error('resource limit');
        for (const item of args) {
          count();
          if (!plain(item) || seen.has(item)) throw new Error('invalid input');
          seen.add(item);
          const name = str(item.name, ICU_MEASURE_UNIT_PARITY_LIMITS.maxArgumentNameLength, true);
          const kind = str(item.kind, ICU_MEASURE_UNIT_PARITY_LIMITS.maxArgumentNameLength, true);
          countText(name);
          countText(kind);
          distinctNames.add(name);
          if (distinctNames.size > ICU_MEASURE_UNIT_PARITY_LIMITS.maxDistinctArgumentsPerMessage)
            throw new Error('resource limit');
          if (!SUPPORTED_KINDS.has(kind)) unsupportedReason ??= 'unsupported-argument-kind';
          if (kind === 'number') {
            const key = argumentKey(name, path);
            if (item.formatting !== undefined) {
              if (!plain(item.formatting) || seen.has(item.formatting))
                throw new Error('invalid input');
              seen.add(item.formatting);
              if (item.formatting.status === 'unavailable') {
                if (item.formatting.reason !== undefined)
                  countText(
                    str(
                      item.formatting.reason,
                      ICU_MEASURE_UNIT_PARITY_LIMITS.maxReasonLength,
                      true,
                    ),
                  );
                unavailableUnits.push({
                  key,
                  name,
                  path: [...path],
                  unit: { kind: 'ok' },
                });
              } else if (item.formatting.status === 'available') {
                const style =
                  item.formatting.style === undefined
                    ? undefined
                    : str(
                        item.formatting.style,
                        ICU_MEASURE_UNIT_PARITY_LIMITS.maxSelectorLength,
                        true,
                      );
                const skeleton =
                  item.formatting.skeleton === undefined
                    ? undefined
                    : str(
                        item.formatting.skeleton,
                        ICU_MEASURE_UNIT_PARITY_LIMITS.maxSelectorLength,
                        true,
                      );
                if (style !== undefined) countText(style);
                if (skeleton !== undefined) countText(skeleton);
                if (style === undefined && skeleton === undefined) throw new Error('invalid input');
                const parsed =
                  skeleton !== undefined
                    ? parseMeasureUnitSkeleton(skeleton)
                    : ({ kind: 'ok' } as const);
                retainUnit(units, {
                  key,
                  name,
                  path: [...path],
                  unit: parsed,
                });
              } else throw new Error('invalid input');
            } else {
              retainUnit(units, {
                key,
                name,
                path: [...path],
                unit: { kind: 'ok' },
              });
            }
          }
          if (item.branches !== undefined) {
            dense(item.branches);
            if (item.branches.length > ICU_MEASURE_UNIT_PARITY_LIMITS.maxBranchesPerArgument)
              throw new Error('resource limit');
            if (!BRANCHING_KINDS.has(kind) && item.branches.length > 0)
              unsupportedReason ??= 'unexpected-branches';
            const seenSelectors = new Set<string>();
            for (const branch of item.branches) {
              count();
              if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);
              const selector = str(
                branch.selector,
                ICU_MEASURE_UNIT_PARITY_LIMITS.maxSelectorLength,
                true,
              );
              countText(selector);
              if (seenSelectors.has(selector)) unsupportedReason ??= 'duplicate-branch-selector';
              seenSelectors.add(selector);
              const nextPath = [...path, name, selector];
              branchPaths.set(serializePath(nextPath), nextPath);
              walk(branch.arguments, nextPath, depth + 1);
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
      branchPaths,
      units,
      unavailableUnits,
    });
  }
  return result;
}

function isUnderPath(path: readonly string[], prefix: readonly string[]): boolean {
  if (path.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (path[i] !== prefix[i]) return false;
  }
  return true;
}

/**
 * Compares explicit ICU measure-unit and per-measure-unit tokens for matching number
 * argument occurrences within equivalent select, plural, or selectordinal branches.
 * Never converts values, downloads CLDR data, executes templates, or leaks raw translations.
 */
export function compareIcuMeasureUnitParity(
  input: IcuMeasureUnitParityInput,
): IcuMeasureUnitParityResult {
  if (!plain(input)) throw new Error('invalid input');
  const targetLocale = str(input.targetLocale, ICU_MEASURE_UNIT_PARITY_LIMITS.maxLocaleLength);
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  const seen = new Set<object>([input]);
  const source = normalizeInventory(input.source, seen);
  const target = normalizeInventory(input.target, seen);
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_MEASURE_UNIT_PARITY_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const ids = new Set<string>();
  let requiredChars = 0;
  for (const rawId of input.requiredMessageIds) {
    const id = str(rawId, ICU_MEASURE_UNIT_PARITY_LIMITS.maxMessageIdLength, true);
    requiredChars += id.length;
    if (requiredChars > ICU_MEASURE_UNIT_PARITY_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    if (ids.has(id)) throw new Error('duplicate required message id');
    ids.add(id);
  }

  const diagnostics: IcuMeasureUnitDiagnostic[] = [];
  const add = (d: IcuMeasureUnitDiagnostic) => {
    if (diagnostics.length >= ICU_MEASURE_UNIT_PARITY_LIMITS.maxDiagnostics)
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

    const missingSourceBranchPaths: (readonly string[])[] = [];
    for (const [pathKey, branchPath] of t.branchPaths) {
      if (!s.branchPaths.has(pathKey)) {
        missingSourceBranchPaths.push(branchPath);
        add({
          code: 'missing-source-branch',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          path: branchPath,
          reason: 'source-branch-missing',
        });
      }
    }

    const inMissingSourceBranch = (path: readonly string[]): boolean =>
      missingSourceBranchPaths.some((missing) => isUnderPath(path, missing));

    for (const [side, observation] of [
      ['source', s],
      ['target', t],
    ] as const) {
      const counterpart = side === 'source' ? t : s;
      const retainedKeys = new Set([
        ...counterpart.units.keys(),
        ...counterpart.unavailableUnits.map((entry) => entry.key),
      ]);
      for (const entry of observation.unavailableUnits) {
        if (!retainedKeys.has(entry.key) || inMissingSourceBranch(entry.path)) continue;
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

    const keys = [...new Set([...s.units.keys(), ...t.units.keys()])].sort(compare);
    for (const key of keys) {
      const sourceEntries = [...(s.units.get(key) ?? [])].sort((a, b) =>
        compare(unitValueKey(a.unit), unitValueKey(b.unit)),
      );
      const targetEntries = [...(t.units.get(key) ?? [])].sort((a, b) =>
        compare(unitValueKey(a.unit), unitValueKey(b.unit)),
      );
      const samplePath = sourceEntries[0]?.path ?? targetEntries[0]?.path ?? [];
      if (inMissingSourceBranch(samplePath)) continue;
      if (
        s.unavailableUnits.some((entry) => entry.key === key) ||
        t.unavailableUnits.some((entry) => entry.key === key)
      )
        continue;

      const remainingTarget = [...targetEntries];
      const unmatchedSource: RetainedUnit[] = [];
      for (const entry of sourceEntries) {
        const match = remainingTarget.findIndex(
          (candidate) => unitValueKey(candidate.unit) === unitValueKey(entry.unit),
        );
        if (match >= 0) remainingTarget.splice(match, 1);
        else unmatchedSource.push(entry);
      }

      const pairCount = Math.min(unmatchedSource.length, remainingTarget.length);
      for (let i = 0; i < pairCount; i++) {
        const sf = unmatchedSource[i]!;
        const tf = remainingTarget[i]!;
        const base = {
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          argument: sf.name,
          path: sf.path,
        };

        if (sf.unit.kind === 'unsupported') {
          add({
            ...base,
            code: 'unsupported-compound-skeleton',
            reason: `source-${sf.unit.reason}`,
          });
          continue;
        }
        if (tf.unit.kind === 'unsupported') {
          add({
            ...base,
            code: 'unsupported-compound-skeleton',
            reason: `target-${tf.unit.reason}`,
          });
          continue;
        }

        const su = sf.unit.measureUnit;
        const sd = sf.unit.dimension;
        const sp = sf.unit.perMeasureUnit;
        const tu = tf.unit.measureUnit;
        const td = tf.unit.dimension;
        const tp = tf.unit.perMeasureUnit;

        if (su !== undefined && tu === undefined) {
          add({
            ...base,
            code: 'unit-removed',
            sourceUnit: su,
            ...(sp !== undefined ? { sourcePerUnit: sp } : {}),
          });
        } else if (su === undefined && tu !== undefined) {
          add({
            ...base,
            code: 'unit-added',
            targetUnit: tu,
            ...(tp !== undefined ? { targetPerUnit: tp } : {}),
          });
        } else if (su !== undefined && tu !== undefined) {
          if (sd !== td) {
            add({
              ...base,
              code: 'unit-dimension-changed',
              sourceUnit: su,
              targetUnit: tu,
              ...(sp !== undefined ? { sourcePerUnit: sp } : {}),
              ...(tp !== undefined ? { targetPerUnit: tp } : {}),
            });
          } else if (su !== tu) {
            add({
              ...base,
              code: 'measure-unit-changed',
              sourceUnit: su,
              targetUnit: tu,
              ...(sp !== undefined ? { sourcePerUnit: sp } : {}),
              ...(tp !== undefined ? { targetPerUnit: tp } : {}),
            });
          }
          if (sp !== tp) {
            add({
              ...base,
              code: 'denominator-unit-changed',
              sourceUnit: su,
              targetUnit: tu,
              ...(sp !== undefined ? { sourcePerUnit: sp } : {}),
              ...(tp !== undefined ? { targetPerUnit: tp } : {}),
            });
          }
        }
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compare(a.messageId, b.messageId) ||
      compare(JSON.stringify(a.path ?? []), JSON.stringify(b.path ?? [])) ||
      compare(a.argument ?? '', b.argument ?? '') ||
      compare(a.code, b.code),
  );

  return {
    targetLocale,
    validatorVersion: ICU_MEASURE_UNIT_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}

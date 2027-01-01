/** Compare caller-parsed i18next interpolation observations without rendering resources. */

export const LOCALE_INTERPOLATION_ESCAPING_VERSION = '1.0.0';

export const LOCALE_INTERPOLATION_ESCAPING_LIMITS = {
  maxObservationsPerInventory: 5000,
  maxNamespaceLength: 256,
  maxKeyLength: 1024,
  maxLocaleLength: 128,
  maxFilePathLength: 1024,
  maxVariableLength: 1024,
  maxOccurrencesPerObservation: 5000,
  maxNodesPerInventory: 50000,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20000,
} as const;

export interface InterpolationSourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export type InterpolationEscaping = 'escaped' | 'unescaped';
export type InterpolationParseStatus = 'parsed' | 'unavailable' | 'unsupported';

export interface InterpolationOccurrence {
  readonly variable: string;
  readonly escaping: InterpolationEscaping;
  readonly location: InterpolationSourceLocation;
}

export interface InterpolationObservation {
  readonly namespace: string;
  readonly key: string;
  readonly locale: string;
  readonly status: InterpolationParseStatus;
  readonly location: InterpolationSourceLocation;
  readonly occurrences?: readonly InterpolationOccurrence[];
  readonly reason?: string;
}

export interface LocaleInterpolationEscapingInput {
  readonly sourceLocale: string;
  readonly targetLocale: string;
  readonly source: readonly InterpolationObservation[];
  readonly target: readonly InterpolationObservation[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
  /** Runtime i18next configuration is context only; this comparator never renders text. */
  readonly sourceEscapeValue: boolean | 'unknown';
  readonly targetEscapeValue: boolean | 'unknown';
}

export type LocaleInterpolationEscapingDiagnosticCode =
  | 'missing-key'
  | 'missing-source-key'
  | 'unknown-key'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'missing-variable'
  | 'added-variable'
  | 'changed-escaping'
  | 'global-setting-unknown';

export interface LocaleInterpolationEscapingDiagnostic {
  readonly code: LocaleInterpolationEscapingDiagnosticCode;
  readonly namespace?: string;
  readonly key?: string;
  readonly sourceLocale: string;
  readonly targetLocale: string;
  readonly variable?: string;
  readonly sourceLocation?: InterpolationSourceLocation;
  readonly targetLocation?: InterpolationSourceLocation;
  readonly sourceEscaping?: InterpolationEscaping;
  readonly targetEscaping?: InterpolationEscaping;
  readonly reason?: string;
}

export interface LocaleInterpolationEscapingResult {
  readonly sourceLocale: string;
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly LocaleInterpolationEscapingDiagnostic[];
}

interface NormalizedObservation extends InterpolationObservation {
  readonly occurrences: readonly InterpolationOccurrence[];
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function denseArray(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function boundedString(value: unknown, max: number, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

function location(value: unknown, seen: Set<object>): InterpolationSourceLocation {
  if (!plainObject(value) || seen.has(value) || Object.getOwnPropertySymbols(value).length) {
    throw new Error('invalid input');
  }
  seen.add(value);
  const file = boundedString(value.file, LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxFilePathLength);
  const line = value.line;
  const column = value.column;
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1)
    throw new Error('invalid input');
  if (
    column !== undefined &&
    (typeof column !== 'number' || !Number.isSafeInteger(column) || column < 1)
  ) {
    throw new Error('invalid input');
  }
  return column === undefined ? { file, line } : { file, line, column };
}

function inventory(
  raw: unknown,
  expectedLocale: string,
  seen: Set<object>,
): Map<string, NormalizedObservation> {
  denseArray(raw);
  if (raw.length > LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxObservationsPerInventory)
    throw new Error('resource limit');
  const result = new Map<string, NormalizedObservation>();
  let nodes = 0;
  let characters = 0;
  const count = (value: string) => {
    characters += value.length;
    if (characters > LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  for (const item of raw) {
    if (++nodes > LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxNodesPerInventory)
      throw new Error('resource limit');
    if (!plainObject(item) || seen.has(item) || Object.getOwnPropertySymbols(item).length)
      throw new Error('invalid input');
    seen.add(item);
    const namespace = boundedString(
      item.namespace,
      LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxNamespaceLength,
    );
    const key = boundedString(item.key, LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxKeyLength, true);
    const locale = boundedString(item.locale, LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxLocaleLength);
    if (locale !== expectedLocale) throw new Error('observation locale mismatch');
    count(namespace);
    count(key);
    count(locale);
    const identity = JSON.stringify([namespace, key]);
    if (result.has(identity)) throw new Error('duplicate observation');
    const status = item.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported')
      throw new Error('invalid input');
    const sourceLocation = location(item.location, seen);
    count(sourceLocation.file);
    let reason: string | undefined;
    if (item.reason !== undefined) {
      reason = boundedString(item.reason, 256, true);
      count(reason);
    }
    const occurrences: InterpolationOccurrence[] = [];
    if (status === 'parsed') {
      denseArray(item.occurrences);
      if (
        item.occurrences.length > LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxOccurrencesPerObservation
      )
        throw new Error('resource limit');
      for (const rawOccurrence of item.occurrences) {
        if (++nodes > LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxNodesPerInventory)
          throw new Error('resource limit');
        if (
          !plainObject(rawOccurrence) ||
          seen.has(rawOccurrence) ||
          Object.getOwnPropertySymbols(rawOccurrence).length
        )
          throw new Error('invalid input');
        seen.add(rawOccurrence);
        const variable = boundedString(
          rawOccurrence.variable,
          LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxVariableLength,
        );
        const escaping = rawOccurrence.escaping;
        if (escaping !== 'escaped' && escaping !== 'unescaped') throw new Error('invalid input');
        const occurrenceLocation = location(rawOccurrence.location, seen);
        count(variable);
        count(occurrenceLocation.file);
        occurrences.push({ variable, escaping, location: occurrenceLocation });
      }
    } else if (item.occurrences !== undefined) throw new Error('invalid input');
    result.set(identity, {
      namespace,
      key,
      locale,
      status,
      location: sourceLocation,
      occurrences,
      ...(reason === undefined ? {} : { reason }),
    });
  }
  return result;
}

function occurrenceCompare(a: InterpolationOccurrence, b: InterpolationOccurrence): number {
  return (
    compare(a.variable, b.variable) ||
    compare(a.escaping, b.escaping) ||
    compare(a.location.file, b.location.file) ||
    a.location.line - b.location.line ||
    (a.location.column ?? 0) - (b.location.column ?? 0)
  );
}

export function compareLocaleInterpolationEscaping(
  input: LocaleInterpolationEscapingInput,
): LocaleInterpolationEscapingResult {
  if (!plainObject(input) || Object.getOwnPropertySymbols(input).length)
    throw new Error('invalid input');
  const sourceLocale = boundedString(
    input.sourceLocale,
    LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxLocaleLength,
  );
  const targetLocale = boundedString(
    input.targetLocale,
    LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxLocaleLength,
  );
  if (
    sourceLocale === targetLocale ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean' ||
    (input.sourceEscapeValue !== true &&
      input.sourceEscapeValue !== false &&
      input.sourceEscapeValue !== 'unknown') ||
    (input.targetEscapeValue !== true &&
      input.targetEscapeValue !== false &&
      input.targetEscapeValue !== 'unknown')
  )
    throw new Error('invalid input');
  const seen = new Set<object>([input]);
  const source = inventory(input.source, sourceLocale, seen);
  const target = inventory(input.target, targetLocale, seen);
  const identities = new Set([...source.keys(), ...target.keys()]);
  const diagnostics: LocaleInterpolationEscapingDiagnostic[] = [];
  const append = (d: LocaleInterpolationEscapingDiagnostic) => {
    if (diagnostics.length >= LOCALE_INTERPOLATION_ESCAPING_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(d);
  };
  const ordered = [...identities].sort(compare);
  for (const id of ordered) {
    const from = source.get(id);
    const to = target.get(id);
    const identity = from ?? to!;
    const base = { namespace: identity.namespace, key: identity.key, sourceLocale, targetLocale };
    if (!from) {
      append({
        ...base,
        code: input.sourceComplete ? 'missing-source-key' : 'unknown-key',
        targetLocation: to!.location,
      });
      continue;
    }
    if (!to) {
      append({
        ...base,
        code: input.targetComplete ? 'missing-key' : 'unknown-key',
        sourceLocation: from.location,
      });
      continue;
    }
    if (from.status !== 'parsed' || to.status !== 'parsed') {
      append({
        ...base,
        code:
          from.status === 'unavailable' || to.status === 'unavailable'
            ? 'syntax-unavailable'
            : 'unsupported-syntax',
        sourceLocation: from.location,
        targetLocation: to.location,
        ...(from.reason || to.reason
          ? { reason: [from.reason, to.reason].filter(Boolean).join('; ').slice(0, 256) }
          : {}),
      });
      continue;
    }
    const byVariable = (items: readonly InterpolationOccurrence[]) => {
      const groups = new Map<string, InterpolationOccurrence[]>();
      for (const item of items) {
        const group = groups.get(item.variable) ?? [];
        group.push(item);
        groups.set(item.variable, group);
      }
      for (const group of groups.values()) group.sort(occurrenceCompare);
      return groups;
    };
    const left = byVariable(from.occurrences);
    const right = byVariable(to.occurrences);
    for (const variable of [...new Set([...left.keys(), ...right.keys()])].sort(compare)) {
      const a = left.get(variable) ?? [];
      const b = right.get(variable) ?? [];
      const paired = Math.min(a.length, b.length);
      for (let i = 0; i < paired; i++) {
        if (a[i]!.escaping !== b[i]!.escaping)
          append({
            ...base,
            code: 'changed-escaping',
            variable,
            sourceLocation: a[i]!.location,
            targetLocation: b[i]!.location,
            sourceEscaping: a[i]!.escaping,
            targetEscaping: b[i]!.escaping,
          });
      }
      for (let i = paired; i < a.length; i++)
        append({
          ...base,
          code: 'missing-variable',
          variable,
          sourceLocation: a[i]!.location,
          targetLocation: to.location,
          sourceEscaping: a[i]!.escaping,
        });
      for (let i = paired; i < b.length; i++)
        append({
          ...base,
          code: 'added-variable',
          variable,
          sourceLocation: from.location,
          targetLocation: b[i]!.location,
          targetEscaping: b[i]!.escaping,
        });
    }
  }
  if (input.sourceEscapeValue === 'unknown' || input.targetEscapeValue === 'unknown') {
    append({
      code: 'global-setting-unknown',
      sourceLocale,
      targetLocale,
      reason: `source=${input.sourceEscapeValue}; target=${input.targetEscapeValue}`,
    });
  }
  return {
    sourceLocale,
    targetLocale,
    validatorVersion: LOCALE_INTERPOLATION_ESCAPING_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}

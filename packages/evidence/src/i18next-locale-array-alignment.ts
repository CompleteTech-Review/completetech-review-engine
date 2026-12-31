import { compareLocaleResources } from './locale-resource-validation.js';

export const I18NEXT_LOCALE_ARRAY_ALIGNMENT_VERSION = '1.0.0';

export const I18NEXT_LOCALE_ARRAY_ALIGNMENT_LIMITS = {
  maxPathSegments: 32,
  maxStringLength: 100_000,
  maxArrayEntries: 5_000,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface I18nextLocaleArrayAlignmentInput {
  readonly file: string;
  readonly locale: string;
  readonly keyPath: readonly string[];
  readonly source: readonly string[];
  readonly target: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
  readonly interpolation: { readonly prefix: string; readonly suffix: string };
}

export type I18nextLocaleArrayAlignmentDiagnosticCode =
  | 'missing-entry'
  | 'extra-entry'
  | 'unknown-entry'
  | 'unsupported-syntax'
  | 'missing-variable'
  | 'added-variable';

export interface I18nextLocaleArrayAlignmentDiagnostic {
  readonly code: I18nextLocaleArrayAlignmentDiagnosticCode;
  readonly locale: string;
  readonly keyPath: readonly string[];
  readonly index: number;
  readonly variable?: string;
  readonly escaping?: 'escaped' | 'unescaped';
}

export interface I18nextLocaleArrayAlignmentResult {
  readonly file: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextLocaleArrayAlignmentDiagnostic[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function boundedString(value: unknown, maxLength: number, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > maxLength) throw new Error('resource limit');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

function validateArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  if (value.length > I18NEXT_LOCALE_ARRAY_ALIGNMENT_LIMITS.maxArrayEntries)
    throw new Error('resource limit');
  const entries: string[] = [];
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) throw new Error('invalid input');
    entries.push(
      boundedString(value[index], I18NEXT_LOCALE_ARRAY_ALIGNMENT_LIMITS.maxStringLength, true),
    );
  }
  for (const key of Object.keys(value)) {
    if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length)
      throw new Error('invalid input');
  }
  return entries;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const DIAGNOSTIC_ORDER: Readonly<Record<I18nextLocaleArrayAlignmentDiagnosticCode, number>> = {
  'missing-entry': 0,
  'extra-entry': 1,
  'unknown-entry': 2,
  'unsupported-syntax': 3,
  'missing-variable': 4,
  'added-variable': 5,
};

/** Compares only caller-identified ordered arrays of plain message strings. */
export function compareI18nextLocaleArrayAlignment(
  input: I18nextLocaleArrayAlignmentInput,
): I18nextLocaleArrayAlignmentResult {
  if (!isPlainObject(input)) throw new Error('invalid input');
  const file = boundedString(input.file, 1024);
  const locale = boundedString(input.locale, 128);
  if (
    !Array.isArray(input.keyPath) ||
    input.keyPath.length === 0 ||
    input.keyPath.length > I18NEXT_LOCALE_ARRAY_ALIGNMENT_LIMITS.maxPathSegments
  )
    throw new Error('invalid input');
  const keyPath = input.keyPath.map((segment) => boundedString(segment, 1024));
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  if (!isPlainObject(input.interpolation)) throw new Error('invalid input');
  const interpolation = {
    prefix: boundedString(input.interpolation.prefix, 128, true),
    suffix: boundedString(input.interpolation.suffix, 128, true),
  };
  const source = validateArray(input.source);
  const target = validateArray(input.target);
  const totalCharacters = [...keyPath, ...source, ...target, file, locale].reduce(
    (total, value) => total + value.length,
    0,
  );
  if (totalCharacters > I18NEXT_LOCALE_ARRAY_ALIGNMENT_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');

  const count = Math.max(source.length, target.length);
  const requiredKeys = Array.from({ length: count }, (_, index) => [String(index)]);
  const compared = compareLocaleResources({
    file,
    source: Object.fromEntries(source.map((message, index) => [String(index), message])),
    target: Object.fromEntries(target.map((message, index) => [String(index), message])),
    requiredKeys,
    sourceComplete: input.sourceComplete,
    targetComplete: input.targetComplete,
    interpolation,
  });

  const diagnostics: I18nextLocaleArrayAlignmentDiagnostic[] = compared.diagnostics.map((item) => {
    const index = Number(item.path[0]);
    const code: I18nextLocaleArrayAlignmentDiagnosticCode =
      item.code === 'missing-source-key'
        ? input.sourceComplete
          ? 'extra-entry'
          : 'unknown-entry'
        : item.code === 'missing-key'
          ? 'missing-entry'
          : item.code === 'unknown-key'
            ? 'unknown-entry'
            : item.code;
    return {
      code,
      locale,
      keyPath,
      index,
      ...(item.variable !== undefined ? { variable: item.variable } : {}),
      ...(item.escaping !== undefined ? { escaping: item.escaping } : {}),
    };
  });
  if (diagnostics.length > I18NEXT_LOCALE_ARRAY_ALIGNMENT_LIMITS.maxDiagnostics)
    throw new Error('resource limit');
  diagnostics.sort(
    (a, b) =>
      a.index - b.index ||
      DIAGNOSTIC_ORDER[a.code] - DIAGNOSTIC_ORDER[b.code] ||
      compareStrings(a.variable ?? '', b.variable ?? '') ||
      compareStrings(a.escaping ?? '', b.escaping ?? ''),
  );
  return {
    file,
    validatorVersion: I18NEXT_LOCALE_ARRAY_ALIGNMENT_VERSION,
    evidenceLevel: 'static_tool',
    status: diagnostics.some(
      (item) => item.code === 'unknown-entry' || item.code === 'unsupported-syntax',
    )
      ? 'inconclusive'
      : 'checked',
    diagnostics,
  };
}

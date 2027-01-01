/**
 * Offline completeness check for i18next ordinal plural resource families
 * using explicit base key paths and caller-supplied, versioned CLDR category
 * sets. Ordinary keys containing underscores are never guessed to be ordinal
 * messages. Supports standard `_ordinal_<category>` suffixes and optional,
 * caller-established cardinal fallback. Emits static_tool diagnostics without
 * translated content.
 */

import type { CldrPluralCategory, CldrPluralData } from './icu-plural-selectors.js';

export const I18NEXT_ORDINAL_COVERAGE_VERSION = '1.0.0';

export const I18NEXT_ORDINAL_COVERAGE_LIMITS = {
  maxNodesPerTree: 20_000,
  maxTreeDepth: 32,
  maxValueLength: 100_000,
  maxKeyLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxFamilies: 5_000,
  maxPathDepth: 32,
  maxPathSegmentLength: 1_024,
  maxTotalPathCharacters: 1_000_000,
  maxFilePathLength: 1_024,
  maxLocaleLength: 128,
  maxCldrVersionLength: 64,
  maxCategoriesPerSet: 16,
  maxLocalesInTable: 500,
  maxDiagnostics: 20_000,
} as const;

export interface I18nextOrdinalCoverageInput {
  readonly file: string;
  readonly targetLocale: string;
  readonly resource: unknown;
  readonly resourceComplete: boolean;
  readonly ordinalFamilies: readonly (readonly string[])[];
  readonly cldrData?: CldrPluralData;
  readonly cardinalFallback?: boolean;
  readonly pluralSeparator?: string;
}

export type I18nextOrdinalDiagnosticCode =
  | 'missing-locale-data'
  | 'missing-ordinal-variant'
  | 'unknown-ordinal-variant'
  | 'conflicting-category-data'
  | 'unsupported-syntax';

export interface I18nextOrdinalDiagnostic {
  readonly code: I18nextOrdinalDiagnosticCode;
  readonly file: string;
  readonly basePath?: readonly string[];
  readonly variantKey?: string;
  readonly category?: CldrPluralCategory;
  readonly reason?: string;
}

export type I18nextOrdinalCoverageStatus = 'checked' | 'inconclusive';

export interface I18nextOrdinalCoverageResult {
  readonly file: string;
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly cldrVersion?: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: I18nextOrdinalCoverageStatus;
  readonly diagnostics: readonly I18nextOrdinalDiagnostic[];
}

type Tree = { readonly [key: string]: string | Tree };

const CANONICAL_CLDR_ORDER: readonly CldrPluralCategory[] = [
  'zero',
  'one',
  'two',
  'few',
  'many',
  'other',
];

const VALID_CLDR_CATEGORIES = new Set<string>(CANONICAL_CLDR_ORDER);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function setsEqual(
  a: ReadonlySet<CldrPluralCategory>,
  b: ReadonlySet<CldrPluralCategory>,
): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  return true;
}

function assertDenseArray(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
  }
}

function readBoundedString(
  value: unknown,
  maxLength: number,
  requireTrimmedNonEmpty = true,
): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > maxLength) throw new Error('resource limit');
  if (requireTrimmedNonEmpty ? !value.trim() : !value) throw new Error('invalid input');
  return value;
}

function validateTree(root: unknown): asserts root is Tree {
  let nodes = 0;
  let characters = 0;
  const seen = new Set<object>();

  function visit(value: unknown, depth: number): void {
    if (++nodes > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxNodesPerTree) {
      throw new Error('resource limit');
    }
    if (depth > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxTreeDepth) {
      throw new Error('resource limit');
    }
    if (typeof value === 'string') {
      characters += value.length;
      if (
        value.length > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxValueLength ||
        characters > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxTotalCharacters
      ) {
        throw new Error('resource limit');
      }
      return;
    }
    if (!isPlainObject(value) || seen.has(value)) {
      throw new Error('invalid resource tree');
    }
    seen.add(value);
    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (
        !key ||
        key.length > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxKeyLength ||
        !descriptor.enumerable ||
        !('value' in descriptor)
      ) {
        throw new Error('invalid resource tree');
      }
      characters += key.length;
      if (characters > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxTotalCharacters) {
        throw new Error('resource limit');
      }
      visit(descriptor.value, depth + 1);
    }
  }

  if (!isPlainObject(root)) {
    throw new Error('invalid resource tree');
  }
  visit(root, 0);
}

function validateCategorySet(raw: unknown): ReadonlySet<CldrPluralCategory> {
  assertDenseArray(raw);
  if (raw.length === 0) throw new Error('invalid input');
  if (raw.length > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxCategoriesPerSet) {
    throw new Error('resource limit');
  }
  const categories = new Set<CldrPluralCategory>();
  for (const item of raw) {
    if (typeof item !== 'string' || !VALID_CLDR_CATEGORIES.has(item)) {
      throw new Error('invalid input');
    }
    categories.add(item as CldrPluralCategory);
  }
  if (!categories.has('other')) {
    throw new Error('invalid input');
  }
  return categories;
}

interface ValidatedCldrEntry {
  readonly cardinal: ReadonlySet<CldrPluralCategory>;
  readonly ordinal: ReadonlySet<CldrPluralCategory>;
}

function validateCldrData(
  raw: unknown,
  targetLocale: string,
  cardinalFallback: boolean,
): {
  readonly version: string;
  readonly entry?: ValidatedCldrEntry;
  readonly hasConflict: boolean;
} {
  const seen = new Set<object>();
  if (!isPlainObject(raw) || seen.has(raw)) throw new Error('invalid input');
  seen.add(raw);

  const version = readBoundedString(
    raw.version,
    I18NEXT_ORDINAL_COVERAGE_LIMITS.maxCldrVersionLength,
  );

  if (!isPlainObject(raw.locales) || seen.has(raw.locales)) throw new Error('invalid input');
  seen.add(raw.locales);

  const localeKeys = Object.keys(raw.locales);
  if (localeKeys.length > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxLocalesInTable) {
    throw new Error('resource limit');
  }

  const targetLower = targetLocale.toLowerCase();
  const caseMatches: ValidatedCldrEntry[] = [];
  let exactEntry: ValidatedCldrEntry | undefined;

  for (const key of localeKeys) {
    readBoundedString(key, I18NEXT_ORDINAL_COVERAGE_LIMITS.maxLocaleLength);
    const entry = raw.locales[key];
    if (!isPlainObject(entry) || seen.has(entry)) throw new Error('invalid input');
    seen.add(entry);

    const validatedCardinal = validateCategorySet(entry.cardinal);
    const validatedOrdinal = validateCategorySet(entry.ordinal);
    const validated: ValidatedCldrEntry = {
      cardinal: validatedCardinal,
      ordinal: validatedOrdinal,
    };

    if (key === targetLocale) {
      exactEntry = validated;
    } else if (key.toLowerCase() === targetLower) {
      caseMatches.push(validated);
    }
  }

  let hasConflict = false;
  if (exactEntry !== undefined) {
    for (const other of caseMatches) {
      const ordinalDiffers = !setsEqual(exactEntry.ordinal, other.ordinal);
      const cardinalDiffers = cardinalFallback && !setsEqual(exactEntry.cardinal, other.cardinal);
      if (ordinalDiffers || cardinalDiffers) {
        hasConflict = true;
        break;
      }
    }
  }

  return {
    version,
    ...(exactEntry !== undefined ? { entry: exactEntry } : {}),
    hasConflict,
  };
}

function validateOrdinalFamilies(raw: unknown): Map<string, readonly string[]> {
  if (!Array.isArray(raw)) throw new Error('invalid input');
  if (raw.length > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxFamilies) {
    throw new Error('resource limit');
  }

  const unique = new Map<string, readonly string[]>();
  let pathCharacters = 0;

  for (let i = 0; i < raw.length; i++) {
    if (!Object.hasOwn(raw, i)) throw new Error('invalid input');
    const path = raw[i];
    if (
      !Array.isArray(path) ||
      path.length === 0 ||
      path.length > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxPathDepth
    ) {
      throw new Error('invalid path');
    }
    const copy: string[] = [];
    for (let j = 0; j < path.length; j++) {
      if (!Object.hasOwn(path, j)) throw new Error('invalid path');
      const segment = path[j];
      if (
        typeof segment !== 'string' ||
        !segment ||
        segment.length > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxPathSegmentLength
      ) {
        throw new Error('invalid path');
      }
      pathCharacters += segment.length;
      if (pathCharacters > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxTotalPathCharacters) {
        throw new Error('resource limit');
      }
      copy.push(segment);
    }
    unique.set(JSON.stringify(copy), copy);
  }

  return unique;
}

function lookupParent(
  tree: Tree,
  parentPath: readonly string[],
):
  | { readonly kind: 'object'; readonly node: Tree }
  | { readonly kind: 'missing' }
  | { readonly kind: 'not-object' } {
  let current: string | Tree = tree;
  for (const segment of parentPath) {
    if (typeof current === 'string') {
      return { kind: 'not-object' };
    }
    if (!Object.hasOwn(current, segment)) {
      return { kind: 'missing' };
    }
    current = current[segment]!;
  }
  return typeof current === 'string' ? { kind: 'not-object' } : { kind: 'object', node: current };
}

export function checkI18nextOrdinalCoverage(
  input: I18nextOrdinalCoverageInput,
): I18nextOrdinalCoverageResult {
  if (!isPlainObject(input) || typeof input.resourceComplete !== 'boolean') {
    throw new Error('invalid input');
  }

  const cardinalFallback = input.cardinalFallback ?? false;
  if (typeof cardinalFallback !== 'boolean') {
    throw new Error('invalid input');
  }

  let pluralSeparator = '_';
  if (input.pluralSeparator !== undefined) {
    if (typeof input.pluralSeparator !== 'string') {
      throw new Error('invalid input');
    }
    if (input.pluralSeparator.length > I18NEXT_ORDINAL_COVERAGE_LIMITS.maxKeyLength) {
      throw new Error('resource limit');
    }
    pluralSeparator = input.pluralSeparator;
  }

  const file = readBoundedString(input.file, I18NEXT_ORDINAL_COVERAGE_LIMITS.maxFilePathLength);
  const targetLocale = readBoundedString(
    input.targetLocale,
    I18NEXT_ORDINAL_COVERAGE_LIMITS.maxLocaleLength,
  );

  validateTree(input.resource);
  const families = validateOrdinalFamilies(input.ordinalFamilies);

  let cldrVersion: string | undefined;
  let cldrEntry: ValidatedCldrEntry | undefined;
  let hasConflict = false;

  if (input.cldrData !== undefined) {
    const validatedCldr = validateCldrData(input.cldrData, targetLocale, cardinalFallback);
    cldrVersion = validatedCldr.version;
    cldrEntry = validatedCldr.entry;
    hasConflict = validatedCldr.hasConflict;
  }

  const diagnostics: I18nextOrdinalDiagnostic[] = [];
  let inconclusive = false;

  const append = (diagnostic: I18nextOrdinalDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_ORDINAL_COVERAGE_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };

  if (pluralSeparator !== '_') {
    append({
      code: 'unsupported-syntax',
      file,
      reason: 'unsupported-plural-separator',
    });

    return {
      file,
      targetLocale,
      validatorVersion: I18NEXT_ORDINAL_COVERAGE_VERSION,
      ...(cldrVersion !== undefined ? { cldrVersion } : {}),
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }

  if (cldrEntry === undefined) {
    append({
      code: 'missing-locale-data',
      file,
      reason:
        input.cldrData === undefined ? 'cldr-data-missing' : 'target-locale-missing-in-cldr-data',
    });

    return {
      file,
      targetLocale,
      validatorVersion: I18NEXT_ORDINAL_COVERAGE_VERSION,
      ...(cldrVersion !== undefined ? { cldrVersion } : {}),
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }

  if (hasConflict) {
    append({
      code: 'conflicting-category-data',
      file,
      reason: 'conflicting-locale-categories',
    });

    return {
      file,
      targetLocale,
      validatorVersion: I18NEXT_ORDINAL_COVERAGE_VERSION,
      ...(cldrVersion !== undefined ? { cldrVersion } : {}),
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }

  const requiredOrdinal = cldrEntry.ordinal;
  const requiredCardinal = cldrEntry.cardinal;
  const sortedFamilies = [...families.entries()].sort(([a], [b]) => compareStrings(a, b));

  for (const [, basePath] of sortedFamilies) {
    const parentPath = basePath.slice(0, -1);
    const baseKey = basePath[basePath.length - 1]!;
    const parent = lookupParent(input.resource, parentPath);

    if (parent.kind === 'not-object') {
      inconclusive = true;
      append({
        code: 'unsupported-syntax',
        file,
        basePath,
        reason: 'parent-not-object',
      });
      continue;
    }

    for (const category of CANONICAL_CLDR_ORDER) {
      const required = requiredOrdinal.has(category);
      const isOptionalZero = category === 'zero' && !required;
      if (!required && !isOptionalZero) {
        continue;
      }

      const variantKey = `${baseKey}_ordinal_${category}`;
      const hasOrdinalVariant = parent.kind === 'object' && Object.hasOwn(parent.node, variantKey);

      if (hasOrdinalVariant) {
        if (parent.kind === 'object' && typeof parent.node[variantKey] !== 'string') {
          inconclusive = true;
          append({
            code: 'unsupported-syntax',
            file,
            basePath,
            variantKey,
            category,
            reason: 'non-string-ordinal-variant',
          });
        }
        continue;
      }

      if (!required) {
        continue;
      }

      if (cardinalFallback && requiredCardinal.has(category)) {
        const fallbackKey = `${baseKey}_${category}`;
        const hasFallbackVariant =
          parent.kind === 'object' && Object.hasOwn(parent.node, fallbackKey);
        if (hasFallbackVariant) {
          if (parent.kind === 'object' && typeof parent.node[fallbackKey] !== 'string') {
            inconclusive = true;
            append({
              code: 'unsupported-syntax',
              file,
              basePath,
              variantKey: fallbackKey,
              category,
              reason: 'non-string-cardinal-fallback-variant',
            });
          }
          continue;
        }
      }

      if (input.resourceComplete) {
        append({
          code: 'missing-ordinal-variant',
          file,
          basePath,
          variantKey,
          category,
        });
      } else {
        inconclusive = true;
        append({
          code: 'unknown-ordinal-variant',
          file,
          basePath,
          variantKey,
          category,
        });
      }
    }
  }

  return {
    file,
    targetLocale,
    validatorVersion: I18NEXT_ORDINAL_COVERAGE_VERSION,
    ...(cldrVersion !== undefined ? { cldrVersion } : {}),
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}

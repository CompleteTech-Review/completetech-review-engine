/**
 * Offline completeness check for i18next cardinal plural resource families
 * using explicit base key paths and caller-supplied, versioned CLDR category
 * sets. Ordinary keys containing underscores are never guessed to be plural
 * messages. Emits static_tool diagnostics without translated content.
 */

import type { CldrPluralCategory, CldrPluralData } from './icu-plural-selectors.js';

export const I18NEXT_PLURAL_COVERAGE_VERSION = '1.0.0';

export const I18NEXT_PLURAL_COVERAGE_LIMITS = {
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

export interface I18nextPluralCoverageInput {
  readonly file: string;
  readonly targetLocale: string;
  readonly resource: unknown;
  readonly resourceComplete: boolean;
  readonly pluralFamilies: readonly (readonly string[])[];
  readonly cldrData?: CldrPluralData;
}

export type I18nextPluralDiagnosticCode =
  | 'missing-locale-data'
  | 'missing-plural-variant'
  | 'unknown-plural-variant'
  | 'unsupported-syntax';

export interface I18nextPluralDiagnostic {
  readonly code: I18nextPluralDiagnosticCode;
  readonly file: string;
  readonly basePath?: readonly string[];
  readonly variantKey?: string;
  readonly category?: CldrPluralCategory;
  readonly reason?: string;
}

export type I18nextPluralCoverageStatus = 'checked' | 'inconclusive';

export interface I18nextPluralCoverageResult {
  readonly file: string;
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly cldrVersion?: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: I18nextPluralCoverageStatus;
  readonly diagnostics: readonly I18nextPluralDiagnostic[];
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
    if (++nodes > I18NEXT_PLURAL_COVERAGE_LIMITS.maxNodesPerTree) {
      throw new Error('resource limit');
    }
    if (depth > I18NEXT_PLURAL_COVERAGE_LIMITS.maxTreeDepth) {
      throw new Error('resource limit');
    }
    if (typeof value === 'string') {
      characters += value.length;
      if (
        value.length > I18NEXT_PLURAL_COVERAGE_LIMITS.maxValueLength ||
        characters > I18NEXT_PLURAL_COVERAGE_LIMITS.maxTotalCharacters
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
        key.length > I18NEXT_PLURAL_COVERAGE_LIMITS.maxKeyLength ||
        !descriptor.enumerable ||
        !('value' in descriptor)
      ) {
        throw new Error('invalid resource tree');
      }
      characters += key.length;
      if (characters > I18NEXT_PLURAL_COVERAGE_LIMITS.maxTotalCharacters) {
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
  if (raw.length > I18NEXT_PLURAL_COVERAGE_LIMITS.maxCategoriesPerSet) {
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

function validateCldrData(
  raw: unknown,
  targetLocale: string,
): { readonly version: string; readonly cardinal?: ReadonlySet<CldrPluralCategory> } {
  const seen = new Set<object>();
  if (!isPlainObject(raw) || seen.has(raw)) throw new Error('invalid input');
  seen.add(raw);

  const version = readBoundedString(
    raw.version,
    I18NEXT_PLURAL_COVERAGE_LIMITS.maxCldrVersionLength,
  );

  if (!isPlainObject(raw.locales) || seen.has(raw.locales)) throw new Error('invalid input');
  seen.add(raw.locales);

  const localeKeys = Object.keys(raw.locales);
  if (localeKeys.length > I18NEXT_PLURAL_COVERAGE_LIMITS.maxLocalesInTable) {
    throw new Error('resource limit');
  }

  let cardinal: ReadonlySet<CldrPluralCategory> | undefined;
  for (const key of localeKeys) {
    readBoundedString(key, I18NEXT_PLURAL_COVERAGE_LIMITS.maxLocaleLength);
    const entry = raw.locales[key];
    if (!isPlainObject(entry) || seen.has(entry)) throw new Error('invalid input');
    seen.add(entry);

    const validatedCardinal = validateCategorySet(entry.cardinal);
    validateCategorySet(entry.ordinal);
    if (key === targetLocale) {
      cardinal = validatedCardinal;
    }
  }

  return {
    version,
    ...(cardinal !== undefined ? { cardinal } : {}),
  };
}

function validatePluralFamilies(raw: unknown): Map<string, readonly string[]> {
  if (!Array.isArray(raw)) throw new Error('invalid input');
  if (raw.length > I18NEXT_PLURAL_COVERAGE_LIMITS.maxFamilies) {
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
      path.length > I18NEXT_PLURAL_COVERAGE_LIMITS.maxPathDepth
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
        segment.length > I18NEXT_PLURAL_COVERAGE_LIMITS.maxPathSegmentLength
      ) {
        throw new Error('invalid path');
      }
      pathCharacters += segment.length;
      if (pathCharacters > I18NEXT_PLURAL_COVERAGE_LIMITS.maxTotalPathCharacters) {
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

export function checkI18nextPluralCoverage(
  input: I18nextPluralCoverageInput,
): I18nextPluralCoverageResult {
  if (!isPlainObject(input) || typeof input.resourceComplete !== 'boolean') {
    throw new Error('invalid input');
  }

  const file = readBoundedString(input.file, I18NEXT_PLURAL_COVERAGE_LIMITS.maxFilePathLength);
  const targetLocale = readBoundedString(
    input.targetLocale,
    I18NEXT_PLURAL_COVERAGE_LIMITS.maxLocaleLength,
  );

  validateTree(input.resource);
  const families = validatePluralFamilies(input.pluralFamilies);

  let cldrVersion: string | undefined;
  let requiredCategories: ReadonlySet<CldrPluralCategory> | undefined;

  if (input.cldrData !== undefined) {
    const validatedCldr = validateCldrData(input.cldrData, targetLocale);
    cldrVersion = validatedCldr.version;
    requiredCategories = validatedCldr.cardinal;
  }

  const diagnostics: I18nextPluralDiagnostic[] = [];
  let inconclusive = false;

  const append = (diagnostic: I18nextPluralDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_PLURAL_COVERAGE_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };

  if (requiredCategories === undefined) {
    append({
      code: 'missing-locale-data',
      file,
      reason:
        input.cldrData === undefined ? 'cldr-data-missing' : 'target-locale-missing-in-cldr-data',
    });

    return {
      file,
      targetLocale,
      validatorVersion: I18NEXT_PLURAL_COVERAGE_VERSION,
      ...(cldrVersion !== undefined ? { cldrVersion } : {}),
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }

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
      const required = requiredCategories.has(category);
      const isOptionalZero = category === 'zero' && !required;
      if (!required && !isOptionalZero) {
        continue;
      }

      const variantKey = `${baseKey}_${category}`;
      const hasVariant = parent.kind === 'object' && Object.hasOwn(parent.node, variantKey);

      if (!hasVariant) {
        if (required) {
          if (input.resourceComplete) {
            append({
              code: 'missing-plural-variant',
              file,
              basePath,
              variantKey,
              category,
            });
          } else {
            inconclusive = true;
            append({
              code: 'unknown-plural-variant',
              file,
              basePath,
              variantKey,
              category,
            });
          }
        }
        continue;
      }

      if (parent.kind === 'object' && typeof parent.node[variantKey] !== 'string') {
        inconclusive = true;
        append({
          code: 'unsupported-syntax',
          file,
          basePath,
          variantKey,
          category,
          reason: 'non-string-plural-variant',
        });
      }
    }
  }

  return {
    file,
    targetLocale,
    validatorVersion: I18NEXT_PLURAL_COVERAGE_VERSION,
    ...(cldrVersion !== undefined ? { cldrVersion } : {}),
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}

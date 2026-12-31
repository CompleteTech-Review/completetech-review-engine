/**
 * Offline assessment of ICU MessageFormat plural/selectordinal branch coverage
 * when pinned CLDR data changes between two explicit versions for the same
 * locale while parsed FormatJS translations remain unchanged.
 */

import type {
  FormatJsMessageObservation,
  FormatJsObservationStatus,
  FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';
import {
  ICU_PLURAL_SELECTOR_LIMITS,
  type CldrPluralCategory,
  type CldrPluralData,
  type IcuPluralCheckStatus,
  type IcuPluralKind,
} from './icu-plural-selectors.js';

export const ICU_CLDR_UPGRADE_COVERAGE_VERSION = '1.0.0';

export const ICU_CLDR_UPGRADE_COVERAGE_LIMITS = {
  ...ICU_PLURAL_SELECTOR_LIMITS,
} as const;

export interface IcuCldrUpgradeCoverageInput {
  readonly targetLocale: string;
  readonly target: readonly FormatJsMessageObservation[];
  readonly previousCldrData?: CldrPluralData;
  readonly nextCldrData?: CldrPluralData;
}

export type IcuCldrUpgradeDiagnosticCode =
  | 'missing-locale-data'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'newly-applicable-category-fallback'
  | 'missing-other-branch';

export interface IcuCldrUpgradeDiagnostic {
  readonly code: IcuCldrUpgradeDiagnosticCode;
  readonly messageId?: string;
  readonly location?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly argumentKind?: IcuPluralKind;
  readonly category?: CldrPluralCategory;
  readonly path?: readonly string[];
  readonly reason?: string;
}

export interface IcuCldrUpgradeCategoryChanges {
  readonly cardinal: readonly CldrPluralCategory[];
  readonly ordinal: readonly CldrPluralCategory[];
}

export interface IcuCldrUpgradeCoverageResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly previousCldrVersion?: string;
  readonly nextCldrVersion?: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: IcuPluralCheckStatus;
  readonly addedCategories: IcuCldrUpgradeCategoryChanges;
  readonly diagnostics: readonly IcuCldrUpgradeDiagnostic[];
}

const CANONICAL_CLDR_CATEGORIES: readonly CldrPluralCategory[] = [
  'zero',
  'one',
  'two',
  'few',
  'many',
  'other',
];

const VALID_CLDR_CATEGORIES = new Set<string>(CANONICAL_CLDR_CATEGORIES);

const SUPPORTED_KINDS = new Set<string>([
  'argument',
  'number',
  'date',
  'time',
  'plural',
  'select',
  'selectordinal',
]);

const BRANCHING_KINDS = new Set<string>(['plural', 'select', 'selectordinal']);

interface NormalizedBranch {
  readonly selector: string;
  readonly arguments: readonly NormalizedArgument[];
}

interface NormalizedArgument {
  readonly name: string;
  readonly kind: string;
  readonly branches?: readonly NormalizedBranch[];
}

interface NormalizedObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly reason?: string;
  readonly unsupportedReason?: string;
  readonly arguments: readonly NormalizedArgument[];
}

interface NormalizedRuleSet {
  readonly cardinal: ReadonlySet<CldrPluralCategory>;
  readonly ordinal: ReadonlySet<CldrPluralCategory>;
}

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

function validateLocation(raw: unknown, seen: Set<object>): FormatJsSourceLocation {
  if (!isPlainObject(raw) || seen.has(raw)) throw new Error('invalid input');
  seen.add(raw);
  const file = readBoundedString(raw.file, ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxFilePathLength);
  if (typeof raw.line !== 'number' || !Number.isSafeInteger(raw.line) || raw.line < 1) {
    throw new Error('invalid input');
  }
  if (raw.column !== undefined) {
    if (typeof raw.column !== 'number' || !Number.isSafeInteger(raw.column) || raw.column < 1) {
      throw new Error('invalid input');
    }
    return { file, line: raw.line, column: raw.column };
  }
  return { file, line: raw.line };
}

function validateCategorySet(raw: unknown): ReadonlySet<CldrPluralCategory> {
  assertDenseArray(raw);
  if (raw.length === 0) throw new Error('invalid input');
  if (raw.length > ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxCategoriesPerSet) {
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
): { readonly version: string; readonly targetRules?: NormalizedRuleSet } {
  const seen = new Set<object>();
  if (!isPlainObject(raw) || seen.has(raw)) throw new Error('invalid input');
  seen.add(raw);

  const version = readBoundedString(
    raw.version,
    ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxCldrVersionLength,
  );

  if (!isPlainObject(raw.locales) || seen.has(raw.locales)) throw new Error('invalid input');
  seen.add(raw.locales);

  const localeKeys = Object.keys(raw.locales);
  if (localeKeys.length > ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxLocalesInTable) {
    throw new Error('resource limit');
  }

  let targetRules: NormalizedRuleSet | undefined;
  for (const key of localeKeys) {
    readBoundedString(key, ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxLocaleLength);
    const entry = raw.locales[key];
    if (!isPlainObject(entry) || seen.has(entry)) throw new Error('invalid input');
    seen.add(entry);

    const cardinal = validateCategorySet(entry.cardinal);
    const ordinal = validateCategorySet(entry.ordinal);
    if (key === targetLocale) {
      targetRules = { cardinal, ordinal };
    }
  }

  return {
    version,
    ...(targetRules !== undefined ? { targetRules } : {}),
  };
}

function validateInventory(items: unknown): Map<string, NormalizedObservation> {
  const seen = new Set<object>();
  assertDenseArray(items);
  if (items.length > ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxMessagesPerInventory) {
    throw new Error('resource limit');
  }

  let nodes = 0;
  let characters = 0;
  const countCharacters = (value: string): void => {
    characters += value.length;
    if (characters > ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  };
  const countNode = (): void => {
    if (++nodes > ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxNodesPerInventory) {
      throw new Error('resource limit');
    }
  };

  const result = new Map<string, NormalizedObservation>();

  for (const raw of items) {
    countNode();
    if (!isPlainObject(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);

    const id = readBoundedString(
      raw.id,
      ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxMessageIdLength,
      false,
    );
    countCharacters(id);
    if (result.has(id)) throw new Error('duplicate message id');

    const location = validateLocation(raw.location, seen);
    countCharacters(location.file);

    const status = raw.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported') {
      throw new Error('invalid input');
    }

    let reason: string | undefined;
    if (raw.reason !== undefined) {
      reason = readBoundedString(
        raw.reason,
        ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxReasonLength,
        false,
      );
      countCharacters(reason);
    }

    let unsupportedReason: string | undefined;
    let normalizedArgs: NormalizedArgument[] = [];

    if (status === 'parsed') {
      const walkArguments = (list: unknown, depth: number): NormalizedArgument[] => {
        if (depth > ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxNestingDepth) {
          throw new Error('resource limit');
        }
        assertDenseArray(list);
        if (list.length > ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxArgumentsPerNode) {
          throw new Error('resource limit');
        }

        const out: NormalizedArgument[] = [];
        for (const node of list) {
          countNode();
          if (!isPlainObject(node) || seen.has(node)) throw new Error('invalid input');
          seen.add(node);

          const name = readBoundedString(
            node.name,
            ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxArgumentNameLength,
            false,
          );
          const kind = readBoundedString(
            node.kind,
            ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxArgumentNameLength,
            false,
          );
          countCharacters(name);
          countCharacters(kind);

          if (!SUPPORTED_KINDS.has(kind)) {
            unsupportedReason ??= 'unsupported-argument-kind';
          }

          let branches: NormalizedBranch[] | undefined;
          if (node.branches !== undefined) {
            assertDenseArray(node.branches);
            if (node.branches.length > ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxBranchesPerArgument) {
              throw new Error('resource limit');
            }
            if (!BRANCHING_KINDS.has(kind) && node.branches.length > 0) {
              unsupportedReason ??= 'unexpected-branches';
            }
            branches = [];
            for (const branch of node.branches) {
              countNode();
              if (!isPlainObject(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);

              const selector = readBoundedString(
                branch.selector,
                ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxSelectorLength,
                false,
              );
              countCharacters(selector);
              const nestedArgs = walkArguments(branch.arguments, depth + 1);
              branches.push({ selector, arguments: nestedArgs });
            }
          }

          out.push({
            name,
            kind,
            ...(branches !== undefined ? { branches } : {}),
          });
        }
        return out;
      };

      normalizedArgs = walkArguments(raw.arguments, 0);
    } else if (raw.arguments !== undefined) {
      throw new Error('invalid input');
    }

    result.set(id, {
      id,
      location,
      status,
      ...(reason !== undefined ? { reason } : {}),
      ...(unsupportedReason !== undefined ? { unsupportedReason } : {}),
      arguments: normalizedArgs,
    });
  }

  return result;
}

function diffCategorySets(
  previous: ReadonlySet<CldrPluralCategory>,
  next: ReadonlySet<CldrPluralCategory>,
): readonly CldrPluralCategory[] {
  const added: CldrPluralCategory[] = [];
  for (const category of CANONICAL_CLDR_CATEGORIES) {
    if (next.has(category) && !previous.has(category)) {
      added.push(category);
    }
  }
  return added;
}

export function assessIcuCldrUpgradeCoverage(
  input: IcuCldrUpgradeCoverageInput,
): IcuCldrUpgradeCoverageResult {
  if (!isPlainObject(input)) {
    throw new Error('invalid input');
  }

  const targetLocale = readBoundedString(
    input.targetLocale,
    ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxLocaleLength,
  );

  let previousCldrVersion: string | undefined;
  let previousRules: NormalizedRuleSet | undefined;
  if (input.previousCldrData !== undefined) {
    const validatedPrevious = validateCldrData(input.previousCldrData, targetLocale);
    previousCldrVersion = validatedPrevious.version;
    previousRules = validatedPrevious.targetRules;
  }

  let nextCldrVersion: string | undefined;
  let nextRules: NormalizedRuleSet | undefined;
  if (input.nextCldrData !== undefined) {
    const validatedNext = validateCldrData(input.nextCldrData, targetLocale);
    nextCldrVersion = validatedNext.version;
    nextRules = validatedNext.targetRules;
  }

  const targetMap = validateInventory(input.target);

  const diagnostics: IcuCldrUpgradeDiagnostic[] = [];
  let inconclusive = false;

  const append = (diagnostic: IcuCldrUpgradeDiagnostic): void => {
    if (diagnostics.length >= ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };

  if (previousRules === undefined) {
    inconclusive = true;
    append({
      code: 'missing-locale-data',
      reason:
        input.previousCldrData === undefined
          ? 'previous-cldr-data-missing'
          : 'target-locale-missing-in-previous-cldr-data',
    });
  }

  if (nextRules === undefined) {
    inconclusive = true;
    append({
      code: 'missing-locale-data',
      reason:
        input.nextCldrData === undefined
          ? 'next-cldr-data-missing'
          : 'target-locale-missing-in-next-cldr-data',
    });
  }

  const addedCardinal: readonly CldrPluralCategory[] =
    previousRules !== undefined && nextRules !== undefined
      ? diffCategorySets(previousRules.cardinal, nextRules.cardinal)
      : [];
  const addedOrdinal: readonly CldrPluralCategory[] =
    previousRules !== undefined && nextRules !== undefined
      ? diffCategorySets(previousRules.ordinal, nextRules.ordinal)
      : [];

  const sortedMessageIds = [...targetMap.keys()].sort(compareStrings);

  for (const messageId of sortedMessageIds) {
    const observation = targetMap.get(messageId)!;

    if (observation.status === 'unavailable') {
      inconclusive = true;
      append({
        code: 'syntax-unavailable',
        messageId,
        location: observation.location,
        ...(observation.reason !== undefined ? { reason: observation.reason } : {}),
      });
      continue;
    }

    if (observation.status === 'unsupported') {
      inconclusive = true;
      append({
        code: 'unsupported-syntax',
        messageId,
        location: observation.location,
        ...(observation.reason !== undefined ? { reason: observation.reason } : {}),
      });
      continue;
    }

    if (observation.unsupportedReason !== undefined) {
      inconclusive = true;
      append({
        code: 'unsupported-syntax',
        messageId,
        location: observation.location,
        reason: observation.unsupportedReason,
      });
      continue;
    }

    const walk = (args: readonly NormalizedArgument[], pathPrefix: readonly string[]): void => {
      for (const arg of args) {
        const currentPath = [...pathPrefix, arg.name];

        if (arg.kind === 'plural' || arg.kind === 'selectordinal') {
          if (arg.branches === undefined) {
            inconclusive = true;
            append({
              code: 'unsupported-syntax',
              messageId,
              location: observation.location,
              argument: arg.name,
              argumentKind: arg.kind,
              path: currentPath,
              reason: 'missing-branches',
            });
            continue;
          }

          const explicitCategories = new Set<string>();
          let hasOther = false;

          for (const branch of arg.branches) {
            if (branch.selector === 'other') {
              hasOther = true;
            }
            if (VALID_CLDR_CATEGORIES.has(branch.selector)) {
              explicitCategories.add(branch.selector);
            }
          }

          const newlyApplicable = arg.kind === 'plural' ? addedCardinal : addedOrdinal;
          for (const category of newlyApplicable) {
            if (!explicitCategories.has(category)) {
              append({
                code: 'newly-applicable-category-fallback',
                messageId,
                location: observation.location,
                argument: arg.name,
                argumentKind: arg.kind,
                category,
                path: currentPath,
                reason: hasOther ? 'relies-on-other' : 'missing-other-branch',
              });
            }
          }

          if (!hasOther) {
            append({
              code: 'missing-other-branch',
              messageId,
              location: observation.location,
              argument: arg.name,
              argumentKind: arg.kind,
              path: currentPath,
            });
          }

          for (const branch of arg.branches) {
            walk(branch.arguments, [...currentPath, branch.selector]);
          }
        } else if (arg.kind === 'select' && arg.branches !== undefined) {
          for (const branch of arg.branches) {
            walk(branch.arguments, [...currentPath, branch.selector]);
          }
        }
      }
    };

    walk(observation.arguments, []);
  }

  return {
    targetLocale,
    validatorVersion: ICU_CLDR_UPGRADE_COVERAGE_VERSION,
    ...(previousCldrVersion !== undefined ? { previousCldrVersion } : {}),
    ...(nextCldrVersion !== undefined ? { nextCldrVersion } : {}),
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    addedCategories: {
      cardinal: addedCardinal,
      ordinal: addedOrdinal,
    },
    diagnostics,
  };
}

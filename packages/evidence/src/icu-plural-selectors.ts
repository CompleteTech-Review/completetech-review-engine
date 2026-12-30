/**
 * Offline validation of ICU MessageFormat plural/selectordinal selectors on
 * already parsed FormatJS message observations against caller-supplied,
 * versioned CLDR category sets.
 */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsMessageObservation,
  type FormatJsObservationStatus,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_PLURAL_SELECTORS_VERSION = '1.0.0';

export const ICU_PLURAL_SELECTOR_LIMITS = {
  maxMessagesPerInventory: FORMATJS_PARITY_LIMITS.maxMessagesPerInventory,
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
  maxTotalCharacters: FORMATJS_PARITY_LIMITS.maxTotalCharacters,
  maxDiagnostics: FORMATJS_PARITY_LIMITS.maxDiagnostics,
  maxCldrVersionLength: 64,
  maxCategoriesPerSet: 16,
  maxLocalesInTable: 500,
} as const;

export type CldrPluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

export interface CldrPluralRuleSet {
  readonly cardinal: readonly CldrPluralCategory[];
  readonly ordinal: readonly CldrPluralCategory[];
}

export interface CldrPluralData {
  readonly version: string;
  readonly locales: Readonly<Record<string, CldrPluralRuleSet>>;
}

export interface IcuPluralSelectorsInput {
  readonly targetLocale: string;
  readonly target: readonly FormatJsMessageObservation[];
  readonly cldrData?: CldrPluralData;
}

export type IcuPluralKind = 'plural' | 'selectordinal';

export type IcuPluralDiagnosticCode =
  | 'missing-locale-data'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'missing-other-branch'
  | 'duplicate-selector'
  | 'unsupported-plural-category';

export interface IcuPluralDiagnostic {
  readonly code: IcuPluralDiagnosticCode;
  readonly messageId?: string;
  readonly location?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly argumentKind?: IcuPluralKind;
  readonly selector?: string;
  readonly path?: readonly string[];
  readonly reason?: string;
}

export type IcuPluralCheckStatus = 'checked' | 'inconclusive';

export interface IcuPluralSelectorsResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly cldrVersion?: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: IcuPluralCheckStatus;
  readonly diagnostics: readonly IcuPluralDiagnostic[];
}

const VALID_CLDR_CATEGORIES = new Set<string>(['zero', 'one', 'two', 'few', 'many', 'other']);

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

const EXACT_NUMERIC_SELECTOR_RE = /^=\d+(?:\.\d+)?$/;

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
  const file = readBoundedString(raw.file, ICU_PLURAL_SELECTOR_LIMITS.maxFilePathLength);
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
  if (raw.length > ICU_PLURAL_SELECTOR_LIMITS.maxCategoriesPerSet) {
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
  seen: Set<object>,
): { readonly version: string; readonly targetRules?: NormalizedRuleSet } {
  if (!isPlainObject(raw) || seen.has(raw)) throw new Error('invalid input');
  seen.add(raw);

  const version = readBoundedString(raw.version, ICU_PLURAL_SELECTOR_LIMITS.maxCldrVersionLength);

  if (!isPlainObject(raw.locales) || seen.has(raw.locales)) throw new Error('invalid input');
  seen.add(raw.locales);

  const localeKeys = Object.keys(raw.locales);
  if (localeKeys.length > ICU_PLURAL_SELECTOR_LIMITS.maxLocalesInTable) {
    throw new Error('resource limit');
  }

  let targetRules: NormalizedRuleSet | undefined;
  for (const key of localeKeys) {
    readBoundedString(key, ICU_PLURAL_SELECTOR_LIMITS.maxLocaleLength);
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

function validateInventory(items: unknown, seen: Set<object>): Map<string, NormalizedObservation> {
  assertDenseArray(items);
  if (items.length > ICU_PLURAL_SELECTOR_LIMITS.maxMessagesPerInventory) {
    throw new Error('resource limit');
  }

  let nodes = 0;
  let characters = 0;
  const countCharacters = (value: string): void => {
    characters += value.length;
    if (characters > ICU_PLURAL_SELECTOR_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  };
  const countNode = (): void => {
    if (++nodes > ICU_PLURAL_SELECTOR_LIMITS.maxNodesPerInventory) {
      throw new Error('resource limit');
    }
  };

  const result = new Map<string, NormalizedObservation>();

  for (const raw of items) {
    countNode();
    if (!isPlainObject(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);

    const id = readBoundedString(raw.id, ICU_PLURAL_SELECTOR_LIMITS.maxMessageIdLength, false);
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
      reason = readBoundedString(raw.reason, ICU_PLURAL_SELECTOR_LIMITS.maxReasonLength, false);
      countCharacters(reason);
    }

    let unsupportedReason: string | undefined;
    let normalizedArgs: NormalizedArgument[] = [];

    if (status === 'parsed') {
      const walkArguments = (list: unknown, depth: number): NormalizedArgument[] => {
        if (depth > ICU_PLURAL_SELECTOR_LIMITS.maxNestingDepth) {
          throw new Error('resource limit');
        }
        assertDenseArray(list);
        if (list.length > ICU_PLURAL_SELECTOR_LIMITS.maxArgumentsPerNode) {
          throw new Error('resource limit');
        }

        const out: NormalizedArgument[] = [];
        for (const node of list) {
          countNode();
          if (!isPlainObject(node) || seen.has(node)) throw new Error('invalid input');
          seen.add(node);

          const name = readBoundedString(
            node.name,
            ICU_PLURAL_SELECTOR_LIMITS.maxArgumentNameLength,
            false,
          );
          const kind = readBoundedString(
            node.kind,
            ICU_PLURAL_SELECTOR_LIMITS.maxArgumentNameLength,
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
            if (node.branches.length > ICU_PLURAL_SELECTOR_LIMITS.maxBranchesPerArgument) {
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
                ICU_PLURAL_SELECTOR_LIMITS.maxSelectorLength,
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

export function checkIcuPluralSelectors(input: IcuPluralSelectorsInput): IcuPluralSelectorsResult {
  if (!isPlainObject(input)) {
    throw new Error('invalid input');
  }

  const targetLocale = readBoundedString(
    input.targetLocale,
    ICU_PLURAL_SELECTOR_LIMITS.maxLocaleLength,
  );

  const seenObjects = new Set<object>();
  let cldrVersion: string | undefined;
  let targetRules: NormalizedRuleSet | undefined;

  if (input.cldrData !== undefined) {
    const validatedCldr = validateCldrData(input.cldrData, targetLocale, seenObjects);
    cldrVersion = validatedCldr.version;
    targetRules = validatedCldr.targetRules;
  }

  const targetMap = validateInventory(input.target, seenObjects);

  const diagnostics: IcuPluralDiagnostic[] = [];
  let inconclusive = false;

  const append = (diagnostic: IcuPluralDiagnostic): void => {
    if (diagnostics.length >= ICU_PLURAL_SELECTOR_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };

  if (targetRules === undefined) {
    inconclusive = true;
    append({
      code: 'missing-locale-data',
      reason:
        input.cldrData === undefined ? 'cldr-data-missing' : 'target-locale-missing-in-cldr-data',
    });
  }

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

          const allowedCategories =
            targetRules === undefined
              ? undefined
              : arg.kind === 'plural'
                ? targetRules.cardinal
                : targetRules.ordinal;

          const seenSelectors = new Set<string>();
          let hasOther = false;

          for (const branch of arg.branches) {
            const { selector } = branch;
            if (selector === 'other') {
              hasOther = true;
            }

            if (seenSelectors.has(selector)) {
              append({
                code: 'duplicate-selector',
                messageId,
                location: observation.location,
                argument: arg.name,
                argumentKind: arg.kind,
                selector,
                path: currentPath,
              });
            } else {
              seenSelectors.add(selector);
            }

            if (
              allowedCategories !== undefined &&
              !EXACT_NUMERIC_SELECTOR_RE.test(selector) &&
              !allowedCategories.has(selector as CldrPluralCategory)
            ) {
              append({
                code: 'unsupported-plural-category',
                messageId,
                location: observation.location,
                argument: arg.name,
                argumentKind: arg.kind,
                selector,
                path: currentPath,
              });
            }

            walk(branch.arguments, [...currentPath, selector]);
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
    validatorVersion: ICU_PLURAL_SELECTORS_VERSION,
    ...(cldrVersion !== undefined ? { cldrVersion } : {}),
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}

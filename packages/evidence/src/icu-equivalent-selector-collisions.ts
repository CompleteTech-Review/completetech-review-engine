/**
 * Offline detection of duplicate explicit numeric ICU MessageFormat
 * plural/selectordinal selectors spelled differently (such as `=1` and `=1.0`)
 * within a single parsed FormatJS argument branch set.
 *
 * Keeps CLDR plural category validation separate (`checkIcuPluralSelectors`),
 * leaves runtime selection unchanged, and omits raw translation bodies from
 * all outputs.
 */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsMessageObservation,
  type FormatJsObservationStatus,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';
import type { IcuPluralKind } from './icu-plural-selectors.js';

export const ICU_EQUIVALENT_SELECTOR_COLLISIONS_VERSION = '1.0.0';

export const ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS = {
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
} as const;

export interface IcuEquivalentSelectorCollisionsInput {
  readonly locale: string;
  readonly messages: readonly FormatJsMessageObservation[];
}

export type IcuEquivalentSelectorCollisionDiagnosticCode =
  'equivalent-numeric-selector-collision' | 'syntax-unavailable' | 'unsupported-syntax';

export interface IcuEquivalentSelectorCollisionDiagnostic {
  readonly code: IcuEquivalentSelectorCollisionDiagnosticCode;
  readonly messageId: string;
  readonly locale: string;
  readonly location: FormatJsSourceLocation;
  readonly argument?: string;
  readonly argumentKind?: IcuPluralKind;
  readonly canonicalSelector?: string;
  readonly selectors?: readonly string[];
  readonly path?: readonly string[];
  readonly reason?: string;
}

export type IcuEquivalentSelectorCollisionsStatus = 'checked' | 'inconclusive';

export interface IcuEquivalentSelectorCollisionsResult {
  readonly locale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: IcuEquivalentSelectorCollisionsStatus;
  readonly diagnostics: readonly IcuEquivalentSelectorCollisionDiagnostic[];
}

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

const EXACT_NUMERIC_SELECTOR_RE = /^=(\d+)(?:\.(\d+))?$/;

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

/**
 * Normalizes an exact numeric selector matching `/^=\d+(?:\.\d+)?$/` without
 * floating-point conversion by trimming leading integer zeros and trailing
 * fractional zeros.
 */
export function normalizeExactNumericSelector(selector: string): string | undefined {
  const match = EXACT_NUMERIC_SELECTOR_RE.exec(selector);
  if (!match) return undefined;

  const rawInteger = match[1]!;
  const rawFraction = match[2];

  const integerPart = rawInteger.replace(/^0+/, '') || '0';
  const fractionPart = rawFraction ? rawFraction.replace(/0+$/, '') : '';

  return fractionPart ? `=${integerPart}.${fractionPart}` : `=${integerPart}`;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePaths(a: readonly string[] = [], b: readonly string[] = []): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i++) {
    const cmp = compareStrings(a[i]!, b[i]!);
    if (cmp !== 0) return cmp;
  }
  return a.length - b.length;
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
  const file = readBoundedString(
    raw.file,
    ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxFilePathLength,
  );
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

function validateInventory(items: unknown, seen: Set<object>): Map<string, NormalizedObservation> {
  assertDenseArray(items);
  if (items.length > ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxMessagesPerInventory) {
    throw new Error('resource limit');
  }

  let nodes = 0;
  let characters = 0;
  const countCharacters = (value: string): void => {
    characters += value.length;
    if (characters > ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  };
  const countNode = (): void => {
    if (++nodes > ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxNodesPerInventory) {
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
      ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxMessageIdLength,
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
        ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxReasonLength,
        false,
      );
      countCharacters(reason);
    }

    let unsupportedReason: string | undefined;
    let normalizedArgs: NormalizedArgument[] = [];

    if (status === 'parsed') {
      const walkArguments = (list: unknown, depth: number): NormalizedArgument[] => {
        if (depth > ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxNestingDepth) {
          throw new Error('resource limit');
        }
        assertDenseArray(list);
        if (list.length > ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxArgumentsPerNode) {
          throw new Error('resource limit');
        }

        const out: NormalizedArgument[] = [];
        for (const node of list) {
          countNode();
          if (!isPlainObject(node) || seen.has(node)) throw new Error('invalid input');
          seen.add(node);

          const name = readBoundedString(
            node.name,
            ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxArgumentNameLength,
            false,
          );
          const kind = readBoundedString(
            node.kind,
            ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxArgumentNameLength,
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
            if (
              node.branches.length > ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxBranchesPerArgument
            ) {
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
                ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxSelectorLength,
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

/**
 * Finds duplicate explicit numeric ICU plural/selectordinal selectors spelled
 * differently within a single parsed argument branch set.
 */
export function findIcuEquivalentSelectorCollisions(
  input: IcuEquivalentSelectorCollisionsInput,
): IcuEquivalentSelectorCollisionsResult {
  if (!isPlainObject(input)) {
    throw new Error('invalid input');
  }

  const locale = readBoundedString(
    input.locale,
    ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxLocaleLength,
  );

  const seenObjects = new Set<object>();
  const messages = validateInventory(input.messages, seenObjects);

  const diagnostics: IcuEquivalentSelectorCollisionDiagnostic[] = [];
  let inconclusive = false;

  const append = (diagnostic: IcuEquivalentSelectorCollisionDiagnostic): void => {
    if (diagnostics.length >= ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };

  const sortedMessageIds = [...messages.keys()].sort(compareStrings);

  for (const messageId of sortedMessageIds) {
    const observation = messages.get(messageId)!;

    if (observation.status === 'unavailable') {
      inconclusive = true;
      append({
        code: 'syntax-unavailable',
        messageId,
        locale,
        location: observation.location,
        ...(observation.reason !== undefined ? { reason: observation.reason } : {}),
      });
      continue;
    }

    if (observation.status === 'unsupported' || observation.unsupportedReason !== undefined) {
      inconclusive = true;
      const reason =
        observation.status === 'unsupported' ? observation.reason : observation.unsupportedReason;
      append({
        code: 'unsupported-syntax',
        messageId,
        locale,
        location: observation.location,
        ...(reason !== undefined ? { reason } : {}),
      });
      continue;
    }

    const messageDiagnostics: IcuEquivalentSelectorCollisionDiagnostic[] = [];
    let missingBranches = false;

    const walk = (args: readonly NormalizedArgument[], pathPrefix: readonly string[]): void => {
      for (const arg of args) {
        if (!BRANCHING_KINDS.has(arg.kind)) continue;

        const currentPath = [...pathPrefix, arg.name];
        if (arg.branches === undefined) {
          missingBranches = true;
          continue;
        }

        if (arg.kind === 'plural' || arg.kind === 'selectordinal') {
          const byCanonical = new Map<string, Set<string>>();
          for (const branch of arg.branches) {
            const canonical = normalizeExactNumericSelector(branch.selector);
            if (canonical === undefined) continue;
            let spellings = byCanonical.get(canonical);
            if (!spellings) {
              spellings = new Set<string>();
              byCanonical.set(canonical, spellings);
            }
            spellings.add(branch.selector);
          }

          const sortedCanonicals = [...byCanonical.keys()].sort(compareStrings);
          for (const canonicalSelector of sortedCanonicals) {
            const spellings = byCanonical.get(canonicalSelector)!;
            if (spellings.size > 1) {
              messageDiagnostics.push({
                code: 'equivalent-numeric-selector-collision',
                messageId,
                locale,
                location: observation.location,
                argument: arg.name,
                argumentKind: arg.kind,
                canonicalSelector,
                selectors: [...spellings].sort(compareStrings),
                path: currentPath,
              });
            }
          }
        }

        for (const branch of arg.branches) {
          walk(branch.arguments, [...currentPath, branch.selector]);
        }
      }
    };

    walk(observation.arguments, []);

    if (missingBranches) {
      inconclusive = true;
      append({
        code: 'unsupported-syntax',
        messageId,
        locale,
        location: observation.location,
        reason: 'missing-branches',
      });
      continue;
    }

    for (const diagnostic of messageDiagnostics) {
      append(diagnostic);
    }
  }

  diagnostics.sort((a, b) => {
    const idCmp = compareStrings(a.messageId, b.messageId);
    if (idCmp !== 0) return idCmp;
    const pathCmp = comparePaths(a.path, b.path);
    if (pathCmp !== 0) return pathCmp;
    const codeCmp = compareStrings(a.code, b.code);
    if (codeCmp !== 0) return codeCmp;
    const argCmp = compareStrings(a.argument ?? '', b.argument ?? '');
    if (argCmp !== 0) return argCmp;
    const kindCmp = compareStrings(a.argumentKind ?? '', b.argumentKind ?? '');
    if (kindCmp !== 0) return kindCmp;
    const canonicalCmp = compareStrings(a.canonicalSelector ?? '', b.canonicalSelector ?? '');
    if (canonicalCmp !== 0) return canonicalCmp;
    return compareStrings(a.reason ?? '', b.reason ?? '');
  });

  return {
    locale,
    validatorVersion: ICU_EQUIVALENT_SELECTOR_COLLISIONS_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}

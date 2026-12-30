/**
 * Offline comparison of explicit numeric ICU MessageFormat plural/selectordinal
 * selectors (such as `=0`, `=1`, `=0.5`) across caller-supplied, already parsed
 * FormatJS message observations.
 *
 * Keeps CLDR plural category validation separate (`checkIcuPluralSelectors`) and
 * omits raw translation bodies from all outputs.
 */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsMessageObservation,
  type FormatJsObservationStatus,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';
import type { IcuPluralKind } from './icu-plural-selectors.js';

export const ICU_EXACT_SELECTOR_PARITY_VERSION = '1.0.0';

export const ICU_EXACT_SELECTOR_PARITY_LIMITS = {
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

export interface IcuExactSelectorParityInput {
  readonly targetLocale: string;
  readonly source: readonly FormatJsMessageObservation[];
  readonly target: readonly FormatJsMessageObservation[];
}

export type IcuExactSelectorDiagnosticCode =
  | 'missing-exact-selector'
  | 'missing-source-message'
  | 'missing-target-message'
  | 'missing-matching-plural'
  | 'plural-kind-mismatch'
  | 'ambiguous-nesting'
  | 'syntax-unavailable'
  | 'unsupported-syntax';

export interface IcuExactSelectorDiagnostic {
  readonly code: IcuExactSelectorDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly argumentKind?: IcuPluralKind;
  readonly sourceKind?: IcuPluralKind;
  readonly targetKind?: IcuPluralKind;
  readonly selector?: string;
  readonly path?: readonly string[];
  readonly reason?: string;
}

export type IcuExactSelectorParityStatus = 'checked' | 'inconclusive';

export interface IcuExactSelectorParityResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: IcuExactSelectorParityStatus;
  readonly diagnostics: readonly IcuExactSelectorDiagnostic[];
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

interface PluralNodeEntry {
  readonly contextKey: string;
  readonly path: readonly string[];
  readonly argument: string;
  readonly kind: IcuPluralKind;
  readonly exactSelectors: ReadonlySet<string>;
}

interface AmbiguityEntry {
  readonly contextKey: string;
  readonly path: readonly string[];
  readonly argument: string;
  readonly reason: 'duplicate-plural-context' | 'duplicate-enclosing-branch';
}

interface ExtractedPlurals {
  readonly entries: Map<string, PluralNodeEntry>;
  readonly ambiguities: AmbiguityEntry[];
  readonly unsupportedReason?: string;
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
  const file = readBoundedString(raw.file, ICU_EXACT_SELECTOR_PARITY_LIMITS.maxFilePathLength);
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
  if (items.length > ICU_EXACT_SELECTOR_PARITY_LIMITS.maxMessagesPerInventory) {
    throw new Error('resource limit');
  }

  let nodes = 0;
  let characters = 0;
  const countCharacters = (value: string): void => {
    characters += value.length;
    if (characters > ICU_EXACT_SELECTOR_PARITY_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  };
  const countNode = (): void => {
    if (++nodes > ICU_EXACT_SELECTOR_PARITY_LIMITS.maxNodesPerInventory) {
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
      ICU_EXACT_SELECTOR_PARITY_LIMITS.maxMessageIdLength,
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
        ICU_EXACT_SELECTOR_PARITY_LIMITS.maxReasonLength,
        false,
      );
      countCharacters(reason);
    }

    let unsupportedReason: string | undefined;
    let normalizedArgs: NormalizedArgument[] = [];

    if (status === 'parsed') {
      const walkArguments = (list: unknown, depth: number): NormalizedArgument[] => {
        if (depth > ICU_EXACT_SELECTOR_PARITY_LIMITS.maxNestingDepth) {
          throw new Error('resource limit');
        }
        assertDenseArray(list);
        if (list.length > ICU_EXACT_SELECTOR_PARITY_LIMITS.maxArgumentsPerNode) {
          throw new Error('resource limit');
        }

        const out: NormalizedArgument[] = [];
        for (const node of list) {
          countNode();
          if (!isPlainObject(node) || seen.has(node)) throw new Error('invalid input');
          seen.add(node);

          const name = readBoundedString(
            node.name,
            ICU_EXACT_SELECTOR_PARITY_LIMITS.maxArgumentNameLength,
            false,
          );
          const kind = readBoundedString(
            node.kind,
            ICU_EXACT_SELECTOR_PARITY_LIMITS.maxArgumentNameLength,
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
            if (node.branches.length > ICU_EXACT_SELECTOR_PARITY_LIMITS.maxBranchesPerArgument) {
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
                ICU_EXACT_SELECTOR_PARITY_LIMITS.maxSelectorLength,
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

function combineReasons(first?: string, second?: string): string | undefined {
  if (first !== undefined && second !== undefined) {
    return first === second ? first : `${first}; ${second}`;
  }
  return first ?? second;
}

function extractPluralNodes(observation: NormalizedObservation): ExtractedPlurals {
  const entries = new Map<string, PluralNodeEntry>();
  const ambiguousKeys = new Set<string>();
  const ambiguities: AmbiguityEntry[] = [];
  const seenBranchContextKeys = new Set<string>();
  let unsupportedReason: string | undefined;

  const recordAmbiguity = (entry: AmbiguityEntry): void => {
    const dedupeKey = `${entry.reason}:${entry.contextKey}`;
    if (seenBranchContextKeys.has(dedupeKey)) return;
    seenBranchContextKeys.add(dedupeKey);
    ambiguities.push(entry);
  };

  const walk = (
    args: readonly NormalizedArgument[],
    contextSegments: readonly (readonly [string, string, string])[],
    pathPrefix: readonly string[],
  ): void => {
    for (const arg of args) {
      if (!BRANCHING_KINDS.has(arg.kind)) continue;

      const currentPath = [...pathPrefix, arg.name];
      if (arg.branches === undefined) {
        unsupportedReason ??= 'missing-branches';
        continue;
      }

      const contextKey = JSON.stringify([contextSegments, arg.name]);

      if (arg.kind === 'plural' || arg.kind === 'selectordinal') {
        if (entries.has(contextKey) || ambiguousKeys.has(contextKey)) {
          ambiguousKeys.add(contextKey);
          entries.delete(contextKey);
          recordAmbiguity({
            contextKey,
            path: currentPath,
            argument: arg.name,
            reason: 'duplicate-plural-context',
          });
        } else {
          const exactSelectors = new Set<string>();
          for (const branch of arg.branches) {
            if (EXACT_NUMERIC_SELECTOR_RE.test(branch.selector)) {
              exactSelectors.add(branch.selector);
            }
          }
          entries.set(contextKey, {
            contextKey,
            path: currentPath,
            argument: arg.name,
            kind: arg.kind,
            exactSelectors,
          });
        }
      }

      const branchSelectorCounts = new Map<string, number>();
      for (const branch of arg.branches) {
        branchSelectorCounts.set(
          branch.selector,
          (branchSelectorCounts.get(branch.selector) ?? 0) + 1,
        );
      }

      const reportedDuplicateSelectors = new Set<string>();
      for (const branch of arg.branches) {
        const nextSegments: readonly (readonly [string, string, string])[] = [
          ...contextSegments,
          [arg.name, arg.kind, branch.selector],
        ];
        const nextPath = [...currentPath, branch.selector];
        const count = branchSelectorCounts.get(branch.selector)!;

        if (count > 1) {
          const hasNestedBranching = branch.arguments.some((child) =>
            BRANCHING_KINDS.has(child.kind),
          );
          if (hasNestedBranching && !reportedDuplicateSelectors.has(branch.selector)) {
            reportedDuplicateSelectors.add(branch.selector);
            recordAmbiguity({
              contextKey: JSON.stringify([nextSegments]),
              path: nextPath,
              argument: arg.name,
              reason: 'duplicate-enclosing-branch',
            });
          }
          continue;
        }

        walk(branch.arguments, nextSegments, nextPath);
      }
    }
  };

  walk(observation.arguments, [], []);

  return {
    entries,
    ambiguities,
    ...(unsupportedReason !== undefined ? { unsupportedReason } : {}),
  };
}

/**
 * Compares explicit numeric ICU plural/selectordinal selectors across parsed
 * source and target message observations.
 */
export function compareIcuExactSelectors(
  input: IcuExactSelectorParityInput,
): IcuExactSelectorParityResult {
  if (!isPlainObject(input)) {
    throw new Error('invalid input');
  }

  const targetLocale = readBoundedString(
    input.targetLocale,
    ICU_EXACT_SELECTOR_PARITY_LIMITS.maxLocaleLength,
  );

  const seenObjects = new Set<object>();
  const sourceMap = validateInventory(input.source, seenObjects);
  const targetMap = validateInventory(input.target, seenObjects);

  const diagnostics: IcuExactSelectorDiagnostic[] = [];
  let inconclusive = false;

  const append = (diagnostic: IcuExactSelectorDiagnostic): void => {
    if (diagnostics.length >= ICU_EXACT_SELECTOR_PARITY_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };

  const allMessageIds = [...new Set([...sourceMap.keys(), ...targetMap.keys()])].sort(
    compareStrings,
  );

  for (const messageId of allMessageIds) {
    const source = sourceMap.get(messageId);
    const target = targetMap.get(messageId);

    if (!source) {
      inconclusive = true;
      append({
        code: 'missing-source-message',
        messageId,
        targetLocation: target!.location,
      });
      continue;
    }

    if (!target) {
      inconclusive = true;
      append({
        code: 'missing-target-message',
        messageId,
        sourceLocation: source.location,
      });
      continue;
    }

    const sourceUnavailable = source.status === 'unavailable';
    const targetUnavailable = target.status === 'unavailable';
    const sourceUnsupported =
      source.status === 'unsupported' || source.unsupportedReason !== undefined;
    const targetUnsupported =
      target.status === 'unsupported' || target.unsupportedReason !== undefined;

    if (sourceUnavailable || targetUnavailable) {
      inconclusive = true;
      const reason = combineReasons(
        sourceUnavailable ? source.reason : undefined,
        targetUnavailable ? target.reason : undefined,
      );
      append({
        code: 'syntax-unavailable',
        messageId,
        sourceLocation: source.location,
        targetLocation: target.location,
        ...(reason !== undefined ? { reason } : {}),
      });
    }

    if (sourceUnsupported || targetUnsupported) {
      inconclusive = true;
      const reason = combineReasons(
        source.status === 'unsupported' ? source.reason : source.unsupportedReason,
        target.status === 'unsupported' ? target.reason : target.unsupportedReason,
      );
      append({
        code: 'unsupported-syntax',
        messageId,
        sourceLocation: source.location,
        targetLocation: target.location,
        ...(reason !== undefined ? { reason } : {}),
      });
    }

    if (sourceUnavailable || targetUnavailable || sourceUnsupported || targetUnsupported) {
      continue;
    }

    const sourcePlurals = extractPluralNodes(source);
    const targetPlurals = extractPluralNodes(target);

    if (sourcePlurals.unsupportedReason || targetPlurals.unsupportedReason) {
      inconclusive = true;
      const reason = combineReasons(
        sourcePlurals.unsupportedReason,
        targetPlurals.unsupportedReason,
      );
      append({
        code: 'unsupported-syntax',
        messageId,
        sourceLocation: source.location,
        targetLocation: target.location,
        ...(reason !== undefined ? { reason } : {}),
      });
      continue;
    }

    const ambiguousPaths: (readonly string[])[] = [];
    for (const ambiguity of sourcePlurals.ambiguities) {
      inconclusive = true;
      ambiguousPaths.push(ambiguity.path);
      append({
        code: 'ambiguous-nesting',
        messageId,
        sourceLocation: source.location,
        targetLocation: target.location,
        argument: ambiguity.argument,
        path: ambiguity.path,
        reason: `source-${ambiguity.reason}`,
      });
    }
    for (const ambiguity of targetPlurals.ambiguities) {
      inconclusive = true;
      ambiguousPaths.push(ambiguity.path);
      append({
        code: 'ambiguous-nesting',
        messageId,
        sourceLocation: source.location,
        targetLocation: target.location,
        argument: ambiguity.argument,
        path: ambiguity.path,
        reason: `target-${ambiguity.reason}`,
      });
    }

    const sortedSourceEntries = [...sourcePlurals.entries.values()].sort((a, b) =>
      comparePaths(a.path, b.path),
    );

    for (const sourceEntry of sortedSourceEntries) {
      if (
        ambiguousPaths.some(
          (path) =>
            path.length <= sourceEntry.path.length &&
            path.every((segment, index) => segment === sourceEntry.path[index]),
        )
      ) {
        continue;
      }

      const targetEntry = targetPlurals.entries.get(sourceEntry.contextKey);
      if (!targetEntry) {
        if (sourceEntry.exactSelectors.size > 0) {
          append({
            code: 'missing-matching-plural',
            messageId,
            sourceLocation: source.location,
            targetLocation: target.location,
            argument: sourceEntry.argument,
            argumentKind: sourceEntry.kind,
            path: sourceEntry.path,
          });
        }
        continue;
      }

      if (sourceEntry.kind !== targetEntry.kind) {
        append({
          code: 'plural-kind-mismatch',
          messageId,
          sourceLocation: source.location,
          targetLocation: target.location,
          argument: sourceEntry.argument,
          sourceKind: sourceEntry.kind,
          targetKind: targetEntry.kind,
          path: sourceEntry.path,
        });
        continue;
      }

      const sortedSelectors = [...sourceEntry.exactSelectors].sort(compareStrings);
      for (const selector of sortedSelectors) {
        if (!targetEntry.exactSelectors.has(selector)) {
          append({
            code: 'missing-exact-selector',
            messageId,
            sourceLocation: source.location,
            targetLocation: target.location,
            argument: sourceEntry.argument,
            argumentKind: sourceEntry.kind,
            selector,
            path: sourceEntry.path,
          });
        }
      }
    }
  }

  diagnostics.sort((a, b) => {
    const idCmp = compareStrings(a.messageId, b.messageId);
    if (idCmp !== 0) return idCmp;
    const pathCmp = comparePaths(a.path, b.path);
    if (pathCmp !== 0) return pathCmp;
    const codeCmp = compareStrings(a.code, b.code);
    if (codeCmp !== 0) return codeCmp;
    return compareStrings(a.selector ?? '', b.selector ?? '');
  });

  return {
    targetLocale,
    validatorVersion: ICU_EXACT_SELECTOR_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}

/** Offline detection of argument repetition changes inside matched ICU select branches. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsArgument,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

const VERSION = '1.0.0';
const SUPPORTED_KINDS = new Set([
  'argument',
  'number',
  'date',
  'time',
  'plural',
  'select',
  'selectordinal',
]);

export interface IcuSelectBranchMultiplicityInput {
  readonly source: FormatJsMessageObservation;
  readonly target: FormatJsMessageObservation;
}

export type IcuSelectBranchMultiplicityDiagnosticCode =
  | 'branch-multiplicity-changed'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'uncertain-comparison';

export interface IcuSelectBranchMultiplicityDiagnostic {
  readonly code: IcuSelectBranchMultiplicityDiagnosticCode;
  readonly messageId: string;
  readonly selectorPath?: readonly string[];
  readonly selector?: string;
  readonly sourceLocation: FormatJsSourceLocation;
  readonly targetLocation: FormatJsSourceLocation;
  readonly argument?: string;
  readonly kind?: string;
  readonly sourceCount?: number;
  readonly targetCount?: number;
  readonly totalCount?: number;
  readonly reason?: string;
}

export interface IcuSelectBranchMultiplicityResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuSelectBranchMultiplicityDiagnostic[];
}

type CountMap = Map<string, number>;
type SelectMap = Map<string, Map<string, CountMap>>;

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function pairKey(name: string, kind: string): string {
  return JSON.stringify([name, kind]);
}

function countAllOccurrences(args: readonly FormatJsArgument[]): CountMap {
  const counts: CountMap = new Map();
  const visit = (nodes: readonly FormatJsArgument[]): void => {
    for (const arg of nodes) {
      const key = pairKey(arg.name, arg.kind);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      for (const branch of arg.branches ?? []) visit(branch.arguments);
    }
  };
  visit(args);
  return counts;
}

function sameKeys(a: CountMap, b: CountMap): boolean {
  if (a.size !== b.size) return false;
  for (const key of a.keys()) {
    if (!b.has(key)) return false;
  }
  return true;
}

function validateBounds(observation: FormatJsMessageObservation): void {
  if (!observation || typeof observation !== 'object' || typeof observation.id !== 'string') {
    throw new Error('invalid input');
  }
  if (observation.id.length > FORMATJS_PARITY_LIMITS.maxMessageIdLength) {
    throw new Error('resource limit');
  }
  if (!observation.location || typeof observation.location.file !== 'string') {
    throw new Error('invalid input');
  }
  if (observation.location.file.length > FORMATJS_PARITY_LIMITS.maxFilePathLength) {
    throw new Error('resource limit');
  }
  if (!Number.isSafeInteger(observation.location.line) || observation.location.line < 1) {
    throw new Error('invalid input');
  }
  if (
    observation.location.column !== undefined &&
    (!Number.isSafeInteger(observation.location.column) || observation.location.column < 1)
  ) {
    throw new Error('invalid input');
  }
  if (observation.status !== 'parsed') return;
  if (!Array.isArray(observation.arguments)) throw new Error('invalid input');

  let nodes = 0;
  let characters = 0;
  const distinct = new Set<string>();
  const seen = new Set<object>();

  const countString = (value: string, max: number): void => {
    if (typeof value !== 'string') throw new Error('invalid input');
    if (value.length > max) throw new Error('resource limit');
    characters += value.length;
    if (characters > FORMATJS_PARITY_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  };

  const walk = (args: readonly FormatJsArgument[], depth: number): void => {
    if (!Array.isArray(args)) throw new Error('invalid input');
    if (args.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode) {
      throw new Error('resource limit');
    }
    if (depth > FORMATJS_PARITY_LIMITS.maxNestingDepth) {
      throw new Error('resource limit');
    }
    for (let i = 0; i < args.length; i++) {
      if (!Object.hasOwn(args, i)) throw new Error('invalid input');
      const arg = args[i];
      if (!arg || typeof arg !== 'object' || seen.has(arg)) throw new Error('invalid input');
      seen.add(arg);
      if (++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory) {
        throw new Error('resource limit');
      }
      countString(arg.name, FORMATJS_PARITY_LIMITS.maxArgumentNameLength);
      countString(arg.kind, FORMATJS_PARITY_LIMITS.maxArgumentNameLength);
      distinct.add(arg.name);
      if (distinct.size > FORMATJS_PARITY_LIMITS.maxDistinctArgumentsPerMessage) {
        throw new Error('resource limit');
      }
      if (arg.branches !== undefined) {
        if (!Array.isArray(arg.branches)) throw new Error('invalid input');
        if (arg.branches.length > FORMATJS_PARITY_LIMITS.maxBranchesPerArgument) {
          throw new Error('resource limit');
        }
        for (let j = 0; j < arg.branches.length; j++) {
          if (!Object.hasOwn(arg.branches, j)) throw new Error('invalid input');
          const branch = arg.branches[j];
          if (!branch || typeof branch !== 'object' || seen.has(branch)) {
            throw new Error('invalid input');
          }
          seen.add(branch);
          countString(branch.selector, FORMATJS_PARITY_LIMITS.maxSelectorLength);
          walk(branch.arguments, depth + 1);
        }
      }
    }
  };

  walk(observation.arguments, 0);
}

function hasUnsupportedSyntax(args: readonly FormatJsArgument[]): boolean {
  return args.some(
    (arg) =>
      !SUPPORTED_KINDS.has(arg.kind) ||
      (!!arg.branches?.length && !['plural', 'select', 'selectordinal'].includes(arg.kind)) ||
      (['plural', 'select', 'selectordinal'].includes(arg.kind) && !arg.branches?.length) ||
      (arg.branches
        ? arg.branches.some((branch) => hasUnsupportedSyntax(branch.arguments))
        : false),
  );
}

function collectSelects(
  args: readonly FormatJsArgument[],
  selectorPath: readonly string[],
  out: SelectMap,
  duplicateSelects: Set<string>,
  duplicateBranches: Set<string>,
): void {
  for (const arg of args) {
    if (!arg.branches?.length) continue;
    if (arg.kind === 'select') {
      const path = [...selectorPath, `select:${arg.name}`];
      const key = JSON.stringify(path);
      if (out.has(key)) duplicateSelects.add(key);
      const branches = out.get(key) ?? new Map<string, CountMap>();
      out.set(key, branches);
      const seenSelectors = new Set<string>();
      for (const branch of arg.branches) {
        if (seenSelectors.has(branch.selector) || branches.has(branch.selector)) {
          duplicateBranches.add(key);
        }
        seenSelectors.add(branch.selector);
        branches.set(branch.selector, countAllOccurrences(branch.arguments));
        collectSelects(
          branch.arguments,
          [...selectorPath, `select:${arg.name}=${branch.selector}`],
          out,
          duplicateSelects,
          duplicateBranches,
        );
      }
    } else if (arg.kind === 'plural' || arg.kind === 'selectordinal') {
      // Plural labels vary by locale. Nested selects under them cannot be safely paired here.
      continue;
    }
  }
}

/**
 * Internal helper comparing per-branch argument counts inside matched ICU select branches
 * when the message-wide total count of each `(name, kind)` pair is unchanged.
 * Callers supply decoded observations; no raw message text is accepted or returned.
 */
export function compareIcuSelectBranchMultiplicity(
  input: IcuSelectBranchMultiplicityInput,
): IcuSelectBranchMultiplicityResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const { source, target } = input;
  validateBounds(source);
  validateBounds(target);
  if (source.id !== target.id) throw new Error('invalid input');

  const diagnostics: IcuSelectBranchMultiplicityDiagnostic[] = [];
  const add = (diagnostic: IcuSelectBranchMultiplicityDiagnostic): void => {
    if (diagnostics.length >= FORMATJS_PARITY_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };
  const base = {
    messageId: source.id,
    sourceLocation: source.location,
    targetLocation: target.location,
  };

  if (source.status === 'unavailable' || target.status === 'unavailable') {
    add({
      ...base,
      code: 'syntax-unavailable',
      reason: 'parse-unavailable',
    });
    return {
      validatorVersion: VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }

  if (source.status !== 'parsed' || target.status !== 'parsed') {
    add({
      ...base,
      code: 'unsupported-syntax',
      reason: 'unsupported-parse',
    });
    return {
      validatorVersion: VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }

  if (hasUnsupportedSyntax(source.arguments!) || hasUnsupportedSyntax(target.arguments!)) {
    add({
      ...base,
      code: 'unsupported-syntax',
      reason: 'unsupported-argument-tree',
    });
    return {
      validatorVersion: VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }

  const sourceTotals = countAllOccurrences(source.arguments!);
  const targetTotals = countAllOccurrences(target.arguments!);
  if (!sameKeys(sourceTotals, targetTotals)) {
    add({
      ...base,
      code: 'uncertain-comparison',
      reason: 'message-argument-set-changed',
    });
    return {
      validatorVersion: VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }

  const sourceSelects: SelectMap = new Map();
  const targetSelects: SelectMap = new Map();
  const sourceDuplicateSelects = new Set<string>();
  const targetDuplicateSelects = new Set<string>();
  const sourceDuplicateBranches = new Set<string>();
  const targetDuplicateBranches = new Set<string>();

  collectSelects(
    source.arguments!,
    [],
    sourceSelects,
    sourceDuplicateSelects,
    sourceDuplicateBranches,
  );
  collectSelects(
    target.arguments!,
    [],
    targetSelects,
    targetDuplicateSelects,
    targetDuplicateBranches,
  );

  const duplicateSelects = new Set([...sourceDuplicateSelects, ...targetDuplicateSelects]);
  const duplicateBranches = new Set([...sourceDuplicateBranches, ...targetDuplicateBranches]);
  const allSelectKeys = [...new Set([...sourceSelects.keys(), ...targetSelects.keys()])].sort(
    compare,
  );

  let inconclusive = duplicateSelects.size > 0 || duplicateBranches.size > 0;

  for (const key of allSelectKeys) {
    const selectorPath = JSON.parse(key) as string[];
    if (duplicateSelects.has(key)) {
      add({
        ...base,
        code: 'uncertain-comparison',
        selectorPath,
        reason: 'duplicate-select-node',
      });
      continue;
    }
    if (duplicateBranches.has(key)) {
      add({
        ...base,
        code: 'uncertain-comparison',
        selectorPath,
        reason: 'duplicate-select-branch',
      });
      continue;
    }
    const sourceBranches = sourceSelects.get(key);
    const targetBranches = targetSelects.get(key);
    if (!sourceBranches || !targetBranches) {
      inconclusive = true;
      add({
        ...base,
        code: 'uncertain-comparison',
        selectorPath,
        reason: 'unmatched-select-structure',
      });
      continue;
    }

    const allSelectors = [...new Set([...sourceBranches.keys(), ...targetBranches.keys()])].sort(
      compare,
    );
    let unmatchedBranch = false;
    for (const selector of allSelectors) {
      const sourceCounts = sourceBranches.get(selector);
      const targetCounts = targetBranches.get(selector);
      if (!sourceCounts || !targetCounts) {
        unmatchedBranch = true;
        continue;
      }
      const allArgKeys = [...new Set([...sourceCounts.keys(), ...targetCounts.keys()])].sort(
        compare,
      );
      for (const argKey of allArgKeys) {
        const totalSource = sourceTotals.get(argKey) ?? 0;
        const totalTarget = targetTotals.get(argKey) ?? 0;
        if (totalSource !== totalTarget) continue;
        const sourceCount = sourceCounts.get(argKey) ?? 0;
        const targetCount = targetCounts.get(argKey) ?? 0;
        if (sourceCount === targetCount) continue;
        const [argument, kind] = JSON.parse(argKey) as [string, string];
        add({
          ...base,
          code: 'branch-multiplicity-changed',
          selectorPath,
          selector,
          argument,
          kind,
          sourceCount,
          targetCount,
          totalCount: totalSource,
        });
      }
    }
    if (unmatchedBranch) {
      inconclusive = true;
      add({
        ...base,
        code: 'uncertain-comparison',
        selectorPath,
        reason: 'unmatched-select-structure',
      });
    }
  }

  diagnostics.sort((a, b) =>
    compare(
      JSON.stringify([
        a.selectorPath ?? [],
        a.selector ?? '',
        a.argument ?? '',
        a.kind ?? '',
        a.code,
        a.reason ?? '',
      ]),
      JSON.stringify([
        b.selectorPath ?? [],
        b.selector ?? '',
        b.argument ?? '',
        b.kind ?? '',
        b.code,
        b.reason ?? '',
      ]),
    ),
  );

  return {
    validatorVersion: VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}

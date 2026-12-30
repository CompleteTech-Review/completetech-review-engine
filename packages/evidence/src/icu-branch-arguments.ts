/** Offline detection of arguments moved between matched ICU select branches. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsArgument,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

const VERSION = '1.0.0';

export interface IcuBranchArgumentsInput {
  readonly source: FormatJsMessageObservation;
  readonly target: FormatJsMessageObservation;
}

export interface IcuBranchArgumentDiagnostic {
  readonly code:
    'misplaced-argument' | 'syntax-unavailable' | 'unsupported-syntax' | 'uncertain-comparison';
  readonly messageId: string;
  readonly selectorPath?: readonly string[];
  readonly targetSelector?: string;
  readonly targetLocation: FormatJsSourceLocation;
  readonly argument?: string;
  readonly kind?: string;
  readonly reason?: string;
}

export interface IcuBranchArgumentsResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuBranchArgumentDiagnostic[];
}

type ArgumentMap = Map<string, Set<string>>;
type SelectMap = Map<string, Map<string, ArgumentMap>>;
const SUPPORTED_KINDS = new Set([
  'argument',
  'number',
  'date',
  'time',
  'plural',
  'select',
  'selectordinal',
]);

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function signatures(args: readonly FormatJsArgument[]): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const arg of args) {
    let kinds = result.get(arg.name);
    if (!kinds) result.set(arg.name, (kinds = new Set()));
    kinds.add(arg.kind);
  }
  return result;
}

function allSignatures(args: readonly FormatJsArgument[]): ArgumentMap {
  const result = signatures(args);
  for (const arg of args) {
    for (const branch of arg.branches ?? []) {
      for (const [name, kinds] of allSignatures(branch.arguments)) {
        let combined = result.get(name);
        if (!combined) result.set(name, (combined = new Set()));
        for (const kind of kinds) combined.add(kind);
      }
    }
  }
  return result;
}

function sameSignatures(a: Map<string, Set<string>>, b: Map<string, Set<string>>): boolean {
  if (a.size !== b.size) return false;
  for (const [name, kinds] of a) {
    const other = b.get(name);
    if (!other || kinds.size !== other.size || [...kinds].some((kind) => !other.has(kind))) {
      return false;
    }
  }
  return true;
}

function collectSelects(
  args: readonly FormatJsArgument[],
  selectorPath: string[],
  out: SelectMap,
  duplicates: Set<string>,
): void {
  for (const arg of args) {
    if (!arg.branches?.length) continue;
    if (arg.kind === 'select') {
      const key = JSON.stringify([...selectorPath, `select:${arg.name}`]);
      if (out.has(key)) duplicates.add(key);
      const branches = out.get(key) ?? new Map<string, ArgumentMap>();
      out.set(key, branches);
      for (const branch of arg.branches) {
        if (branches.has(branch.selector)) duplicates.add(key);
        const branchArgs = allSignatures(branch.arguments);
        branches.set(branch.selector, branchArgs);
        collectSelects(
          branch.arguments,
          [...selectorPath, `select:${arg.name}=${branch.selector}`],
          out,
          duplicates,
        );
      }
    } else if (arg.kind === 'plural' || arg.kind === 'selectordinal') {
      // Plural labels vary by locale. Nested selects under them cannot be safely paired here.
      continue;
    }
  }
}

function validateBounds(observation: FormatJsMessageObservation): void {
  if (observation.status !== 'parsed') return;
  if (!Array.isArray(observation.arguments)) throw new Error('invalid input');
  let nodes = 0;
  let characters = 0;
  const distinct = new Set<string>();
  const countString = (value: string, max: number): void => {
    if (typeof value !== 'string' || value.length > max) throw new Error('resource limit');
    characters += value.length;
    if (characters > FORMATJS_PARITY_LIMITS.maxTotalCharacters) throw new Error('resource limit');
  };
  const walk = (args: readonly FormatJsArgument[], depth: number): void => {
    if (!Array.isArray(args) || args.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode) {
      throw new Error('invalid input');
    }
    if (depth > FORMATJS_PARITY_LIMITS.maxNestingDepth) throw new Error('resource limit');
    for (const arg of args) {
      if (++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory) throw new Error('resource limit');
      if (!arg || typeof arg !== 'object') throw new Error('invalid input');
      countString(arg.name, FORMATJS_PARITY_LIMITS.maxArgumentNameLength);
      countString(arg.kind, FORMATJS_PARITY_LIMITS.maxArgumentNameLength);
      distinct.add(arg.name);
      if (distinct.size > FORMATJS_PARITY_LIMITS.maxDistinctArgumentsPerMessage) {
        throw new Error('resource limit');
      }
      if (arg.branches && arg.branches.length > FORMATJS_PARITY_LIMITS.maxBranchesPerArgument)
        throw new Error('resource limit');
      for (const branch of arg.branches ?? []) {
        if (!branch || typeof branch !== 'object') throw new Error('invalid input');
        countString(branch.selector, FORMATJS_PARITY_LIMITS.maxSelectorLength);
        walk(branch.arguments, depth + 1);
      }
    }
  };
  walk(observation.arguments ?? [], 0);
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

/** Internal helper; callers provide decoded observations and no raw message text is returned. */
export function compareIcuBranchArguments(
  input: IcuBranchArgumentsInput,
): IcuBranchArgumentsResult {
  const { source, target } = input;
  if (!source || !target || source.id !== target.id) throw new Error('invalid input');
  validateBounds(source);
  validateBounds(target);
  const diagnostics: IcuBranchArgumentDiagnostic[] = [];
  const add = (diagnostic: IcuBranchArgumentDiagnostic): void => {
    if (diagnostics.length >= FORMATJS_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  if (source.status === 'unavailable' || target.status === 'unavailable') {
    add({
      code: 'syntax-unavailable',
      messageId: source.id,
      targetLocation: target.location,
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
      code: 'unsupported-syntax',
      messageId: source.id,
      targetLocation: target.location,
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
      code: 'unsupported-syntax',
      messageId: source.id,
      targetLocation: target.location,
      reason: 'unsupported-argument-tree',
    });
    return {
      validatorVersion: VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }
  if (
    !sameSignatures(allSignatures(source.arguments ?? []), allSignatures(target.arguments ?? []))
  ) {
    add({
      code: 'uncertain-comparison',
      messageId: source.id,
      targetLocation: target.location,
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
  const sourceDuplicates = new Set<string>();
  const targetDuplicates = new Set<string>();
  collectSelects(source.arguments ?? [], [], sourceSelects, sourceDuplicates);
  collectSelects(target.arguments ?? [], [], targetSelects, targetDuplicates);
  const inconclusive = sourceDuplicates.size > 0 || targetDuplicates.size > 0;
  for (const [key, sourceBranches] of sourceSelects) {
    const targetBranches = targetSelects.get(key);
    if (!targetBranches) continue;
    if (sourceDuplicates.has(key) || targetDuplicates.has(key)) continue;
    const s = sourceBranches;
    const t = targetBranches;
    for (const [targetSelector, targetArgs] of t) {
      for (const [argument, targetKinds] of targetArgs) {
        for (const kind of targetKinds) {
          const origins = [...s]
            .filter(([, sourceArgs]) => sourceArgs.get(argument)?.has(kind))
            .map(([label]) => label);
          if (
            origins.length > 0 &&
            !origins.includes(targetSelector) &&
            origins.every((origin) => !t.get(origin)?.get(argument)?.has(kind))
          ) {
            add({
              code: 'misplaced-argument',
              messageId: source.id,
              selectorPath: JSON.parse(key) as string[],
              targetSelector,
              targetLocation: target.location,
              argument,
              kind,
            });
          }
        }
      }
    }
  }
  if (inconclusive)
    add({
      code: 'uncertain-comparison',
      messageId: source.id,
      targetLocation: target.location,
      reason: 'duplicate-select-branch',
    });
  diagnostics.sort((a, b) =>
    compare(
      JSON.stringify([a.selectorPath ?? [], a.targetSelector ?? '', a.argument ?? '', a.code]),
      JSON.stringify([b.selectorPath ?? [], b.targetSelector ?? '', b.argument ?? '', b.code]),
    ),
  );
  return {
    validatorVersion: VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}

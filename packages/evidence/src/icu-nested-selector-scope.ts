/** Offline detection of ICU selectors moved between matched outer select branches. */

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
const SELECTOR_KINDS = new Set(['plural', 'select', 'selectordinal']);

export interface IcuNestedSelectorScopeInput {
  readonly source: FormatJsMessageObservation;
  readonly target: FormatJsMessageObservation;
}

export interface IcuNestedSelectorScopeDiagnostic {
  readonly code:
    | 'misplaced-nested-selector'
    | 'syntax-unavailable'
    | 'unsupported-syntax'
    | 'uncertain-comparison';
  readonly messageId: string;
  readonly selectorPath?: readonly string[];
  readonly targetSelector?: string;
  readonly targetLocation: FormatJsSourceLocation;
  readonly selector?: string;
  readonly kind?: string;
  readonly reason?: string;
}

export interface IcuNestedSelectorScopeResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuNestedSelectorScopeDiagnostic[];
}

type Signature = string;
type BranchMap = Map<string, Set<Signature>>;
type ScopeMap = Map<string, Map<string, BranchMap>>;

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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
    if (!Array.isArray(args) || args.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode)
      throw new Error('invalid input');
    if (depth > FORMATJS_PARITY_LIMITS.maxNestingDepth) throw new Error('resource limit');
    for (const arg of args) {
      if (++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory) throw new Error('resource limit');
      if (!arg || typeof arg !== 'object') throw new Error('invalid input');
      countString(arg.name, FORMATJS_PARITY_LIMITS.maxArgumentNameLength);
      countString(arg.kind, FORMATJS_PARITY_LIMITS.maxArgumentNameLength);
      distinct.add(arg.name);
      if (distinct.size > FORMATJS_PARITY_LIMITS.maxDistinctArgumentsPerMessage)
        throw new Error('resource limit');
      if (arg.branches && arg.branches.length > FORMATJS_PARITY_LIMITS.maxBranchesPerArgument)
        throw new Error('resource limit');
      for (const branch of arg.branches ?? []) {
        if (!branch || typeof branch !== 'object') throw new Error('invalid input');
        countString(branch.selector, FORMATJS_PARITY_LIMITS.maxSelectorLength);
        walk(branch.arguments, depth + 1);
      }
    }
  };
  walk(observation.arguments, 0);
}

function hasUnsupportedSyntax(args: readonly FormatJsArgument[]): boolean {
  return args.some(
    (arg) =>
      !SUPPORTED_KINDS.has(arg.kind) ||
      (!!arg.branches?.length && !SELECTOR_KINDS.has(arg.kind)) ||
      (SELECTOR_KINDS.has(arg.kind) && !arg.branches?.length) ||
      (arg.branches
        ? arg.branches.some((branch) => hasUnsupportedSyntax(branch.arguments))
        : false),
  );
}

function collectScopes(
  args: readonly FormatJsArgument[],
  path: string[],
  out: ScopeMap,
  duplicates: Set<string>,
): void {
  for (const select of args) {
    if (select.kind !== 'select' || !select.branches?.length) continue;
    const selectKey = JSON.stringify([...path, `select:${select.name}`]);
    const branches = out.get(selectKey) ?? new Map<string, BranchMap>();
    if (out.has(selectKey)) duplicates.add(selectKey);
    out.set(selectKey, branches);
    for (const branch of select.branches) {
      if (branches.has(branch.selector)) duplicates.add(selectKey);
      const direct = new Map<string, Set<Signature>>();
      for (const child of branch.arguments) {
        if (!SELECTOR_KINDS.has(child.kind)) continue;
        const signature = JSON.stringify([child.name, child.kind]);
        const entries = direct.get(signature) ?? new Set<Signature>();
        entries.add(signature);
        direct.set(signature, entries);
      }
      branches.set(branch.selector, direct);
      // Select branches have stable named keys. Plural categories are locale-specific and aren't paired.
      collectScopes(
        branch.arguments,
        [...path, `select:${select.name}=${branch.selector}`],
        out,
        duplicates,
      );
    }
  }
}

function compareIcuNestedSelectorScope(
  input: IcuNestedSelectorScopeInput,
): IcuNestedSelectorScopeResult {
  const { source, target } = input;
  if (!source || !target || source.id !== target.id) throw new Error('invalid input');
  validateBounds(source);
  validateBounds(target);
  const diagnostics: IcuNestedSelectorScopeDiagnostic[] = [];
  const add = (diagnostic: IcuNestedSelectorScopeDiagnostic): void => {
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

  const sourceScopes: ScopeMap = new Map();
  const targetScopes: ScopeMap = new Map();
  const sourceDuplicates = new Set<string>();
  const targetDuplicates = new Set<string>();
  collectScopes(source.arguments ?? [], [], sourceScopes, sourceDuplicates);
  collectScopes(target.arguments ?? [], [], targetScopes, targetDuplicates);
  let inconclusive = false;
  for (const [key, sourceBranches] of sourceScopes) {
    const targetBranches = targetScopes.get(key);
    if (!targetBranches) continue;
    if (sourceDuplicates.has(key) || targetDuplicates.has(key)) {
      inconclusive = true;
      continue;
    }
    const shared = [...sourceBranches.keys()].filter((label) => targetBranches.has(label));
    for (const label of shared) {
      const sourceSelectors = sourceBranches.get(label)!;
      const targetSelectors = targetBranches.get(label)!;
      for (const signature of targetSelectors.keys()) {
        if (sourceSelectors.has(signature)) continue;
        const [selector, kind] = JSON.parse(signature) as [string, string];
        const origins = shared.filter((other) => sourceBranches.get(other)!.has(signature));
        const kindChangedInPlace = [...sourceSelectors.keys()].some(
          (sourceSignature) => JSON.parse(sourceSignature)[0] === selector,
        );
        if (
          !kindChangedInPlace &&
          !(
            origins.length > 0 &&
            origins.every((origin) => !targetBranches.get(origin)!.has(signature))
          )
        )
          continue;
        add({
          code: 'misplaced-nested-selector',
          messageId: source.id,
          selectorPath: JSON.parse(key) as string[],
          targetSelector: label,
          targetLocation: target.location,
          selector,
          kind,
        });
      }
    }
  }
  if (sourceDuplicates.size || targetDuplicates.size) {
    inconclusive = true;
    add({
      code: 'uncertain-comparison',
      messageId: source.id,
      targetLocation: target.location,
      reason: 'duplicate-select-branch',
    });
  }
  diagnostics.sort((a, b) =>
    compare(
      JSON.stringify([
        a.selectorPath ?? [],
        a.targetSelector ?? '',
        a.selector ?? '',
        a.kind ?? '',
        a.code,
      ]),
      JSON.stringify([
        b.selectorPath ?? [],
        b.targetSelector ?? '',
        b.selector ?? '',
        b.kind ?? '',
        b.code,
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

export { compareIcuNestedSelectorScope };

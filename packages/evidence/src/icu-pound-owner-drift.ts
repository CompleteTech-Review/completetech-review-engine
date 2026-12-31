/** Offline comparison of the plural argument that owns explicit ICU pound nodes. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsArgument,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_POUND_OWNER_DRIFT_VERSION = '1.0.0';

export interface IcuPoundBranchStep {
  readonly kind: 'plural' | 'select' | 'selectordinal';
  readonly argument: string;
  readonly selector: string;
}

export interface IcuPoundNode {
  readonly branchPath: readonly IcuPoundBranchStep[];
  readonly location: FormatJsSourceLocation;
}

export interface IcuPoundBranchCorrespondence {
  readonly sourcePath: readonly IcuPoundBranchStep[];
  readonly targetPath: readonly IcuPoundBranchStep[];
}

export interface IcuPoundOwnerDriftInput {
  readonly source: FormatJsMessageObservation;
  readonly target: FormatJsMessageObservation;
  readonly sourcePounds: readonly IcuPoundNode[];
  readonly targetPounds: readonly IcuPoundNode[];
  readonly branchCorrespondence: readonly IcuPoundBranchCorrespondence[];
}

export interface IcuPoundOwnerDriftDiagnostic {
  readonly code:
    'pound-owner-changed' | 'syntax-unavailable' | 'unsupported-syntax' | 'uncertain-comparison';
  readonly messageId: string;
  readonly targetLocation: FormatJsSourceLocation;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly sourceOwner?: string;
  readonly targetOwner?: string;
  readonly reason?: string;
}

export interface IcuPoundOwnerDriftResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuPoundOwnerDriftDiagnostic[];
}

type Path = readonly IcuPoundBranchStep[];

function pathKey(path: Path): string {
  return JSON.stringify(path.map(({ kind, argument, selector }) => [kind, argument, selector]));
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function ownerAt(args: readonly FormatJsArgument[], path: Path): string | undefined {
  let current = args;
  let owner: string | undefined;
  for (const step of path) {
    const candidates = current.filter(
      (arg) => arg.kind === step.kind && arg.name === step.argument && arg.branches,
    );
    if (candidates.length !== 1) throw new Error('ambiguous branch path');
    const selected = candidates[0]!.branches!.filter((branch) => branch.selector === step.selector);
    if (selected.length !== 1) throw new Error('ambiguous branch path');
    if (step.kind === 'plural' || step.kind === 'selectordinal') owner = step.argument;
    current = selected[0]!.arguments;
  }
  return owner;
}

function validateObservation(observation: FormatJsMessageObservation): void {
  if (observation.status !== 'parsed') return;
  let nodes = 0;
  let chars = 0;
  const walk = (args: readonly FormatJsArgument[], depth: number): void => {
    if (!Array.isArray(args) || args.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode)
      throw new Error('invalid input');
    if (depth > FORMATJS_PARITY_LIMITS.maxNestingDepth) throw new Error('resource limit');
    for (const arg of args) {
      if (!arg || typeof arg !== 'object' || ++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory)
        throw new Error('invalid input');
      if (typeof arg.name !== 'string' || typeof arg.kind !== 'string')
        throw new Error('invalid input');
      chars += arg.name.length + arg.kind.length;
      if (chars > FORMATJS_PARITY_LIMITS.maxTotalCharacters) throw new Error('resource limit');
      if (arg.branches && arg.branches.length > FORMATJS_PARITY_LIMITS.maxBranchesPerArgument)
        throw new Error('resource limit');
      for (const branch of arg.branches ?? []) {
        if (!branch || typeof branch.selector !== 'string') throw new Error('invalid input');
        chars += branch.selector.length;
        walk(branch.arguments, depth + 1);
      }
    }
  };
  walk(observation.arguments ?? [], 0);
}

function hasUnsupportedTree(args: readonly FormatJsArgument[]): boolean {
  return args.some(
    (arg) =>
      !['argument', 'number', 'date', 'time', 'plural', 'select', 'selectordinal'].includes(
        arg.kind,
      ) ||
      (!!arg.branches?.length && !['plural', 'select', 'selectordinal'].includes(arg.kind)) ||
      (['plural', 'select', 'selectordinal'].includes(arg.kind) && !arg.branches?.length) ||
      (arg.branches ? arg.branches.some((branch) => hasUnsupportedTree(branch.arguments)) : false),
  );
}

function checkPath(path: Path): void {
  if (!Array.isArray(path) || path.length > FORMATJS_PARITY_LIMITS.maxNestingDepth)
    throw new Error('invalid input');
  for (const step of path) {
    if (
      !step ||
      !['plural', 'select', 'selectordinal'].includes(step.kind) ||
      typeof step.argument !== 'string' ||
      step.argument.length > FORMATJS_PARITY_LIMITS.maxArgumentNameLength ||
      typeof step.selector !== 'string' ||
      step.selector.length > FORMATJS_PARITY_LIMITS.maxSelectorLength
    )
      throw new Error('invalid input');
  }
}

/** Compares locally supplied pound nodes; it never parses or formats message text. */
export function compareIcuPoundOwnerDrift(
  input: IcuPoundOwnerDriftInput,
): IcuPoundOwnerDriftResult {
  const { source, target } = input;
  if (!source || !target || source.id !== target.id) throw new Error('invalid input');
  validateObservation(source);
  validateObservation(target);
  const diagnostics: IcuPoundOwnerDriftDiagnostic[] = [];
  const append = (diagnostic: IcuPoundOwnerDriftDiagnostic): void => {
    if (diagnostics.length >= FORMATJS_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  const inconclusive = (code: 'syntax-unavailable' | 'unsupported-syntax', reason: string) => {
    append({ code, messageId: source.id, targetLocation: target.location, reason });
    return {
      validatorVersion: ICU_POUND_OWNER_DRIFT_VERSION,
      evidenceLevel: 'static_tool' as const,
      status: 'inconclusive' as const,
      diagnostics,
    };
  };
  if (source.status === 'unavailable' || target.status === 'unavailable')
    return inconclusive('syntax-unavailable', 'parse-unavailable');
  if (source.status !== 'parsed' || target.status !== 'parsed')
    return inconclusive('unsupported-syntax', 'unsupported-parse');
  if (hasUnsupportedTree(source.arguments ?? []) || hasUnsupportedTree(target.arguments ?? []))
    return inconclusive('unsupported-syntax', 'unsupported-argument-tree');
  if (
    !Array.isArray(input.sourcePounds) ||
    !Array.isArray(input.targetPounds) ||
    !Array.isArray(input.branchCorrespondence)
  )
    throw new Error('invalid input');

  const mappings = new Map<string, string>();
  const reverseMappings = new Map<string, string>();
  for (const mapping of input.branchCorrespondence) {
    checkPath(mapping.sourcePath);
    checkPath(mapping.targetPath);
    const s = pathKey(mapping.sourcePath);
    const t = pathKey(mapping.targetPath);
    if (mappings.has(s) || reverseMappings.has(t))
      return inconclusive('unsupported-syntax', 'ambiguous-branch-correspondence');
    mappings.set(s, t);
    reverseMappings.set(t, s);
  }

  type Pound = {
    path: Path;
    key: string;
    owner: string | undefined;
    location: FormatJsSourceLocation;
  };
  const collect = (items: readonly IcuPoundNode[], args: readonly FormatJsArgument[]): Pound[] => {
    if (items.length > FORMATJS_PARITY_LIMITS.maxNodesPerInventory)
      throw new Error('resource limit');
    return items.map((node) => {
      if (!node || typeof node !== 'object') throw new Error('invalid input');
      checkPath(node.branchPath);
      const owner = ownerAt(args, node.branchPath);
      return {
        path: node.branchPath,
        key: pathKey(node.branchPath),
        owner,
        location: node.location,
      };
    });
  };
  let sourcePounds: Pound[];
  let targetPounds: Pound[];
  try {
    sourcePounds = collect(input.sourcePounds, source.arguments ?? []);
    targetPounds = collect(input.targetPounds, target.arguments ?? []);
  } catch (error) {
    if (error instanceof Error && error.message === 'ambiguous branch path')
      return inconclusive('unsupported-syntax', 'ambiguous-branch-path');
    throw error;
  }
  const sourceByRegion = new Map<string, Pound[]>();
  const targetByRegion = new Map<string, Pound[]>();
  for (const pound of sourcePounds) {
    const region = mappings.has(pound.key) ? pound.key : pound.path.length === 0 ? '[]' : undefined;
    if (region === undefined)
      return inconclusive('unsupported-syntax', 'missing-branch-correspondence');
    const list = sourceByRegion.get(region) ?? [];
    list.push(pound);
    sourceByRegion.set(region, list);
  }
  for (const pound of targetPounds) {
    const region = reverseMappings.get(pound.key) ?? (pound.path.length === 0 ? '[]' : undefined);
    if (region === undefined)
      return inconclusive('unsupported-syntax', 'missing-branch-correspondence');
    const list = targetByRegion.get(region) ?? [];
    list.push(pound);
    targetByRegion.set(region, list);
  }
  for (const [region, sourceItems] of sourceByRegion) {
    const targets = targetByRegion.get(region) ?? [];
    if (sourceItems.length !== targets.length)
      return inconclusive('unsupported-syntax', 'pound-count-changed-in-matched-region');
    const remaining = new Map<string | undefined, Pound[]>();
    for (const item of sourceItems) {
      const list = remaining.get(item.owner) ?? [];
      list.push(item);
      remaining.set(item.owner, list);
    }
    for (const t of [...targets].sort((a, b) =>
      compare(JSON.stringify(a.location), JSON.stringify(b.location)),
    )) {
      const sameOwner = remaining.get(t.owner);
      if (sameOwner?.length) {
        sameOwner.pop();
        continue;
      }
      const [s] = [...remaining.values()].flat();
      if (!s) return inconclusive('unsupported-syntax', 'ambiguous-pound-occurrence-mapping');
      remaining.get(s.owner)!.splice(remaining.get(s.owner)!.indexOf(s), 1);
      append({
        code: 'pound-owner-changed',
        messageId: source.id,
        sourceLocation: s.location,
        targetLocation: t.location,
        ...(s.owner !== undefined ? { sourceOwner: s.owner } : {}),
        ...(t.owner !== undefined ? { targetOwner: t.owner } : {}),
      });
    }
  }
  if ([...targetByRegion.keys()].some((region) => !sourceByRegion.has(region)))
    return inconclusive('unsupported-syntax', 'pound-count-changed-in-matched-region');
  diagnostics.sort((a, b) =>
    compare(
      JSON.stringify([a.targetLocation, a.sourceLocation]),
      JSON.stringify([b.targetLocation, b.sourceLocation]),
    ),
  );
  return {
    validatorVersion: ICU_POUND_OWNER_DRIFT_VERSION,
    evidenceLevel: 'static_tool',
    status: 'checked',
    diagnostics,
  };
}

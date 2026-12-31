/** Finds impossible nested select branches in already parsed FormatJS observations. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsArgument,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

const VERSION = '1.0.0';
const KINDS = new Set(['argument', 'number', 'date', 'time', 'plural', 'select', 'selectordinal']);
const BRANCHING = new Set(['plural', 'select', 'selectordinal']);

export interface IcuRepeatedSelectPathsDiagnostic {
  readonly code: 'unreachable-branch' | 'syntax-unavailable' | 'unsupported-syntax';
  readonly messageId: string;
  /** Stable path from the message root; labels are preserved exactly. */
  readonly branchPath?: readonly string[];
  readonly location: FormatJsSourceLocation;
  readonly reason?: string;
}

export interface IcuRepeatedSelectPathsResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuRepeatedSelectPathsDiagnostic[];
}

interface Constraint {
  exact?: string;
  excluded: Set<string>;
}

type Constraints = ReadonlyMap<string, Constraint>;

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function bounded(observation: FormatJsMessageObservation): boolean {
  if (observation.status !== 'parsed') return true;
  if (
    observation.id.length > FORMATJS_PARITY_LIMITS.maxMessageIdLength ||
    observation.location.file.length > FORMATJS_PARITY_LIMITS.maxFilePathLength
  )
    return false;
  let nodes = 0;
  let characters = observation.id.length + observation.location.file.length;
  const names = new Set<string>();
  const walk = (args: readonly FormatJsArgument[], depth: number): boolean => {
    if (
      !Array.isArray(args) ||
      args.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode ||
      depth > FORMATJS_PARITY_LIMITS.maxNestingDepth
    )
      return false;
    for (const arg of args) {
      if (
        !arg ||
        typeof arg.name !== 'string' ||
        typeof arg.kind !== 'string' ||
        ++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory
      )
        return false;
      names.add(arg.name);
      characters += arg.name.length + arg.kind.length;
      if (
        names.size > FORMATJS_PARITY_LIMITS.maxDistinctArgumentsPerMessage ||
        characters > FORMATJS_PARITY_LIMITS.maxTotalCharacters
      )
        return false;
      if (arg.branches !== undefined) {
        if (
          !Array.isArray(arg.branches) ||
          arg.branches.length > FORMATJS_PARITY_LIMITS.maxBranchesPerArgument
        )
          return false;
        for (const branch of arg.branches) {
          if (!branch || typeof branch.selector !== 'string') return false;
          if (branch.selector.length > FORMATJS_PARITY_LIMITS.maxSelectorLength) return false;
          characters += branch.selector.length;
          if (
            characters > FORMATJS_PARITY_LIMITS.maxTotalCharacters ||
            !walk(branch.arguments, depth + 1)
          )
            return false;
        }
      }
    }
    return true;
  };
  return Array.isArray(observation.arguments) && walk(observation.arguments, 0);
}

function unsupported(args: readonly FormatJsArgument[]): boolean {
  return args.some((arg) => {
    if (!KINDS.has(arg.kind)) return true;
    if (arg.branches !== undefined && !BRANCHING.has(arg.kind)) return true;
    if (BRANCHING.has(arg.kind) && !arg.branches?.length) return true;
    if (arg.branches) {
      const labels = new Set<string>();
      for (const branch of arg.branches) {
        if (labels.has(branch.selector) || unsupported(branch.arguments)) return true;
        labels.add(branch.selector);
      }
    }
    return false;
  });
}

function childConstraints(
  inherited: Constraints,
  name: string,
  selector: string,
  siblings: readonly string[],
): { constraints: Map<string, Constraint>; reachable: boolean } {
  const next = new Map(inherited);
  const prior = inherited.get(name);
  const value: Constraint = prior
    ? {
        ...(prior.exact === undefined ? {} : { exact: prior.exact }),
        excluded: new Set(prior.excluded),
      }
    : { excluded: new Set() };
  if (selector === 'other') {
    for (const sibling of siblings) if (sibling !== 'other') value.excluded.add(sibling);
  } else if (value.exact !== undefined && value.exact !== selector) {
    return { constraints: next, reachable: false };
  } else {
    value.exact = selector;
  }
  const reachable = value.exact === undefined || !value.excluded.has(value.exact);
  next.set(name, value);
  return { constraints: next, reachable };
}

/** Uses only exact select literals and exclusions; plural labels are never interpreted. */
export function findIcuRepeatedSelectPaths(
  observation: FormatJsMessageObservation,
): IcuRepeatedSelectPathsResult {
  if (
    !observation ||
    typeof observation.id !== 'string' ||
    !observation.location ||
    typeof observation.location.file !== 'string'
  )
    throw new Error('invalid input');
  const diagnostics: IcuRepeatedSelectPathsDiagnostic[] = [];
  const add = (diagnostic: IcuRepeatedSelectPathsDiagnostic): void => {
    if (diagnostics.length >= FORMATJS_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  if (observation.status === 'unavailable' || observation.status === 'unsupported') {
    add({
      code: observation.status === 'unavailable' ? 'syntax-unavailable' : 'unsupported-syntax',
      messageId: observation.id,
      location: observation.location,
      reason: observation.status,
    });
    return {
      validatorVersion: VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }
  if (observation.status !== 'parsed' || !bounded(observation)) throw new Error('invalid input');
  if (unsupported(observation.arguments!)) {
    add({
      code: 'unsupported-syntax',
      messageId: observation.id,
      location: observation.location,
      reason: 'unsupported-argument-tree',
    });
    return {
      validatorVersion: VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }
  const walk = (
    args: readonly FormatJsArgument[],
    constraints: Constraints,
    path: readonly string[],
  ): void => {
    for (const arg of args) {
      if (!arg.branches) continue;
      const labels = arg.branches.map((branch) => branch.selector);
      for (const branch of arg.branches) {
        const part = `${arg.kind}:${arg.name}=${branch.selector}`;
        let child = constraints;
        if (arg.kind === 'select') {
          const result = childConstraints(constraints, arg.name, branch.selector, labels);
          child = result.constraints;
          if (!result.reachable) {
            add({
              code: 'unreachable-branch',
              messageId: observation.id,
              branchPath: [...path, part],
              location: observation.location,
            });
            continue;
          }
        }
        walk(branch.arguments, child, [...path, part]);
      }
    }
  };
  walk(observation.arguments!, new Map(), []);
  diagnostics.sort((a, b) =>
    compare((a.branchPath ?? []).join('\u0000'), (b.branchPath ?? []).join('\u0000')),
  );
  return {
    validatorVersion: VERSION,
    evidenceLevel: 'static_tool',
    status: 'checked',
    diagnostics,
  };
}

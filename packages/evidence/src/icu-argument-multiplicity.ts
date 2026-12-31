/** Offline occurrence-count comparison for bounded FormatJS observations. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsArgument,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

const VERSION = '1.0.0';
const KINDS = new Set(['argument', 'number', 'date', 'time', 'plural', 'select', 'selectordinal']);

export interface IcuArgumentMultiplicityInput {
  readonly source: FormatJsMessageObservation;
  readonly target: FormatJsMessageObservation;
}

export interface IcuArgumentMultiplicityDiagnostic {
  readonly code:
    | 'repeated-occurrence'
    | 'dropped-occurrence'
    | 'syntax-unavailable'
    | 'unsupported-syntax'
    | 'uncertain-comparison';
  readonly messageId: string;
  readonly targetLocation: FormatJsSourceLocation;
  readonly argument?: string;
  readonly kind?: string;
  readonly selectorPath?: readonly string[];
  readonly sourceCount?: number;
  readonly targetCount?: number;
  readonly reason?: string;
}

export interface IcuArgumentMultiplicityResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuArgumentMultiplicityDiagnostic[];
}

type CountMap = Map<string, number>;
type SignatureSet = Map<string, Set<string>>;

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function key(name: string, kind: string, path: readonly string[]): string {
  return JSON.stringify([path, name, kind]);
}

function collectSignatures(args: readonly FormatJsArgument[], out: SignatureSet): void {
  for (const arg of args) {
    let kinds = out.get(arg.name);
    if (!kinds) out.set(arg.name, (kinds = new Set()));
    kinds.add(arg.kind);
    for (const branch of arg.branches ?? []) collectSignatures(branch.arguments, out);
  }
}

function sameSignatures(a: SignatureSet, b: SignatureSet): boolean {
  if (a.size !== b.size) return false;
  for (const [name, kinds] of a) {
    const other = b.get(name);
    if (!other || kinds.size !== other.size || [...kinds].some((kind) => !other.has(kind)))
      return false;
  }
  return true;
}

function validate(observation: FormatJsMessageObservation): void {
  if (!observation || typeof observation !== 'object' || typeof observation.id !== 'string')
    throw new Error('invalid input');
  if (observation.id.length > FORMATJS_PARITY_LIMITS.maxMessageIdLength)
    throw new Error('resource limit');
  if (!observation.location || typeof observation.location.file !== 'string')
    throw new Error('invalid input');
  if (observation.location.file.length > FORMATJS_PARITY_LIMITS.maxFilePathLength)
    throw new Error('resource limit');
  if (!Number.isSafeInteger(observation.location.line) || observation.location.line < 1)
    throw new Error('invalid input');
  if (
    observation.location.column !== undefined &&
    (!Number.isSafeInteger(observation.location.column) || observation.location.column < 1)
  )
    throw new Error('invalid input');
  if (observation.status !== 'parsed') return;
  if (!Array.isArray(observation.arguments)) throw new Error('invalid input');
  let nodes = 0;
  let characters = 0;
  const names = new Set<string>();
  const walk = (args: readonly FormatJsArgument[], depth: number): void => {
    if (!Array.isArray(args) || args.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode)
      throw new Error('resource limit');
    if (depth > FORMATJS_PARITY_LIMITS.maxNestingDepth) throw new Error('resource limit');
    for (let i = 0; i < args.length; i++) {
      if (!Object.hasOwn(args, i)) throw new Error('invalid input');
      const arg = args[i];
      if (
        !arg ||
        typeof arg !== 'object' ||
        typeof arg.name !== 'string' ||
        typeof arg.kind !== 'string'
      )
        throw new Error('invalid input');
      if (++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory) throw new Error('resource limit');
      if (
        arg.name.length > FORMATJS_PARITY_LIMITS.maxArgumentNameLength ||
        arg.kind.length > FORMATJS_PARITY_LIMITS.maxArgumentNameLength
      )
        throw new Error('resource limit');
      characters += arg.name.length + arg.kind.length;
      if (characters > FORMATJS_PARITY_LIMITS.maxTotalCharacters) throw new Error('resource limit');
      names.add(arg.name);
      if (names.size > FORMATJS_PARITY_LIMITS.maxDistinctArgumentsPerMessage)
        throw new Error('resource limit');
      if (arg.branches !== undefined) {
        if (
          !Array.isArray(arg.branches) ||
          arg.branches.length > FORMATJS_PARITY_LIMITS.maxBranchesPerArgument
        )
          throw new Error('resource limit');
        for (const branch of arg.branches) {
          if (
            !branch ||
            typeof branch.selector !== 'string' ||
            branch.selector.length > FORMATJS_PARITY_LIMITS.maxSelectorLength
          )
            throw new Error('invalid input');
          characters += branch.selector.length;
          if (characters > FORMATJS_PARITY_LIMITS.maxTotalCharacters)
            throw new Error('resource limit');
          walk(branch.arguments, depth + 1);
        }
      }
    }
  };
  walk(observation.arguments, 0);
}

function unsupported(args: readonly FormatJsArgument[]): boolean {
  return args.some(
    (arg) =>
      !KINDS.has(arg.kind) ||
      (!!arg.branches?.length && !['plural', 'select', 'selectordinal'].includes(arg.kind)) ||
      (['plural', 'select', 'selectordinal'].includes(arg.kind) && !arg.branches?.length) ||
      (arg.branches ? arg.branches.some((branch) => unsupported(branch.arguments)) : false),
  );
}

function collectCounts(
  args: readonly FormatJsArgument[],
  path: readonly string[],
  out: CountMap,
): void {
  for (const arg of args) {
    const id = key(arg.name, arg.kind, path);
    out.set(id, (out.get(id) ?? 0) + 1);
    if (arg.kind === 'select') {
      const seen = new Set<string>();
      for (const branch of arg.branches ?? []) {
        if (seen.has(branch.selector)) throw new Error('duplicate select branch');
        seen.add(branch.selector);
        collectCounts(branch.arguments, [...path, `select:${arg.name}=${branch.selector}`], out);
      }
    }
  }
}

/** Compares already decoded local observations; it never parses or formats messages. */
export function compareIcuArgumentMultiplicity(
  input: IcuArgumentMultiplicityInput,
): IcuArgumentMultiplicityResult {
  const { source, target } = input;
  if (!source || !target || source.id !== target.id) throw new Error('invalid input');
  validate(source);
  validate(target);
  const emit = (
    diagnostics: IcuArgumentMultiplicityDiagnostic[],
    diagnostic: IcuArgumentMultiplicityDiagnostic,
  ): void => {
    if (diagnostics.length >= FORMATJS_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  const diagnostics: IcuArgumentMultiplicityDiagnostic[] = [];
  const base = { messageId: source.id, targetLocation: target.location };
  if (source.status === 'unavailable' || target.status === 'unavailable') {
    emit(diagnostics, { ...base, code: 'syntax-unavailable', reason: 'parse-unavailable' });
    return {
      validatorVersion: VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }
  if (source.status !== 'parsed' || target.status !== 'parsed') {
    emit(diagnostics, { ...base, code: 'unsupported-syntax', reason: 'unsupported-parse' });
    return {
      validatorVersion: VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }
  if (unsupported(source.arguments!) || unsupported(target.arguments!)) {
    emit(diagnostics, { ...base, code: 'unsupported-syntax', reason: 'unsupported-argument-tree' });
    return {
      validatorVersion: VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }
  const sourceSignatures: SignatureSet = new Map();
  const targetSignatures: SignatureSet = new Map();
  collectSignatures(source.arguments!, sourceSignatures);
  collectSignatures(target.arguments!, targetSignatures);
  if (!sameSignatures(sourceSignatures, targetSignatures)) {
    emit(diagnostics, {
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
  const sourceCounts: CountMap = new Map();
  const targetCounts: CountMap = new Map();
  try {
    collectCounts(source.arguments!, [], sourceCounts);
    collectCounts(target.arguments!, [], targetCounts);
  } catch {
    emit(diagnostics, { ...base, code: 'uncertain-comparison', reason: 'duplicate-select-branch' });
    return {
      validatorVersion: VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics,
    };
  }
  const keys = [...new Set([...sourceCounts.keys(), ...targetCounts.keys()])].sort(cmp);
  for (const id of keys) {
    const [path, argument, kind] = JSON.parse(id) as [string[], string, string];
    const sourceCount = sourceCounts.get(id) ?? 0;
    const targetCount = targetCounts.get(id) ?? 0;
    if (sourceCount === targetCount) continue;
    emit(diagnostics, {
      ...base,
      code: targetCount > sourceCount ? 'repeated-occurrence' : 'dropped-occurrence',
      argument,
      kind,
      ...(path.length ? { selectorPath: path } : {}),
      sourceCount,
      targetCount,
    });
  }
  return {
    validatorVersion: VERSION,
    evidenceLevel: 'static_tool',
    status: 'checked',
    diagnostics,
  };
}

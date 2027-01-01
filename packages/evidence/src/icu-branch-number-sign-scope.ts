/** Compare parser-identified ICU `#` tokens within aligned plural branches. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_BRANCH_NUMBER_SIGN_SCOPE_VERSION = '1.0.0';
export const ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS = {
  ...FORMATJS_PARITY_LIMITS,
  maxNumberTokensPerBranch: 1000,
} as const;

export interface IcuBranchNumberSignScopeBranch {
  readonly selector: string;
  readonly arguments: readonly IcuBranchNumberSignScopeArgument[];
  /** Offsets of parser-identified pound tokens owned by this plural branch. */
  readonly numberOffsets?: readonly number[];
}

export interface IcuBranchNumberSignScopeArgument {
  readonly name: string;
  readonly kind: string;
  readonly branches?: readonly IcuBranchNumberSignScopeBranch[];
}

export interface IcuBranchNumberSignScopeObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: 'parsed' | 'unavailable' | 'unsupported';
  readonly arguments?: readonly IcuBranchNumberSignScopeArgument[];
  readonly reason?: string;
}

export interface IcuBranchNumberSignScopeInput {
  readonly source: IcuBranchNumberSignScopeObservation;
  readonly target: IcuBranchNumberSignScopeObservation;
}

export interface IcuBranchNumberSignScopeDiagnostic {
  readonly code:
    'branch-count-mismatch' | 'uncertain-comparison' | 'syntax-unavailable' | 'unsupported-syntax';
  readonly messageId: string;
  readonly sourceLocation: FormatJsSourceLocation;
  readonly targetLocation: FormatJsSourceLocation;
  readonly selectorPath?: readonly string[];
  readonly selector?: string;
  readonly sourceCount?: number;
  readonly targetCount?: number;
  readonly sourceOffsets?: readonly number[];
  readonly targetOffsets?: readonly number[];
  readonly reason?: string;
}

export interface IcuBranchNumberSignScopeResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuBranchNumberSignScopeDiagnostic[];
}

interface BranchCount {
  readonly owner: string;
  readonly path: readonly string[];
  readonly selector: string;
  readonly offsets: readonly number[];
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function boundedString(value: unknown, max: number, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

function validateLocation(value: unknown): asserts value is FormatJsSourceLocation {
  if (!plain(value)) throw new Error('invalid input');
  boundedString(value.file, ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxFilePathLength);
  if (!Number.isSafeInteger(value.line) || (value.line as number) < 1)
    throw new Error('invalid input');
  if (
    value.column !== undefined &&
    (!Number.isSafeInteger(value.column) || (value.column as number) < 1)
  )
    throw new Error('invalid input');
}

function collect(observation: IcuBranchNumberSignScopeObservation): {
  branches: Map<string, BranchCount>;
  ambiguous: Set<string>;
} {
  if (!plain(observation)) throw new Error('invalid input');
  boundedString(observation.id, ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxMessageIdLength, true);
  validateLocation(observation.location);
  const out = new Map<string, BranchCount>();
  const ambiguous = new Set<string>();
  let nodes = 0;
  let chars = observation.id.length + observation.location.file.length;
  const addChars = (n: number) => {
    chars += n;
    if (chars > ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  const walk = (
    args: unknown,
    path: readonly string[],
    pluralOwners: readonly string[],
    depth: number,
  ): void => {
    dense(args);
    if (args.length > ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxArgumentsPerNode)
      throw new Error('resource limit');
    if (depth > ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxNestingDepth)
      throw new Error('resource limit');
    for (const raw of args) {
      if (++nodes > ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxNodesPerInventory || !plain(raw))
        throw new Error('resource limit');
      const name = boundedString(
        raw.name,
        ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxArgumentNameLength,
        true,
      );
      const kind = boundedString(
        raw.kind,
        ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxArgumentNameLength,
        true,
      );
      addChars(name.length + kind.length);
      const branches = raw.branches;
      if (branches === undefined) continue;
      dense(branches);
      if (branches.length > ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxBranchesPerArgument)
        throw new Error('resource limit');
      if (!['plural', 'select', 'selectordinal'].includes(kind) && branches.length)
        throw new Error('invalid input');
      const ownerPath = [...path, `${kind}:${name}`];
      const owner =
        kind === 'plural' || kind === 'selectordinal'
          ? JSON.stringify([...pluralOwners, name])
          : '';
      for (const rawBranch of branches) {
        if (++nodes > ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxNodesPerInventory || !plain(rawBranch))
          throw new Error('resource limit');
        const selector = boundedString(
          rawBranch.selector,
          ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxSelectorLength,
          true,
        );
        addChars(selector.length);
        let offsets: number[] = [];
        if (rawBranch.numberOffsets !== undefined) {
          dense(rawBranch.numberOffsets);
          if (
            rawBranch.numberOffsets.length >
            ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxNumberTokensPerBranch
          )
            throw new Error('resource limit');
          offsets = rawBranch.numberOffsets
            .map((offset) => {
              if (!Number.isSafeInteger(offset) || (offset as number) < 0)
                throw new Error('invalid input');
              return offset as number;
            })
            .sort((a, b) => a - b);
        }
        if (kind === 'plural' || kind === 'selectordinal') {
          const key = JSON.stringify([ownerPath, selector]);
          if (out.has(key)) ambiguous.add(owner);
          else out.set(key, { owner, path: ownerPath, selector, offsets });
        } else if ((rawBranch.numberOffsets?.length ?? 0) > 0) throw new Error('invalid input');
        const nextPath = [...ownerPath, `${selector}`];
        walk(
          rawBranch.arguments,
          nextPath,
          kind === 'plural' || kind === 'selectordinal' ? [...pluralOwners, name] : pluralOwners,
          depth + 1,
        );
      }
    }
  };
  if (observation.status === 'parsed') walk(observation.arguments ?? [], [], [], 0);
  else if (observation.arguments !== undefined) throw new Error('invalid input');
  if (!['parsed', 'unavailable', 'unsupported'].includes(observation.status))
    throw new Error('invalid input');
  return { branches: out, ambiguous };
}

/** Internal, offline comparison over bounded parser observations; accepts no raw translations. */
export function compareIcuBranchNumberSignScope(
  input: IcuBranchNumberSignScopeInput,
): IcuBranchNumberSignScopeResult {
  if (
    !plain(input) ||
    !plain(input.source) ||
    !plain(input.target) ||
    input.source.id !== input.target.id
  )
    throw new Error('invalid input');
  const source = collect(input.source);
  const target = collect(input.target);
  const diagnostics: IcuBranchNumberSignScopeDiagnostic[] = [];
  const base = {
    messageId: input.source.id,
    sourceLocation: input.source.location,
    targetLocation: input.target.location,
  };
  let inconclusive = false;
  if (input.source.status !== 'parsed' || input.target.status !== 'parsed') {
    const unavailable =
      input.source.status === 'unavailable' || input.target.status === 'unavailable';
    return {
      validatorVersion: ICU_BRANCH_NUMBER_SIGN_SCOPE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [{ ...base, code: unavailable ? 'syntax-unavailable' : 'unsupported-syntax' }],
    };
  }
  const owners = new Set(
    [...source.branches.values(), ...target.branches.values()].map(({ owner }) => owner),
  );
  for (const owner of owners) {
    const left = [...source.branches].filter(([, branch]) => branch.owner === owner);
    const right = [...target.branches].filter(([, branch]) => branch.owner === owner);
    const labels = new Set([...left.map(([key]) => key), ...right.map(([key]) => key)]);
    const paired = [...labels].filter(
      (key) =>
        left.some(([candidate]) => candidate === key) &&
        right.some(([candidate]) => candidate === key),
    );
    const ownerPath = left[0]?.[1].path ?? right[0]?.[1].path ?? [];
    const ownerAmbiguous = source.ambiguous.has(owner) || target.ambiguous.has(owner);
    if (ownerAmbiguous || paired.length !== labels.size || left.length !== right.length) {
      inconclusive = true;
      diagnostics.push({
        ...base,
        code: 'uncertain-comparison',
        selectorPath: ownerPath,
        reason: ownerAmbiguous ? 'ambiguous-branch-identity' : 'unmatched-branch-structure',
      });
    }
    const leftTotal = left
      .filter(([key]) => paired.includes(key))
      .reduce((sum, [, b]) => sum + b.offsets.length, 0);
    const rightTotal = right
      .filter(([key]) => paired.includes(key))
      .reduce((sum, [, b]) => sum + b.offsets.length, 0);
    if (leftTotal !== rightTotal) {
      inconclusive = true;
      diagnostics.push({
        ...base,
        code: 'uncertain-comparison',
        selectorPath: ownerPath,
        reason: 'plural-owner-total-changed',
      });
      continue;
    }
    if (ownerAmbiguous) continue;
    for (const branchKey of paired) {
      const a = left.find(([key]) => key === branchKey)?.[1];
      const b = right.find(([key]) => key === branchKey)?.[1];
      if (!a || !b || a.offsets.length === b.offsets.length) continue;
      diagnostics.push({
        ...base,
        code: 'branch-count-mismatch',
        selectorPath: a.path,
        selector: a.selector,
        sourceCount: a.offsets.length,
        targetCount: b.offsets.length,
        sourceOffsets: a.offsets,
        targetOffsets: b.offsets,
      });
    }
  }
  diagnostics.sort((a, b) =>
    cmp(
      JSON.stringify([a.selectorPath ?? [], a.selector ?? '', a.code]),
      JSON.stringify([b.selectorPath ?? [], b.selector ?? '', b.code]),
    ),
  );
  if (diagnostics.length > ICU_BRANCH_NUMBER_SIGN_SCOPE_LIMITS.maxDiagnostics)
    throw new Error('resource limit');
  return {
    validatorVersion: ICU_BRANCH_NUMBER_SIGN_SCOPE_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}

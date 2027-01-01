/** Bounded offline comparison of exclusive scalar enum and const oneOf branches. */
export const MODEL_EXCLUSIVE_ENUM_BRANCHES_VERSION = '1.0.0';

export type ModelExclusiveEnumBranchDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'excluded-by-overlap';
      readonly baseMatchCount: number;
      readonly headMatchCount: number;
      readonly baseBranches: readonly number[];
      readonly headBranches: readonly number[];
      readonly basePointers: readonly string[];
      readonly headPointers: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'removed';
      readonly baseMatchCount: number;
      readonly headMatchCount: 0;
      readonly baseBranches: readonly number[];
      readonly headBranches: readonly [];
      readonly basePointers: readonly string[];
      readonly headPointers: readonly [];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'newly-admitted';
      readonly baseMatchCount: number;
      readonly headMatchCount: 1;
      readonly baseBranches: readonly number[];
      readonly headBranches: readonly [number];
      readonly basePointers: readonly string[];
      readonly headPointers: readonly [string];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelExclusiveEnumBranchesResult {
  readonly validatorVersion: typeof MODEL_EXCLUSIVE_ENUM_BRANCHES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly coverage: 'finite-scalar-subset';
  readonly diagnostics: readonly ModelExclusiveEnumBranchDiagnostic[];
}

interface LiteralMatches {
  readonly branches: number[];
  readonly pointers: string[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const MAX_BRANCHES = 128;
const MAX_LITERALS_PER_BRANCH = 256;
const MAX_TOTAL_LITERALS = 1_000;
const SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null']);
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function withinLimits(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!record(node) && !Array.isArray(node)) || active.has(node)) return false;
    active.add(node);
    const array = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    )
      return false;
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH) return false;
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length)) ||
        !visit(descriptor.value, depth + 1)
      )
        return false;
    }
    active.delete(node);
    return true;
  }
  try {
    return visit(value, 0);
  } catch {
    return false;
  }
}

function valueMatchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      return false;
  }
}

function encodeScalar(value: unknown): string | null {
  if (value === null) return 'null:null';
  if (typeof value === 'boolean') return value ? 'boolean:true' : 'boolean:false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return `number:${value === 0 ? 0 : value}`;
  }
  if (typeof value === 'string') return `string:${JSON.stringify(value)}`;
  return null;
}

function parseSchema(value: unknown): Map<string, LiteralMatches> | null {
  if (
    !withinLimits(value) ||
    !record(value) ||
    !onlyKeys(value, ['oneOf']) ||
    !Array.isArray(value.oneOf) ||
    value.oneOf.length < 1 ||
    value.oneOf.length > MAX_BRANCHES
  )
    return null;

  const matches = new Map<string, LiteralMatches>();
  let totalLiterals = 0;

  for (let branchIndex = 0; branchIndex < value.oneOf.length; branchIndex++) {
    const branch = value.oneOf[branchIndex];
    if (!record(branch) || typeof branch.type !== 'string' || !SCALAR_TYPES.has(branch.type))
      return null;

    const hasEnum = Object.hasOwn(branch, 'enum');
    const hasConst = Object.hasOwn(branch, 'const');
    if (hasEnum === hasConst) return null;

    const allowedKeys = hasEnum ? ['type', 'enum'] : ['type', 'const'];
    if (!onlyKeys(branch, allowedKeys)) return null;

    const seenInBranch = new Set<string>();
    const recordLiteral = (literal: unknown, pointer: string): boolean => {
      if (!valueMatchesType(literal, branch.type as string)) return false;
      const key = encodeScalar(literal);
      if (key === null) return false;
      if (++totalLiterals > MAX_TOTAL_LITERALS) return false;
      if (seenInBranch.has(key)) return true;
      seenInBranch.add(key);
      let entry = matches.get(key);
      if (!entry) {
        entry = { branches: [], pointers: [] };
        matches.set(key, entry);
      }
      entry.branches.push(branchIndex);
      entry.pointers.push(pointer);
      return true;
    };

    if (hasConst) {
      if (!recordLiteral(branch.const, `/oneOf/${branchIndex}/const`)) return null;
    } else {
      if (
        !Array.isArray(branch.enum) ||
        branch.enum.length < 1 ||
        branch.enum.length > MAX_LITERALS_PER_BRANCH
      )
        return null;
      for (let itemIndex = 0; itemIndex < branch.enum.length; itemIndex++) {
        if (!recordLiteral(branch.enum[itemIndex], `/oneOf/${branchIndex}/enum/${itemIndex}`))
          return null;
      }
    }
  }

  return matches;
}

function inconclusive(): ModelExclusiveEnumBranchesResult {
  return {
    validatorVersion: MODEL_EXCLUSIVE_ENUM_BRANCHES_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    coverage: 'finite-scalar-subset',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/**
 * Compares two normalized scalar `oneOf` output schemas and reports literal
 * match-count transitions without returning sample model responses.
 */
export function compareModelExclusiveEnumBranches(
  base: unknown,
  head: unknown,
): ModelExclusiveEnumBranchesResult {
  const baseMatches = parseSchema(base);
  const headMatches = parseSchema(head);
  if (!baseMatches || !headMatches) return inconclusive();

  const keys = [...new Set([...baseMatches.keys(), ...headMatches.keys()])].sort(compareStrings);
  const diagnostics: ModelExclusiveEnumBranchDiagnostic[] = [];

  for (const key of keys) {
    const before = baseMatches.get(key);
    const after = headMatches.get(key);
    const baseMatchCount = before?.branches.length ?? 0;
    const headMatchCount = after?.branches.length ?? 0;

    if (baseMatchCount === 1 && headMatchCount > 1 && before && after) {
      diagnostics.push({
        code: 'excluded-by-overlap',
        baseMatchCount,
        headMatchCount,
        baseBranches: [...before.branches],
        headBranches: [...after.branches],
        basePointers: [...before.pointers],
        headPointers: [...after.pointers],
        evidenceLevel: 'model_inferred',
      });
    } else if (baseMatchCount === 1 && headMatchCount === 0 && before) {
      diagnostics.push({
        code: 'removed',
        baseMatchCount,
        headMatchCount: 0,
        baseBranches: [...before.branches],
        headBranches: [],
        basePointers: [...before.pointers],
        headPointers: [],
        evidenceLevel: 'model_inferred',
      });
    } else if (baseMatchCount !== 1 && headMatchCount === 1 && after) {
      diagnostics.push({
        code: 'newly-admitted',
        baseMatchCount,
        headMatchCount: 1,
        baseBranches: before ? [...before.branches] : [],
        headBranches: [after.branches[0]!],
        basePointers: before ? [...before.pointers] : [],
        headPointers: [after.pointers[0]!],
        evidenceLevel: 'model_inferred',
      });
    }
  }

  return {
    validatorVersion: MODEL_EXCLUSIVE_ENUM_BRANCHES_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    coverage: 'finite-scalar-subset',
    diagnostics,
  };
}

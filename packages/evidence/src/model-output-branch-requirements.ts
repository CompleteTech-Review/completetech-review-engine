/** Bounded offline comparison of normalized ModelGuard branch requirements. */
export const MODEL_OUTPUT_BRANCH_REQUIREMENTS_VERSION = '1.0.0';

export type ModelOutputBranchRequirementDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'lost-consumer-requiredness';
      readonly branchId: string;
      readonly discriminatorPath: readonly string[];
      readonly discriminatorValue: string;
      readonly consumerPath: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputBranchRequirementsResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_BRANCH_REQUIREMENTS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputBranchRequirementDiagnostic[];
}

interface Branch {
  readonly id: string;
  readonly value: string;
  readonly required: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
}
interface Contract {
  readonly discriminatorPath: readonly string[];
  readonly unconditionalRequired: ReadonlySet<string>;
  readonly branches: ReadonlyMap<string, Branch>;
  readonly values: ReadonlyMap<string, string>;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const encodePath = (path: readonly string[]) => JSON.stringify(path);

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
function parsePath(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const path: string[] = [];
  for (const segment of value) {
    if (typeof segment !== 'string' || !NAME.test(segment)) return null;
    path.push(segment);
  }
  return path;
}
function parsePaths(value: unknown): ReadonlySet<string> | null {
  if (!Array.isArray(value)) return null;
  const paths = new Set<string>();
  for (const candidate of value) {
    const path = parsePath(candidate);
    if (!path) return null;
    const encoded = encodePath(path);
    if (paths.has(encoded)) return null;
    paths.add(encoded);
  }
  return paths;
}
function parseContract(value: unknown): Contract | null {
  if (
    !record(value) ||
    !onlyKeys(value, ['discriminatorPath', 'unconditionalRequiredPaths', 'branches'])
  )
    return null;
  const discriminatorPath = parsePath(value.discriminatorPath);
  const unconditionalRequired = parsePaths(value.unconditionalRequiredPaths);
  if (!discriminatorPath || !unconditionalRequired || !Array.isArray(value.branches)) return null;
  const branches = new Map<string, Branch>();
  const values = new Map<string, string>();
  for (const candidate of value.branches) {
    if (
      !record(candidate) ||
      !onlyKeys(candidate, ['id', 'discriminatorValue', 'requiredPaths', 'declaredPaths']) ||
      typeof candidate.id !== 'string' ||
      !NAME.test(candidate.id) ||
      typeof candidate.discriminatorValue !== 'string' ||
      !NAME.test(candidate.discriminatorValue)
    )
      return null;
    const required = parsePaths(candidate.requiredPaths);
    const declared = parsePaths(candidate.declaredPaths);
    if (
      !required ||
      !declared ||
      [...required].some((path) => !declared.has(path)) ||
      branches.has(candidate.id) ||
      values.has(candidate.discriminatorValue)
    )
      return null;
    branches.set(candidate.id, {
      id: candidate.id,
      value: candidate.discriminatorValue,
      required,
      declared,
    });
    values.set(candidate.discriminatorValue, candidate.id);
  }
  return { discriminatorPath, unconditionalRequired, branches, values };
}
function required(contract: Contract, branch: Branch, path: readonly string[]): boolean {
  const all = new Set([...contract.unconditionalRequired, ...branch.required]);
  const declared = new Set([...contract.unconditionalRequired, ...branch.declared]);
  if (!declared.has(encodePath(path))) return false;
  for (let index = 1; index <= path.length; index++) {
    if (!all.has(encodePath(path.slice(0, index)))) return false;
  }
  return true;
}
function inconclusive(): ModelOutputBranchRequirementsResult {
  return {
    validatorVersion: MODEL_OUTPUT_BRANCH_REQUIREMENTS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}
function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const result = compareStrings(a[i]!, b[i]!);
    if (result) return result;
  }
  return a.length - b.length;
}

/** Compares consumer requiredness for explicitly identified, retained discriminator branches. */
export function compareModelOutputBranchRequirements(
  before: unknown,
  after: unknown,
  consumerPaths: readonly (readonly string[])[],
  selectedBranchValues?: readonly string[],
): ModelOutputBranchRequirementsResult {
  if (
    !withinLimits(before) ||
    !withinLimits(after) ||
    !withinLimits(consumerPaths) ||
    (selectedBranchValues !== undefined && !withinLimits(selectedBranchValues))
  )
    return inconclusive();
  const oldContract = parseContract(before);
  const newContract = parseContract(after);
  if (
    !oldContract ||
    !newContract ||
    encodePath(oldContract.discriminatorPath) !== encodePath(newContract.discriminatorPath)
  )
    return inconclusive();
  const consumers = new Map<string, readonly string[]>();
  for (const value of consumerPaths) {
    const path = parsePath(value);
    if (!path || consumers.has(encodePath(path))) return inconclusive();
    consumers.set(encodePath(path), path);
  }
  const values = selectedBranchValues ?? [...oldContract.values.keys()];
  const seenValues = new Set<string>();
  for (const value of values) {
    if (
      typeof value !== 'string' ||
      !NAME.test(value) ||
      seenValues.has(value) ||
      !oldContract.values.has(value) ||
      !newContract.values.has(value)
    )
      return inconclusive();
    seenValues.add(value);
  }
  const diagnostics: ModelOutputBranchRequirementDiagnostic[] = [];
  for (const value of [...seenValues].sort(compareStrings)) {
    const oldId = oldContract.values.get(value)!;
    const newId = newContract.values.get(value)!;
    if (oldId !== newId) return inconclusive();
    const oldBranch = oldContract.branches.get(oldId)!;
    const newBranch = newContract.branches.get(newId)!;
    for (const path of consumers.values()) {
      if (required(oldContract, oldBranch, path) && !required(newContract, newBranch, path)) {
        diagnostics.push({
          code: 'lost-consumer-requiredness',
          branchId: oldId,
          discriminatorPath: oldContract.discriminatorPath,
          discriminatorValue: value,
          consumerPath: path,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive') return b.code === 'inconclusive' ? 0 : -1;
    if (b.code === 'inconclusive') return 1;
    return (
      compareStrings(a.discriminatorValue, b.discriminatorValue) ||
      compareStrings(a.branchId, b.branchId) ||
      comparePaths(a.consumerPath, b.consumerPath)
    );
  });
  return {
    validatorVersion: MODEL_OUTPUT_BRANCH_REQUIREMENTS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

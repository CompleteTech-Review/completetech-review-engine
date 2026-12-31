/** Bounded offline comparison of retained ModelGuard branch consumer types. */
export const MODEL_OUTPUT_BRANCH_TYPE_DRIFT_VERSION = '1.0.0';

export type ModelOutputBranchTypeDriftDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-admitted-incompatible-type';
      readonly branchId: string;
      readonly discriminatorPath: readonly string[];
      readonly discriminatorValue: string;
      readonly consumerPath: readonly string[];
      readonly type: ScalarType;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputBranchTypeDriftResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_BRANCH_TYPE_DRIFT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputBranchTypeDriftDiagnostic[];
}

type ScalarType = 'string' | 'number' | 'integer' | 'boolean';
type DeclaredType = ScalarType | 'null';
interface Branch {
  readonly id: string;
  readonly requiredPaths: ReadonlySet<string>;
  readonly declared: ReadonlyMap<string, ReadonlySet<ScalarType>>;
}
interface Contract {
  readonly discriminatorPath: readonly string[];
  readonly unconditionalRequiredPaths: ReadonlySet<string>;
  readonly branchesByValue: ReadonlyMap<string, Branch>;
}
interface Consumer {
  readonly path: readonly string[];
  readonly accepted: ReadonlySet<ScalarType>;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const SCALAR_TYPES: readonly ScalarType[] = ['boolean', 'integer', 'number', 'string'];
const DECLARED_TYPES: readonly DeclaredType[] = [...SCALAR_TYPES, 'null'];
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
    if (!path || paths.has(encodePath(path))) return null;
    paths.add(encodePath(path));
  }
  return paths;
}
function parseTypes(value: unknown): ReadonlySet<ScalarType> | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const types = new Set<ScalarType>();
  const seen = new Set<string>();
  let hasNonNull = false;
  for (const candidate of value) {
    if (typeof candidate !== 'string' || !(DECLARED_TYPES as readonly string[]).includes(candidate))
      return null;
    if (seen.has(candidate)) return null;
    seen.add(candidate);
    if (candidate !== 'null') {
      types.add(candidate as ScalarType);
      hasNonNull = true;
    }
  }
  return hasNonNull ? types : null;
}
function parseContract(value: unknown): Contract | null {
  if (
    !record(value) ||
    !onlyKeys(value, ['discriminatorPath', 'unconditionalRequiredPaths', 'branches'])
  )
    return null;
  const discriminatorPath = parsePath(value.discriminatorPath);
  const unconditionalRequiredPaths = parsePaths(value.unconditionalRequiredPaths);
  if (!discriminatorPath || !unconditionalRequiredPaths || !Array.isArray(value.branches))
    return null;
  const branchesByValue = new Map<string, Branch>();
  const ids = new Set<string>();
  for (const candidate of value.branches) {
    if (
      !record(candidate) ||
      !onlyKeys(candidate, ['id', 'discriminatorValue', 'requiredPaths', 'declaredTypes']) ||
      typeof candidate.id !== 'string' ||
      !NAME.test(candidate.id) ||
      typeof candidate.discriminatorValue !== 'string' ||
      !NAME.test(candidate.discriminatorValue) ||
      ids.has(candidate.id) ||
      branchesByValue.has(candidate.discriminatorValue) ||
      !Array.isArray(candidate.declaredTypes)
    )
      return null;
    const requiredPaths = parsePaths(candidate.requiredPaths);
    if (!requiredPaths) return null;
    const declared = new Map<string, ReadonlySet<ScalarType>>();
    for (const declaration of candidate.declaredTypes) {
      if (!record(declaration) || !onlyKeys(declaration, ['path', 'types'])) return null;
      const path = parsePath(declaration.path);
      const types = parseTypes(declaration.types);
      if (!path || !types || declared.has(encodePath(path))) return null;
      declared.set(encodePath(path), types);
    }
    ids.add(candidate.id);
    branchesByValue.set(candidate.discriminatorValue, {
      id: candidate.id,
      requiredPaths,
      declared,
    });
  }
  return { discriminatorPath, unconditionalRequiredPaths, branchesByValue };
}
function isRequired(contract: Contract, branch: Branch, path: readonly string[]): boolean {
  for (let index = 1; index <= path.length; index++) {
    const key = encodePath(path.slice(0, index));
    if (!contract.unconditionalRequiredPaths.has(key) && !branch.requiredPaths.has(key))
      return false;
  }
  return true;
}
function accepts(accepted: ReadonlySet<ScalarType>, actual: ScalarType): boolean {
  return accepted.has(actual) || (actual === 'integer' && accepted.has('number'));
}
function inconclusive(): ModelOutputBranchTypeDriftResult {
  return {
    validatorVersion: MODEL_OUTPUT_BRANCH_TYPE_DRIFT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}
function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const order = compareStrings(a[index]!, b[index]!);
    if (order) return order;
  }
  return a.length - b.length;
}

/** Reports newly admitted incompatible scalar types on required retained consumer paths per branch. */
export function compareModelOutputBranchTypeDrift(
  before: unknown,
  after: unknown,
  consumers: readonly {
    readonly path: readonly string[];
    readonly acceptedTypes: readonly ScalarType[];
  }[],
  selectedBranchValues?: readonly string[],
): ModelOutputBranchTypeDriftResult {
  if (
    !withinLimits(before) ||
    !withinLimits(after) ||
    !withinLimits(consumers) ||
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
  const parsedConsumers = new Map<string, Consumer>();
  for (const candidate of consumers) {
    if (!record(candidate) || !onlyKeys(candidate, ['path', 'acceptedTypes']))
      return inconclusive();
    const path = parsePath(candidate.path);
    const accepted = parseTypes(candidate.acceptedTypes);
    if (!path || !accepted || parsedConsumers.has(encodePath(path))) return inconclusive();
    parsedConsumers.set(encodePath(path), { path, accepted });
  }
  const values = selectedBranchValues ?? [...oldContract.branchesByValue.keys()];
  const seen = new Set<string>();
  for (const value of values) {
    if (
      typeof value !== 'string' ||
      !NAME.test(value) ||
      seen.has(value) ||
      !oldContract.branchesByValue.has(value) ||
      !newContract.branchesByValue.has(value)
    )
      return inconclusive();
    seen.add(value);
  }
  const diagnostics: ModelOutputBranchTypeDriftDiagnostic[] = [];
  for (const value of [...seen].sort(compareStrings)) {
    const oldBranch = oldContract.branchesByValue.get(value)!;
    const newBranch = newContract.branchesByValue.get(value)!;
    if (oldBranch.id !== newBranch.id) return inconclusive();
    for (const consumer of parsedConsumers.values()) {
      const oldRequired = isRequired(oldContract, oldBranch, consumer.path);
      const newRequired = isRequired(newContract, newBranch, consumer.path);
      if (!oldRequired && !newRequired) continue;
      const pathKey = encodePath(consumer.path);
      const oldTypes = oldBranch.declared.get(pathKey);
      const newTypes = newBranch.declared.get(pathKey);
      if (!oldTypes || !newTypes) return inconclusive();
      if (!oldRequired || !newRequired) continue;
      for (const type of newTypes) {
        if (!oldTypes.has(type) && !accepts(consumer.accepted, type)) {
          diagnostics.push({
            code: 'newly-admitted-incompatible-type',
            branchId: oldBranch.id,
            discriminatorPath: oldContract.discriminatorPath,
            discriminatorValue: value,
            consumerPath: consumer.path,
            type,
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive') return b.code === 'inconclusive' ? 0 : -1;
    if (b.code === 'inconclusive') return 1;
    return (
      compareStrings(a.discriminatorValue, b.discriminatorValue) ||
      compareStrings(a.branchId, b.branchId) ||
      comparePaths(a.consumerPath, b.consumerPath) ||
      compareStrings(a.type, b.type)
    );
  });
  return {
    validatorVersion: MODEL_OUTPUT_BRANCH_TYPE_DRIFT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

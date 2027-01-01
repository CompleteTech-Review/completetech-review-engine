/** Bounded offline detection of newly impossible required-null branch constraints. */
export const MODEL_BRANCH_REQUIRED_NULL_CONFLICT_VERSION = '1.0.0';

export type ModelBranchRequiredNullConflictDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'parent-excludes-null' | 'parent-requires-null';
      readonly branchTag: string;
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelBranchRequiredNullConflictResult {
  readonly validatorVersion: typeof MODEL_BRANCH_REQUIRED_NULL_CONFLICT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelBranchRequiredNullConflictDiagnostic[];
}

type BaseType = 'string' | 'number' | 'integer' | 'boolean' | 'null';
interface FieldType {
  readonly base: Exclude<BaseType, 'null'> | null;
  readonly nullable: boolean;
}
interface Branch {
  readonly tag: string;
  readonly required: ReadonlySet<string>;
  readonly fields: ReadonlyMap<string, FieldType>;
}
interface Schema {
  readonly required: ReadonlySet<string>;
  readonly fields: ReadonlyMap<string, FieldType>;
  readonly branches: ReadonlyMap<string, Branch>;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TYPES: readonly BaseType[] = ['string', 'number', 'integer', 'boolean', 'null'];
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
function parseRequired(
  value: unknown,
  fields: ReadonlyMap<string, FieldType>,
): ReadonlySet<string> | null {
  if (value === undefined) return new Set();
  if (!Array.isArray(value)) return null;
  const required = new Set<string>();
  for (const name of value) {
    if (typeof name !== 'string' || !NAME.test(name) || !fields.has(name) || required.has(name))
      return null;
    required.add(name);
  }
  return required;
}
function parseField(value: unknown): FieldType | null {
  if (!record(value) || !onlyKeys(value, ['type'])) return null;
  let types: unknown[];
  if (typeof value.type === 'string') types = [value.type];
  else if (Array.isArray(value.type) && value.type.length === 2) types = value.type;
  else return null;
  if (types.some((type) => typeof type !== 'string' || !TYPES.includes(type as BaseType)))
    return null;
  const unique = new Set(types);
  if (unique.size !== types.length || types.length > 2) return null;
  const nonNull = types.filter((type) => type !== 'null') as Exclude<BaseType, 'null'>[];
  if (nonNull.length > 1) return null;
  if (types.length === 2 && (nonNull.length !== 1 || !unique.has('null'))) return null;
  return { base: nonNull[0] ?? null, nullable: unique.has('null') };
}
function parseFields(value: unknown, allowConst: boolean): ReadonlyMap<string, FieldType> | null {
  if (!record(value)) return null;
  const fields = new Map<string, FieldType>();
  for (const name of Object.keys(value).sort(compareStrings)) {
    if (!NAME.test(name)) return null;
    const candidate = value[name];
    if (allowConst && record(candidate) && Object.hasOwn(candidate, 'const')) {
      if (
        !onlyKeys(candidate, ['type', 'const']) ||
        candidate.type !== 'string' ||
        typeof candidate.const !== 'string' ||
        !NAME.test(candidate.const)
      )
        return null;
      fields.set(name, { base: 'string', nullable: false });
      continue;
    }
    const field = parseField(candidate);
    if (!field) return null;
    fields.set(name, field);
  }
  return fields;
}
function parseBranch(value: unknown): Branch | null {
  if (
    !record(value) ||
    !onlyKeys(value, ['type', 'properties', 'required']) ||
    value.type !== 'object'
  )
    return null;
  const fields = parseFields(value.properties, true);
  if (!fields) return null;
  const required = parseRequired(value.required, fields);
  if (!required) return null;
  const tags = [...fields].filter(([name]) => {
    const field = (value.properties as Record<string, unknown>)[name];
    return record(field) && Object.hasOwn(field, 'const');
  });
  if (tags.length !== 1 || !required.has(tags[0]![0])) return null;
  const rawTag = (value.properties as Record<string, Record<string, unknown>>)[tags[0]![0]]!.const;
  return { tag: rawTag as string, required, fields };
}
function parseSchema(value: unknown): Schema | null {
  if (
    !record(value) ||
    !onlyKeys(value, ['type', 'properties', 'required', 'oneOf']) ||
    value.type !== 'object' ||
    !Array.isArray(value.oneOf) ||
    value.oneOf.length < 1
  )
    return null;
  const fields = parseFields(value.properties, false);
  if (!fields) return null;
  const required = parseRequired(value.required, fields);
  if (!required) return null;
  const branches = new Map<string, Branch>();
  for (const candidate of value.oneOf) {
    const branch = parseBranch(candidate);
    if (!branch || branches.has(branch.tag)) return null;
    branches.set(branch.tag, branch);
  }
  return { required, fields, branches };
}
function inconclusive(): ModelBranchRequiredNullConflictResult {
  return {
    validatorVersion: MODEL_BRANCH_REQUIRED_NULL_CONFLICT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}
function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const result = compareStrings(a[index]!, b[index]!);
    if (result) return result;
  }
  return a.length - b.length;
}
function impossible(parent: FieldType, branch: FieldType): boolean {
  return parent.base === null
    ? branch.base !== null && !branch.nullable
    : branch.base === null && !parent.nullable;
}

/** Reports only newly impossible required fields in branches matched by their unique tag. */
export function compareModelBranchRequiredNullConflicts(
  before: unknown,
  after: unknown,
): ModelBranchRequiredNullConflictResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldSchema = parseSchema(before);
  const newSchema = parseSchema(after);
  if (!oldSchema || !newSchema || oldSchema.branches.size !== newSchema.branches.size)
    return inconclusive();
  for (const tag of oldSchema.branches.keys())
    if (!newSchema.branches.has(tag)) return inconclusive();
  const diagnostics: ModelBranchRequiredNullConflictDiagnostic[] = [];
  for (const tag of [...newSchema.branches.keys()].sort(compareStrings)) {
    const oldBranch = oldSchema.branches.get(tag)!;
    const newBranch = newSchema.branches.get(tag)!;
    for (const [name, newConstraint] of newBranch.fields) {
      if (!newBranch.required.has(name) && !newSchema.required.has(name)) continue;
      const newParent = newSchema.fields.get(name);
      const oldParent = oldSchema.fields.get(name);
      const oldConstraint = oldBranch.fields.get(name);
      if (!newParent || !oldParent || !oldConstraint) continue;
      if (
        newParent.base !== oldParent.base ||
        !impossible(newParent, newConstraint) ||
        ((oldBranch.required.has(name) || oldSchema.required.has(name)) &&
          impossible(oldParent, oldConstraint))
      )
        continue;
      diagnostics.push({
        code: newParent.base === null ? 'parent-requires-null' : 'parent-excludes-null',
        branchTag: tag,
        path: [name],
        evidenceLevel: 'model_inferred',
      });
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive') return b.code === 'inconclusive' ? 0 : -1;
    if (b.code === 'inconclusive') return 1;
    return (
      compareStrings(a.branchTag, b.branchTag) ||
      comparePaths(a.path, b.path) ||
      compareStrings(a.code, b.code)
    );
  });
  return {
    validatorVersion: MODEL_BRANCH_REQUIRED_NULL_CONFLICT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

/** Bounded offline comparison of finite discriminator/dependent output pairs. */
export const MODEL_OUTPUT_DEPENDENT_ENUM_VERSION = '1.0.0';

export type ModelOutputDependentEnumDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-admitted-pair';
      readonly discriminator: string;
      readonly discriminatorValue: string | number | boolean | null;
      readonly dependentProperty: string;
      readonly dependentValue: string | number | boolean | null;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputDependentEnumResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_DEPENDENT_ENUM_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputDependentEnumDiagnostic[];
}

type Scalar = string | number | boolean | null;
interface Field {
  readonly type: string;
  readonly values: readonly Scalar[];
}
interface Clause {
  readonly discriminator: string;
  readonly value: Scalar;
  readonly dependent: string;
  readonly values: readonly Scalar[];
}
interface Contract {
  readonly fields: ReadonlyMap<string, Field>;
  readonly clauses: readonly Clause[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_PAIR_COMPARISONS = 20_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}
function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function same(a: Scalar, b: Scalar): boolean {
  return typeof a === typeof b && a === b;
}
function scalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}
function scalarMatchesType(value: Scalar, type: string): boolean {
  if (type === 'string') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number';
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'null') return value === null;
  return false;
}
function bounded(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!isRecord(node) && !Array.isArray(node)) || active.has(node)) return false;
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

function parse(value: unknown): Contract | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['type', 'properties', 'required', 'allOf']) ||
    value.type !== 'object' ||
    !isRecord(value.properties) ||
    !Array.isArray(value.required)
  )
    return null;
  const fields = new Map<string, Field>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const schema = value.properties[name];
    if (
      !isRecord(schema) ||
      !hasOnlyKeys(schema, ['type', 'enum']) ||
      typeof schema.type !== 'string' ||
      !Array.isArray(schema.enum) ||
      schema.enum.length === 0 ||
      !schema.enum.every((item) => scalar(item) && scalarMatchesType(item, schema.type as string))
    )
      return null;
    const values: Scalar[] = [];
    for (const item of schema.enum) {
      if (values.some((existing) => same(existing, item))) return null;
      values.push(item);
    }
    fields.set(name, { type: schema.type, values });
  }
  const required = new Set<string>();
  for (const name of value.required) {
    if (typeof name !== 'string' || !fields.has(name) || required.has(name)) return null;
    required.add(name);
  }
  // The supported contract has required scalar enum fields only.
  if (required.size !== fields.size) return null;
  const clauses: Clause[] = [];
  if (value.allOf !== undefined) {
    if (!Array.isArray(value.allOf)) return null;
    for (const clause of value.allOf) {
      if (
        !isRecord(clause) ||
        !hasOnlyKeys(clause, ['if', 'then']) ||
        !isRecord(clause.if) ||
        !isRecord(clause.then) ||
        !hasOnlyKeys(clause.if, ['properties', 'required']) ||
        !hasOnlyKeys(clause.then, ['properties']) ||
        !isRecord(clause.if.properties) ||
        !isRecord(clause.then.properties) ||
        Object.keys(clause.if.properties).length !== 1 ||
        Object.keys(clause.then.properties).length !== 1 ||
        !Array.isArray(clause.if.required) ||
        clause.if.required.length !== 1
      )
        return null;
      const discriminator = Object.keys(clause.if.properties)[0]!;
      const dependent = Object.keys(clause.then.properties)[0]!;
      const condition = clause.if.properties[discriminator];
      const restriction = clause.then.properties[dependent];
      if (
        !PROPERTY_NAME_PATTERN.test(discriminator) ||
        !PROPERTY_NAME_PATTERN.test(dependent) ||
        discriminator === dependent ||
        !fields.has(discriminator) ||
        !fields.has(dependent) ||
        clause.if.required[0] !== discriminator ||
        !isRecord(condition) ||
        !hasOnlyKeys(condition, ['const']) ||
        !scalar(condition.const) ||
        !isRecord(restriction) ||
        !hasOnlyKeys(restriction, ['enum']) ||
        !Array.isArray(restriction.enum) ||
        restriction.enum.length === 0 ||
        !restriction.enum.every(scalar)
      )
        return null;
      clauses.push({ discriminator, value: condition.const, dependent, values: restriction.enum });
    }
  }
  return { fields, clauses };
}

function inconclusive(): ModelOutputDependentEnumResult {
  return {
    validatorVersion: MODEL_OUTPUT_DEPENDENT_ENUM_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}
function allows(
  contract: Contract,
  discriminator: string,
  d: Scalar,
  dependent: string,
  v: Scalar,
): boolean {
  const dField = contract.fields.get(discriminator)!;
  const vField = contract.fields.get(dependent)!;
  if (!dField.values.some((item) => same(item, d)) || !vField.values.some((item) => same(item, v)))
    return false;
  return contract.clauses.every(
    (clause) =>
      clause.discriminator !== discriminator ||
      !same(clause.value, d) ||
      clause.dependent !== dependent ||
      clause.values.some((item) => same(item, v)),
  );
}
function valueKey(value: Scalar): string {
  return `${typeof value}:${JSON.stringify(value)}`;
}

/** Reports newly admitted pairs for finite required fields and simple conditional enum clauses. */
export function compareModelOutputDependentEnum(
  before: unknown,
  after: unknown,
): ModelOutputDependentEnumResult {
  if (!bounded(before) || !bounded(after)) return inconclusive();
  const oldContract = parse(before);
  const newContract = parse(after);
  if (!oldContract || !newContract) return inconclusive();
  for (const [name, field] of oldContract.fields) {
    const next = newContract.fields.get(name);
    if (!next || field.type !== next.type) return inconclusive();
  }
  if (oldContract.fields.size !== newContract.fields.size) return inconclusive();
  const diagnostics: ModelOutputDependentEnumDiagnostic[] = [];
  const names = [...newContract.fields.keys()].sort(compareStrings);
  let comparisons = 0;
  for (const discriminator of names)
    for (const dependent of names) {
      if (discriminator === dependent) continue;
      const newD = newContract.fields.get(discriminator)!;
      const newV = newContract.fields.get(dependent)!;
      const dValues = [...newD.values].sort((a, b) => compareStrings(valueKey(a), valueKey(b)));
      const vValues = [...newV.values].sort((a, b) => compareStrings(valueKey(a), valueKey(b)));
      comparisons += dValues.length * vValues.length;
      if (comparisons > MAX_PAIR_COMPARISONS) return inconclusive();
      for (const d of dValues)
        for (const v of vValues) {
          if (
            !allows(oldContract, discriminator, d, dependent, v) &&
            allows(newContract, discriminator, d, dependent, v)
          ) {
            diagnostics.push({
              code: 'newly-admitted-pair',
              discriminator,
              discriminatorValue: d,
              dependentProperty: dependent,
              dependentValue: v,
              evidenceLevel: 'model_inferred',
            });
          }
        }
    }
  return {
    validatorVersion: MODEL_OUTPUT_DEPENDENT_ENUM_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

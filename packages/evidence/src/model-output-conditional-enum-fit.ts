/** Bounded offline comparison of ModelGuard conditional finite-enum fit. */
export const MODEL_OUTPUT_CONDITIONAL_ENUM_FIT_VERSION = '1.0.0';

type PrimitiveType = 'string' | 'number' | 'integer' | 'boolean' | 'null';
type JsonPrimitive = string | number | boolean | null;

export type ModelOutputConditionalEnumFitDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-impossible-required-value';
      readonly discriminatorPath: readonly string[];
      readonly discriminatorValue: JsonPrimitive;
      readonly targetPath: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputConditionalEnumFitResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_CONDITIONAL_ENUM_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputConditionalEnumFitDiagnostic[];
}

interface Property {
  readonly type: PrimitiveType;
  readonly values: ReadonlySet<string>;
}
interface Rule {
  readonly discriminator: string;
  readonly value: JsonPrimitive;
  readonly target: string;
  readonly allowed: ReadonlySet<string>;
}
interface Contract {
  readonly properties: ReadonlyMap<string, Property>;
  readonly required: ReadonlySet<string>;
  readonly rules: ReadonlyMap<string, Rule>;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TYPES: readonly PrimitiveType[] = ['string', 'number', 'integer', 'boolean', 'null'];
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const encode = (value: JsonPrimitive): string => JSON.stringify(value);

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
function bounded(value: unknown): boolean {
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
function matches(value: unknown, type: PrimitiveType): value is JsonPrimitive {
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
  }
}
function parseProperty(value: unknown): Property | null {
  if (
    !record(value) ||
    !onlyKeys(value, ['type', 'enum']) ||
    !TYPES.includes(value.type as PrimitiveType) ||
    !Array.isArray(value.enum) ||
    value.enum.length === 0
  )
    return null;
  const type = value.type as PrimitiveType;
  const values = new Set<string>();
  for (const item of value.enum) {
    if (!matches(item, type)) return null;
    const key = encode(item);
    if (values.has(key)) return null;
    values.add(key);
  }
  return { type, values };
}
function literal(condition: unknown): { readonly value: JsonPrimitive } | null {
  if (!record(condition) || !onlyKeys(condition, ['const', 'enum'])) return null;
  if (Object.hasOwn(condition, 'const') && Object.hasOwn(condition, 'enum')) return null;
  if (Object.hasOwn(condition, 'const')) {
    const value = condition.const;
    return value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
      ? { value }
      : null;
  }
  if (Array.isArray(condition.enum) && condition.enum.length === 1) {
    const value = condition.enum[0];
    return value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
      ? { value }
      : null;
  }
  return null;
}
function parseContract(value: unknown): Contract | null {
  if (
    !record(value) ||
    !onlyKeys(value, ['type', 'properties', 'required', 'allOf']) ||
    value.type !== 'object' ||
    !record(value.properties) ||
    !Array.isArray(value.required)
  )
    return null;
  const properties = new Map<string, Property>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!NAME.test(name)) return null;
    const property = parseProperty(value.properties[name]);
    if (!property) return null;
    properties.set(name, property);
  }
  const required = new Set<string>();
  for (const name of value.required) {
    if (typeof name !== 'string' || !properties.has(name) || required.has(name)) return null;
    required.add(name);
  }
  const rules = new Map<string, Rule>();
  const allOf = value.allOf === undefined ? [] : value.allOf;
  if (!Array.isArray(allOf)) return null;
  for (const item of allOf) {
    if (
      !record(item) ||
      !onlyKeys(item, ['if', 'then']) ||
      !record(item.if) ||
      !record(item.then) ||
      !onlyKeys(item.if, ['properties', 'required']) ||
      !record(item.if.properties) ||
      Object.keys(item.if.properties).length !== 1 ||
      !Array.isArray(item.if.required) ||
      item.if.required.length !== 1 ||
      !onlyKeys(item.then, ['properties']) ||
      !record(item.then.properties) ||
      Object.keys(item.then.properties).length !== 1
    )
      return null;
    const discriminator = Object.keys(item.if.properties)[0]!;
    const target = Object.keys(item.then.properties)[0]!;
    if (!NAME.test(discriminator) || !NAME.test(target) || item.if.required[0] !== discriminator)
      return null;
    const condition = item.if.properties[discriminator];
    const parsedLiteral = literal(condition);
    if (!parsedLiteral) return null;
    const value = parsedLiteral.value;
    const targetSchema = item.then.properties[target];
    if (
      !record(targetSchema) ||
      !onlyKeys(targetSchema, ['enum']) ||
      !Array.isArray(targetSchema.enum) ||
      targetSchema.enum.length === 0
    )
      return null;
    const targetProperty = properties.get(target);
    const discriminatorProperty = properties.get(discriminator);
    if (!targetProperty || !discriminatorProperty || !matches(value, discriminatorProperty.type))
      return null;
    const allowed = new Set<string>();
    for (const candidate of targetSchema.enum) {
      if (!matches(candidate, targetProperty.type)) return null;
      const key = encode(candidate);
      if (allowed.has(key)) return null;
      allowed.add(key);
    }
    const key = JSON.stringify([discriminator, encode(value)]);
    if (rules.has(key)) return null;
    rules.set(key, { discriminator, value, target, allowed });
  }
  return { properties, required, rules };
}
function inconclusive(): ModelOutputConditionalEnumFitResult {
  return {
    validatorVersion: MODEL_OUTPUT_CONDITIONAL_ENUM_FIT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}
function pathCompare(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const result = compareStrings(a[i]!, b[i]!);
    if (result) return result;
  }
  return a.length - b.length;
}

/** Reports retained literal branches that newly make a required finite-enum target impossible. */
export function compareModelOutputConditionalEnumFit(
  before: unknown,
  after: unknown,
): ModelOutputConditionalEnumFitResult {
  if (!bounded(before) || !bounded(after)) return inconclusive();
  const oldContract = parseContract(before);
  const newContract = parseContract(after);
  if (!oldContract || !newContract) return inconclusive();
  const diagnostics: ModelOutputConditionalEnumFitDiagnostic[] = [];
  for (const [ruleKey, oldRule] of oldContract.rules) {
    const key = encode(oldRule.value);
    const newRule = newContract.rules.get(ruleKey);
    if (!newRule || oldRule.target !== newRule.target) continue;
    const oldDiscriminator = oldContract.properties.get(oldRule.discriminator);
    const newDiscriminator = newContract.properties.get(oldRule.discriminator);
    const oldTarget = oldContract.properties.get(oldRule.target)!;
    const newTarget = newContract.properties.get(newRule.target)!;
    if (
      !oldDiscriminator ||
      !newDiscriminator ||
      oldDiscriminator.type !== newDiscriminator.type ||
      !oldContract.required.has(oldRule.discriminator) ||
      !newContract.required.has(oldRule.discriminator) ||
      !oldDiscriminator.values.has(key) ||
      !newDiscriminator.values.has(key) ||
      oldTarget.type !== newTarget.type ||
      !oldContract.required.has(oldRule.target) ||
      !newContract.required.has(newRule.target)
    )
      continue;
    const oldFit = [...oldTarget.values].some((member) => oldRule.allowed.has(member));
    const newFit = [...newTarget.values].some((member) => newRule.allowed.has(member));
    if (oldFit && !newFit) {
      diagnostics.push({
        code: 'newly-impossible-required-value',
        discriminatorPath: [oldRule.discriminator],
        discriminatorValue: oldRule.value,
        targetPath: [oldRule.target],
        evidenceLevel: 'model_inferred',
      });
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive') return b.code === 'inconclusive' ? 0 : -1;
    if (b.code === 'inconclusive') return 1;
    return (
      pathCompare(a.discriminatorPath, b.discriminatorPath) ||
      compareStrings(encode(a.discriminatorValue), encode(b.discriminatorValue)) ||
      pathCompare(a.targetPath, b.targetPath)
    );
  });
  return {
    validatorVersion: MODEL_OUTPUT_CONDITIONAL_ENUM_FIT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

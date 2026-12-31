/** Bounded offline detection of dependentRequired obligations blocked by closed objects. */
export const MODEL_OUTPUT_DEPENDENT_CLOSURE_VERSION = '1.0.0';

export type ModelOutputDependentClosureDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'impossible-required-companion';
      readonly path: readonly string[];
      readonly trigger: string;
      readonly requiredProperty: string;
      readonly chain: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };
export interface ModelOutputDependentClosureResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_DEPENDENT_CLOSURE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputDependentClosureDiagnostic[];
}
interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly dependentRequired: ReadonlyMap<string, ReadonlySet<string>>;
  readonly rejectsExtraKeys: boolean;
}
interface LeafNode {
  readonly kind: 'leaf';
}
type SchemaNode = ObjectNode | LeafNode;
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const LEAVES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const EMPTY: ReadonlySet<string> = new Set();
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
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
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MAX_WIDTH + (Array.isArray(node) ? 1 : 0) ||
      (Array.isArray(node) && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    )
      return false;
    for (const key of keys) {
      if (Array.isArray(node) && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH) return false;
      const d = Object.getOwnPropertyDescriptor(node, key);
      if (
        !d?.enumerable ||
        !('value' in d) ||
        (Array.isArray(node) && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length)) ||
        !visit(d.value, depth + 1)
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
function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !record(value)) return null;
  if (value.type !== 'object')
    return typeof value.type === 'string' &&
      (LEAVES as readonly string[]).includes(value.type) &&
      Object.keys(value).length === 1
      ? { kind: 'leaf' }
      : null;
  const allowed = ['type', 'properties', 'required', 'dependentRequired', 'additionalProperties'];
  if (Object.keys(value).some((key) => !allowed.includes(key)) || !record(value.properties))
    return null;
  if (
    Object.hasOwn(value, 'additionalProperties') &&
    typeof value.additionalProperties !== 'boolean'
  )
    return null;
  const properties = new Map<string, SchemaNode>();
  for (const key of Object.keys(value.properties).sort(cmp)) {
    if (!PROPERTY.test(key)) return null;
    const child = extract(value.properties[key], depth + 1);
    if (!child) return null;
    properties.set(key, child);
  }
  if (value.required !== undefined) {
    if (
      !Array.isArray(value.required) ||
      value.required.some(
        (key) => typeof key !== 'string' || !PROPERTY.test(key) || !properties.has(key),
      ) ||
      new Set(value.required).size !== value.required.length
    )
      return null;
  }
  const dependentRequired = new Map<string, ReadonlySet<string>>();
  if (value.dependentRequired !== undefined) {
    if (!record(value.dependentRequired)) return null;
    for (const trigger of Object.keys(value.dependentRequired).sort(cmp)) {
      const targets = value.dependentRequired[trigger];
      if (
        !PROPERTY.test(trigger) ||
        !Array.isArray(targets) ||
        targets.some((key) => typeof key !== 'string' || !PROPERTY.test(key)) ||
        new Set(targets).size !== targets.length
      )
        return null;
      dependentRequired.set(
        trigger,
        new Set(targets.filter((key): key is string => typeof key === 'string' && key !== trigger)),
      );
    }
  }
  return {
    kind: 'object',
    properties,
    dependentRequired,
    rejectsExtraKeys: value.additionalProperties === false,
  };
}
function inconclusive(): ModelOutputDependentClosureResult {
  return {
    validatorVersion: MODEL_OUTPUT_DEPENDENT_CLOSURE_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}
function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = cmp(a[i]!, b[i]!);
    if (c) return c;
  }
  return a.length - b.length;
}
function impossible(
  object: ObjectNode,
  trigger: string,
): readonly { requiredProperty: string; chain: readonly string[] }[] {
  if (!object.rejectsExtraKeys) return [];
  const found = new Map<string, readonly string[]>();
  const seen = new Set<string>();
  const walk = (current: string, chain: readonly string[]) => {
    if (seen.has(current)) return;
    seen.add(current);
    for (const target of [...(object.dependentRequired.get(current) ?? EMPTY)].sort(cmp)) {
      const next = [...chain, target];
      if (!object.properties.has(target)) {
        if (!found.has(target)) found.set(target, next);
        continue;
      }
      walk(target, next);
    }
  };
  walk(trigger, [trigger]);
  return [...found].map(([requiredProperty, chain]) => ({ requiredProperty, chain }));
}
/** Compares newly impossible dependency closure on retained inline object paths. */
export function compareModelOutputDependentClosure(
  before: unknown,
  after: unknown,
): ModelOutputDependentClosureResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();
  const diagnostics: ModelOutputDependentClosureDiagnostic[] = [];
  let badShape = false;
  const compare = (old: ObjectNode, current: ObjectNode, path: readonly string[]) => {
    for (const trigger of current.properties.keys()) {
      if (!old.properties.has(trigger)) continue;
      const prior = new Set(impossible(old, trigger).map((entry) => entry.requiredProperty));
      for (const entry of impossible(current, trigger))
        if (!prior.has(entry.requiredProperty))
          diagnostics.push({
            code: 'impossible-required-companion',
            path,
            trigger,
            requiredProperty: entry.requiredProperty,
            chain: entry.chain,
            evidenceLevel: 'model_inferred',
          });
    }
    for (const [name, oldField] of old.properties) {
      const newField = current.properties.get(name);
      if (!newField) continue;
      if (oldField.kind === 'object' && newField.kind === 'object')
        compare(oldField, newField, [...path, name]);
      else if (oldField.kind !== newField.kind) badShape = true;
    }
  };
  compare(oldRoot, newRoot, []);
  if (badShape) return inconclusive();
  diagnostics.sort((a, b) =>
    !('path' in a)
      ? -1
      : !('path' in b)
        ? 1
        : comparePath(a.path, b.path) ||
          cmp(a.trigger, b.trigger) ||
          cmp(a.requiredProperty, b.requiredProperty),
  );
  return {
    validatorVersion: MODEL_OUTPUT_DEPENDENT_CLOSURE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

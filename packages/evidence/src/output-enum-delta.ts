/** Narrow offline comparison of inline string enums in decoded ModelGuard output schemas. */
export const OUTPUT_ENUM_DELTA_VERSION = '1.0.0';

export type OutputEnumDeltaDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'enum-values-changed';
      readonly property: string;
      readonly removedValuesCount: number | null;
      readonly newlyAdmittedValuesCount: number | null;
      readonly beforeConstraint: 'enum' | 'absent';
      readonly afterConstraint: 'enum' | 'absent';
      readonly evidenceLevel: 'model_inferred';
    };

export interface OutputEnumDeltaResult {
  readonly validatorVersion: typeof OUTPUT_ENUM_DELTA_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly OutputEnumDeltaDiagnostic[];
}

interface PropertyConstraint {
  readonly type: string;
  readonly values?: ReadonlySet<string>;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): void {
    if (++count > MAX_NODES || depth > MAX_DEPTH) throw new Error('invalid or oversized input');
    if (typeof node === 'string') {
      if (node.length > MAX_STRING_LENGTH) throw new Error('invalid or oversized input');
      return;
    }
    if (
      node === null ||
      typeof node === 'boolean' ||
      (typeof node === 'number' && Number.isFinite(node))
    )
      return;
    if ((!isPlainRecord(node) && !Array.isArray(node)) || active.has(node))
      throw new Error('invalid or oversized input');
    active.add(node);
    const array = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    ) {
      throw new Error('invalid or oversized input');
    }
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH)
        throw new Error('invalid or oversized input');
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length))
      ) {
        throw new Error('invalid or oversized input');
      }
      visit(descriptor.value, depth + 1);
    }
    active.delete(node);
  }
  visit(value, 0);
}

function extract(value: unknown): ReadonlyMap<string, PropertyConstraint> | null {
  if (
    !isPlainRecord(value) ||
    Object.keys(value).some((key) => !['type', 'properties', 'required'].includes(key)) ||
    value.type !== 'object' ||
    !isPlainRecord(value.properties)
  )
    return null;
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const seen = new Set<string>();
    for (const name of value.required) {
      if (
        typeof name !== 'string' ||
        !PROPERTY_NAME_PATTERN.test(name) ||
        seen.has(name) ||
        !Object.hasOwn(value.properties, name)
      )
        return null;
      seen.add(name);
    }
  }

  const result = new Map<string, PropertyConstraint>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const property = value.properties[name];
    if (
      !isPlainRecord(property) ||
      Object.keys(property).some((key) => key !== 'type' && key !== 'enum')
    )
      return null;
    if (
      typeof property.type !== 'string' ||
      !['string', 'number', 'integer', 'boolean', 'null'].includes(property.type)
    )
      return null;
    if (property.enum === undefined) {
      result.set(name, { type: property.type });
      continue;
    }
    if (property.type !== 'string' || !Array.isArray(property.enum) || property.enum.length === 0)
      return null;
    const values = new Set<string>();
    for (const item of property.enum) {
      if (typeof item !== 'string' || values.has(item)) return null;
      values.add(item);
    }
    result.set(name, { type: property.type, values });
  }
  return result;
}

function inconclusive(): OutputEnumDeltaResult {
  return {
    validatorVersion: OUTPUT_ENUM_DELTA_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares inline string enum constraints on shared object properties. */
export function compareOutputEnumDelta(before: unknown, after: unknown): OutputEnumDeltaResult {
  bound(before);
  bound(after);
  const oldProperties = extract(before);
  const newProperties = extract(after);
  if (!oldProperties || !newProperties) return inconclusive();

  const diagnostics: OutputEnumDeltaDiagnostic[] = [];
  for (const [property, oldConstraint] of oldProperties) {
    const newConstraint = newProperties.get(property);
    if (!newConstraint) continue;
    if (!oldConstraint.values && !newConstraint.values) continue;
    if (oldConstraint.type !== newConstraint.type) return inconclusive();
    let removedValuesCount: number | null = 0;
    let newlyAdmittedValuesCount: number | null = 0;
    if (oldConstraint.values && newConstraint.values) {
      for (const value of oldConstraint.values)
        if (!newConstraint.values.has(value)) removedValuesCount++;
      for (const value of newConstraint.values)
        if (!oldConstraint.values.has(value)) newlyAdmittedValuesCount++;
    } else if (oldConstraint.values) {
      newlyAdmittedValuesCount = null;
    } else {
      removedValuesCount = null;
      newlyAdmittedValuesCount = 0;
    }
    if (removedValuesCount === 0 && newlyAdmittedValuesCount === 0) continue;
    diagnostics.push({
      code: 'enum-values-changed',
      property,
      removedValuesCount,
      newlyAdmittedValuesCount,
      beforeConstraint: oldConstraint.values ? 'enum' : 'absent',
      afterConstraint: newConstraint.values ? 'enum' : 'absent',
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: OUTPUT_ENUM_DELTA_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

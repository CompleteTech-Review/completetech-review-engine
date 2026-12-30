/** Narrow offline comparison of decoded ModelGuard string output patterns. */
export const MODEL_OUTPUT_PATTERN_LOSS_VERSION = '1.0.0';

export type ModelOutputPatternLossDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'pattern-removed';
      readonly property: string;
      readonly beforePattern: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'pattern-changed-strength-unknown';
      readonly property: string;
      readonly beforePattern: string;
      readonly afterPattern: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputPatternLossResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_PATTERN_LOSS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputPatternLossDiagnostic[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TOP_LEVEL_KEYS = ['type', 'properties', 'required'] as const;
const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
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
    if ((!isPlainRecord(node) && !Array.isArray(node)) || active.has(node)) {
      throw new Error('invalid or oversized input');
    }
    active.add(node);
    const array = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    )
      throw new Error('invalid or oversized input');
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH) {
        throw new Error('invalid or oversized input');
      }
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length))
      )
        throw new Error('invalid or oversized input');
      visit(descriptor.value, depth + 1);
    }
    active.delete(node);
  }

  visit(value, 0);
}

function extract(value: unknown): ReadonlyMap<string, string | undefined> | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, TOP_LEVEL_KEYS)) return null;
  if (value.type !== 'object' || !isPlainRecord(value.properties)) return null;
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const required = new Set<string>();
    for (const name of value.required) {
      if (typeof name !== 'string' || !PROPERTY_NAME_PATTERN.test(name) || required.has(name))
        return null;
      if (!Object.hasOwn(value.properties, name)) return null;
      required.add(name);
    }
  }

  const properties = new Map<string, string | undefined>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const field = value.properties[name];
    if (!isPlainRecord(field) || typeof field.type !== 'string') return null;
    if (field.type !== 'string') {
      if (
        !hasOnlyKeys(field, ['type']) ||
        !(PRIMITIVE_TYPES as readonly string[]).includes(field.type)
      )
        return null;
      continue;
    }
    if (!hasOnlyKeys(field, ['type', 'pattern'])) return null;
    if (field.pattern !== undefined && typeof field.pattern !== 'string') return null;
    properties.set(name, field.pattern as string | undefined);
  }
  return properties;
}

function inconclusive(): ModelOutputPatternLossResult {
  return {
    validatorVersion: MODEL_OUTPUT_PATTERN_LOSS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares pattern text on retained string properties without interpreting regex syntax. */
export function compareModelOutputPatternLoss(
  before: unknown,
  after: unknown,
): ModelOutputPatternLossResult {
  bound(before);
  bound(after);
  const oldProperties = extract(before);
  const newProperties = extract(after);
  if (!oldProperties || !newProperties) return inconclusive();

  const diagnostics: ModelOutputPatternLossDiagnostic[] = [];
  for (const [property, oldPattern] of oldProperties) {
    if (oldPattern === undefined || oldPattern === '') continue;
    const newPattern = newProperties.get(property);
    if (newPattern === undefined || newPattern === '') {
      if (!newProperties.has(property)) continue;
      diagnostics.push({
        code: 'pattern-removed',
        property,
        beforePattern: oldPattern,
        evidenceLevel: 'model_inferred',
      });
    } else if (newPattern !== oldPattern) {
      diagnostics.push({
        code: 'pattern-changed-strength-unknown',
        property,
        beforePattern: oldPattern,
        afterPattern: newPattern,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: MODEL_OUTPUT_PATTERN_LOSS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

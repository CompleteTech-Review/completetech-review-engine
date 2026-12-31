/** Offline detection of distinct decoded resource paths with one i18next lookup key. */

export const I18NEXT_KEY_SEPARATOR_COLLISIONS_VERSION = '1.0.0';

export interface I18nextLocaleResource {
  readonly locale: string;
  readonly namespace: string;
  readonly tree: unknown;
  /** Whether this decoded namespace inventory is known to be complete. */
  readonly complete: boolean;
}

export interface I18nextRequiredLookup {
  readonly locale: string;
  readonly namespace: string;
  readonly key: string;
}

export interface I18nextKeySeparatorCollisionsInput {
  readonly resources: readonly I18nextLocaleResource[];
  readonly requiredKeys: readonly I18nextRequiredLookup[];
  /** Explicit i18next keySeparator configuration. `false` disables nested key paths. */
  readonly keySeparator: string | false;
}

export interface I18nextKeySeparatorCollision {
  readonly code: 'ambiguous-lookup';
  readonly locale: string;
  readonly namespace: string;
  readonly requiredKey: string;
  readonly sourcePaths: readonly (readonly string[])[];
}

export interface I18nextKeySeparatorCollisionsResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly I18nextKeySeparatorCollision[];
}

const LIMITS = {
  maxResources: 512,
  maxRequiredKeys: 5000,
  maxLabelLength: 256,
  maxKeyLength: 1024,
  maxNodes: 20_000,
  maxDepth: 32,
  maxCharacters: 1_000_000,
  maxValueLength: 100_000,
  maxDiagnostics: 20_000,
} as const;

type Leaf = { readonly lookupKey: string; readonly path: readonly string[] };

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function readField(object: Record<string, unknown>, field: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, field);
  if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
    throw new Error('invalid input');
  }
  return descriptor.value;
}

function readLabel(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > LIMITS.maxLabelLength) {
    throw new Error('invalid input');
  }
  return value;
}

function collectLeaves(root: unknown, separator: string | false): Leaf[] {
  if (!plainObject(root)) throw new Error('invalid resource tree');
  const seen = new Set<object>();
  const leaves: Leaf[] = [];
  let nodes = 0;
  let characters = 0;

  function visit(value: unknown, path: readonly string[], depth: number): void {
    if (++nodes > LIMITS.maxNodes || depth > LIMITS.maxDepth) throw new Error('resource limit');
    if (typeof value === 'string') {
      characters += value.length;
      if (value.length > LIMITS.maxValueLength || characters > LIMITS.maxCharacters) {
        throw new Error('resource limit');
      }
      // With keySeparator disabled, only direct properties are addressable as leaf keys.
      if (separator !== false || path.length === 1) {
        leaves.push({
          lookupKey: path.join(separator === false ? '' : separator),
          path: [...path],
        });
      }
      return;
    }
    if (!plainObject(value) || seen.has(value)) throw new Error('invalid resource tree');
    seen.add(value);
    if (Object.getOwnPropertySymbols(value).length) throw new Error('invalid resource tree');
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (key.length > LIMITS.maxKeyLength || !descriptor.enumerable || !('value' in descriptor)) {
        throw new Error('invalid resource tree');
      }
      characters += key.length;
      if (characters > LIMITS.maxCharacters) throw new Error('resource limit');
      visit(descriptor.value, [...path, key], depth + 1);
    }
  }

  visit(root, [], 0);
  return leaves;
}

export function findI18nextKeySeparatorCollisions(
  input: I18nextKeySeparatorCollisionsInput,
): I18nextKeySeparatorCollisionsResult {
  if (!plainObject(input) || Object.getOwnPropertySymbols(input).length) {
    throw new Error('invalid input');
  }
  const rawResources = readField(input, 'resources');
  const rawRequiredKeys = readField(input, 'requiredKeys');
  const separator = readField(input, 'keySeparator');
  if (
    !Array.isArray(rawResources) ||
    rawResources.length > LIMITS.maxResources ||
    !Array.isArray(rawRequiredKeys) ||
    rawRequiredKeys.length > LIMITS.maxRequiredKeys ||
    !(
      separator === false ||
      (typeof separator === 'string' && separator.length > 0 && separator.length <= 64)
    )
  ) {
    throw new Error('invalid input');
  }

  const inventories = new Map<
    string,
    { locale: string; namespace: string; complete: boolean; leaves: Leaf[] }
  >();
  for (let index = 0; index < rawResources.length; index++) {
    if (!Object.hasOwn(rawResources, index)) throw new Error('invalid input');
    const raw = rawResources[index];
    if (!plainObject(raw) || Object.getOwnPropertySymbols(raw).length)
      throw new Error('invalid input');
    const locale = readLabel(readField(raw, 'locale'));
    const namespace = readLabel(readField(raw, 'namespace'));
    const complete = readField(raw, 'complete');
    if (typeof complete !== 'boolean') throw new Error('invalid input');
    const identity = JSON.stringify([locale, namespace]);
    if (inventories.has(identity)) throw new Error('duplicate locale namespace inventory');
    inventories.set(identity, {
      locale,
      namespace,
      complete,
      leaves: collectLeaves(readField(raw, 'tree'), separator),
    });
  }

  const required = new Map<string, I18nextRequiredLookup>();
  let keyCharacters = 0;
  for (let index = 0; index < rawRequiredKeys.length; index++) {
    if (!Object.hasOwn(rawRequiredKeys, index)) throw new Error('invalid input');
    const raw = rawRequiredKeys[index];
    if (!plainObject(raw) || Object.getOwnPropertySymbols(raw).length)
      throw new Error('invalid input');
    const locale = readLabel(readField(raw, 'locale'));
    const namespace = readLabel(readField(raw, 'namespace'));
    const key = readField(raw, 'key');
    if (typeof key !== 'string' || !key || key.length > LIMITS.maxKeyLength)
      throw new Error('invalid key');
    keyCharacters += key.length;
    if (keyCharacters > LIMITS.maxCharacters) throw new Error('resource limit');
    const lookup = { locale, namespace, key };
    required.set(JSON.stringify([locale, namespace, key]), lookup);
  }

  const diagnostics: I18nextKeySeparatorCollision[] = [];
  const orderedRequired = [...required.values()].sort(
    (left, right) =>
      compareText(left.locale, right.locale) ||
      compareText(left.namespace, right.namespace) ||
      compareText(left.key, right.key),
  );
  for (const lookup of orderedRequired) {
    const inventory = inventories.get(JSON.stringify([lookup.locale, lookup.namespace]));
    if (!inventory) continue;
    const matching = inventory.leaves
      .filter((leaf) => leaf.lookupKey === lookup.key)
      .sort((left, right) => compareText(JSON.stringify(left.path), JSON.stringify(right.path)));
    if (matching.length < 2) continue;
    if (diagnostics.length >= LIMITS.maxDiagnostics) throw new Error('resource limit');
    diagnostics.push({
      code: 'ambiguous-lookup',
      locale: lookup.locale,
      namespace: lookup.namespace,
      requiredKey: lookup.key,
      sourcePaths: matching.map((leaf) => leaf.path),
    });
  }

  return {
    validatorVersion: I18NEXT_KEY_SEPARATOR_COLLISIONS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}

/** Narrow offline comparison of JSON Schema array contains constraints on decoded ModelGuard output schemas. */
export const MODEL_OUTPUT_CONTAINS_VERSION = '1.0.0';

const SUPPORTED_DIALECTS = new Set<string>([
  'https://json-schema.org/draft/2020-12/schema',
  'https://json-schema.org/draft/2019-09/schema',
]);

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
export type ModelContainsPrimitiveType = (typeof PRIMITIVE_TYPES)[number];

export type ModelOutputContainsDiagnostic =
  | {
      readonly code: 'removed-contains';
      readonly path: readonly string[];
      readonly beforeMin?: number;
      readonly beforeMax?: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'decreased-min-contains' | 'increased-max-contains';
      readonly path: readonly string[];
      readonly beforeLimit?: number;
      readonly afterLimit?: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelOutputContainsResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_CONTAINS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputContainsDiagnostic[];
}

interface ContainsPredicate {
  readonly type: ModelContainsPrimitiveType;
  readonly hasConst: boolean;
  readonly constValue?: string | number | boolean | null;
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}

interface ArrayNode {
  readonly kind: 'array';
  readonly items?: SchemaNode;
  readonly contains?: ContainsPredicate;
  readonly minContains?: number;
  readonly maxContains?: number;
}

interface PrimitiveNode {
  readonly kind: 'primitive';
  readonly type: ModelContainsPrimitiveType;
}

type SchemaNode = ObjectNode | ArrayNode | PrimitiveNode;

interface ParsedSchema {
  readonly dialect: string;
  readonly root: ObjectNode;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TOP_LEVEL_KEYS = ['$schema', 'type', 'properties', 'required'] as const;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const ARRAY_KEYS = [
  'type',
  'items',
  'minItems',
  'maxItems',
  'contains',
  'minContains',
  'maxContains',
] as const;
const PRIMITIVE_KEYS = ['type'] as const;
const CONTAINS_KEYS = ['type', 'const'] as const;

const DIAGNOSTIC_ORDER = {
  'removed-contains': 0,
  'decreased-min-contains': 1,
  'increased-max-contains': 2,
  inconclusive: 3,
} as const;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function comparePaths(a: readonly string[], b: readonly string[]): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const order = compareStrings(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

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

function isPrimitiveType(value: unknown): value is ModelContainsPrimitiveType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}

function validLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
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

function matchesPrimitiveType(type: ModelContainsPrimitiveType, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
  }
}

function extractContainsPredicate(value: unknown): ContainsPredicate | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, CONTAINS_KEYS)) return null;
  if (!isPrimitiveType(value.type)) return null;
  if (!Object.hasOwn(value, 'const')) {
    return { type: value.type, hasConst: false };
  }
  if (!matchesPrimitiveType(value.type, value.const)) return null;
  const constValue = typeof value.const === 'number' && value.const === 0 ? 0 : value.const;
  return {
    type: value.type,
    hasConst: true,
    constValue: constValue as string | number | boolean | null,
  };
}

function predicatesEqual(a: ContainsPredicate, b: ContainsPredicate): boolean {
  if (a.type !== b.type || a.hasConst !== b.hasConst) return false;
  if (!a.hasConst) return true;
  return a.constValue === b.constValue;
}

function validateRequired(requiredValue: unknown, properties: Record<string, unknown>): boolean {
  if (requiredValue === undefined) return true;
  if (!Array.isArray(requiredValue)) return false;
  const seen = new Set<string>();
  for (const name of requiredValue) {
    if (typeof name !== 'string' || !PROPERTY_NAME_PATTERN.test(name) || seen.has(name)) {
      return false;
    }
    if (!Object.hasOwn(properties, name)) return false;
    seen.add(name);
  }
  return true;
}

function extractNode(value: unknown, depth: number): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;

  if (value.type === 'object') {
    if (!hasOnlyKeys(value, OBJECT_KEYS) || !isPlainRecord(value.properties)) return null;
    if (!validateRequired(value.required, value.properties)) return null;
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const child = extractNode(value.properties[name], depth + 1);
      if (!child) return null;
      properties.set(name, child);
    }
    return { kind: 'object', properties };
  }

  if (value.type === 'array') {
    if (!hasOnlyKeys(value, ARRAY_KEYS)) return null;
    if (
      (value.minItems !== undefined && !validLimit(value.minItems)) ||
      (value.maxItems !== undefined && !validLimit(value.maxItems))
    )
      return null;
    const minItems = value.minItems as number | undefined;
    const maxItems = value.maxItems as number | undefined;
    if (minItems !== undefined && maxItems !== undefined && minItems > maxItems) return null;

    if (
      (value.minContains !== undefined && !validLimit(value.minContains)) ||
      (value.maxContains !== undefined && !validLimit(value.maxContains))
    )
      return null;
    const minContains = value.minContains as number | undefined;
    const maxContains = value.maxContains as number | undefined;

    let contains: ContainsPredicate | undefined;
    if (value.contains !== undefined) {
      const parsedContains = extractContainsPredicate(value.contains);
      if (!parsedContains) return null;
      contains = parsedContains;
      // Under JSON Schema Draft 2019-09 / 2020-12, minContains defaults to 1 when contains is present.
      const effectiveMin = minContains ?? 1;
      const effectiveMax = maxContains ?? Number.POSITIVE_INFINITY;
      if (effectiveMin > effectiveMax) return null;
    }

    let items: SchemaNode | undefined;
    if (value.items !== undefined) {
      const parsedItems = extractNode(value.items, depth + 1);
      if (!parsedItems) return null;
      items = parsedItems;
    }

    return {
      kind: 'array',
      ...(items === undefined ? {} : { items }),
      ...(contains === undefined ? {} : { contains }),
      ...(minContains === undefined ? {} : { minContains }),
      ...(maxContains === undefined ? {} : { maxContains }),
    };
  }

  if (!hasOnlyKeys(value, PRIMITIVE_KEYS) || !isPrimitiveType(value.type)) return null;
  return { kind: 'primitive', type: value.type };
}

function extractRoot(value: unknown): ParsedSchema | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, TOP_LEVEL_KEYS)) return null;
  if (typeof value.$schema !== 'string' || !SUPPORTED_DIALECTS.has(value.$schema)) return null;
  if (value.type !== 'object' || !isPlainRecord(value.properties)) return null;
  if (!validateRequired(value.required, value.properties)) return null;

  const properties = new Map<string, SchemaNode>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const child = extractNode(value.properties[name], 1);
    if (!child) return null;
    properties.set(name, child);
  }
  return { dialect: value.$schema, root: { kind: 'object', properties } };
}

function inconclusive(): ModelOutputContainsResult {
  return {
    validatorVersion: MODEL_OUTPUT_CONTAINS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares array contains constraints on matched paths with an unchanged, supported predicate. */
export function compareModelOutputContains(
  before: unknown,
  after: unknown,
): ModelOutputContainsResult {
  bound(before);
  bound(after);
  const oldSchema = extractRoot(before);
  const newSchema = extractRoot(after);
  if (!oldSchema || !newSchema || oldSchema.dialect !== newSchema.dialect) {
    return inconclusive();
  }

  const diagnostics: ModelOutputContainsDiagnostic[] = [];
  let isInconclusive = false;

  function compareNodes(oldNode: SchemaNode, newNode: SchemaNode, path: readonly string[]): void {
    if (isInconclusive) return;
    if (oldNode.kind !== newNode.kind) {
      isInconclusive = true;
      return;
    }

    if (oldNode.kind === 'object' && newNode.kind === 'object') {
      for (const [name, oldChild] of oldNode.properties) {
        const newChild = newNode.properties.get(name);
        if (!newChild) continue;
        compareNodes(oldChild, newChild, [...path, name]);
        if (isInconclusive) return;
      }
      return;
    }

    if (oldNode.kind === 'array' && newNode.kind === 'array') {
      if (oldNode.contains !== undefined) {
        const oldMin = oldNode.minContains ?? 1;
        if (newNode.contains === undefined) {
          // Removing contains drops the minimum match requirement (when > 0) or removes an upper bound.
          if (oldMin > 0 || oldNode.maxContains !== undefined) {
            diagnostics.push({
              code: 'removed-contains',
              path,
              ...(oldNode.minContains === undefined ? {} : { beforeMin: oldNode.minContains }),
              ...(oldNode.maxContains === undefined ? {} : { beforeMax: oldNode.maxContains }),
              evidenceLevel: 'model_inferred',
            });
          }
        } else if (!predicatesEqual(oldNode.contains, newNode.contains)) {
          isInconclusive = true;
          return;
        } else {
          const newMin = newNode.minContains ?? 1;
          const oldMax = oldNode.maxContains ?? Number.POSITIVE_INFINITY;
          const newMax = newNode.maxContains ?? Number.POSITIVE_INFINITY;
          if (newMin < oldMin) {
            diagnostics.push({
              code: 'decreased-min-contains',
              path,
              ...(oldNode.minContains === undefined ? {} : { beforeLimit: oldNode.minContains }),
              ...(newNode.minContains === undefined ? {} : { afterLimit: newNode.minContains }),
              evidenceLevel: 'model_inferred',
            });
          }
          if (newMax > oldMax) {
            diagnostics.push({
              code: 'increased-max-contains',
              path,
              ...(oldNode.maxContains === undefined ? {} : { beforeLimit: oldNode.maxContains }),
              ...(newNode.maxContains === undefined ? {} : { afterLimit: newNode.maxContains }),
              evidenceLevel: 'model_inferred',
            });
          }
        }
      }

      if (oldNode.items && newNode.items) {
        compareNodes(oldNode.items, newNode.items, [...path, '[]']);
      }
    }
  }

  compareNodes(oldSchema.root, newSchema.root, []);
  if (isInconclusive) return inconclusive();

  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    const pathOrder = comparePaths(a.path, b.path);
    if (pathOrder !== 0) return pathOrder;
    return DIAGNOSTIC_ORDER[a.code] - DIAGNOSTIC_ORDER[b.code];
  });

  return {
    validatorVersion: MODEL_OUTPUT_CONTAINS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

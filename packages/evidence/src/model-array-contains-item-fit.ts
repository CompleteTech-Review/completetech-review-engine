/**
 * Bounded offline comparison of `items` and `contains` interactions on homogeneous
 * ModelGuard output array schemas allowing repetition with explicit finite primitive enum domains.
 */
export const MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION = '1.0.0';

export const MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS = {
  maxNodes: 20_000,
  maxDepth: 12,
  maxWidth: 1_000,
  maxStringLength: 512,
  maxEnumValues: 256,
  maxDiagnostics: 256,
} as const;

const SUPPORTED_DIALECTS = new Set<string>([
  'https://json-schema.org/draft/2020-12/schema',
  'https://json-schema.org/draft/2019-09/schema',
]);

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
export type ModelArrayContainsPrimitiveType = (typeof PRIMITIVE_TYPES)[number];

type PrimitiveValue = string | number | boolean | null;

export type ModelArrayContainsConflictCode =
  | 'no-matching-items'
  | 'max-items-below-min-contains'
  | 'min-items-exceeds-max-contains'
  | 'empty-item-domain';

export interface ModelArrayContainsGoverningBounds {
  readonly allowedItemCount: number;
  readonly matchingItemCount?: number;
  readonly nonMatchingItemCount?: number;
  readonly effectiveMinItems: number;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly effectiveMinContains?: number;
  readonly minContainsImplicit?: boolean;
  readonly minContains?: number;
  readonly maxContains?: number;
}

export type ModelArrayContainsItemFitDiagnostic =
  | {
      readonly code: ModelArrayContainsConflictCode;
      readonly path: readonly string[];
      readonly required: boolean;
      readonly bounds: ModelArrayContainsGoverningBounds;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelArrayContainsItemFitResult {
  readonly validatorVersion: typeof MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelArrayContainsItemFitDiagnostic[];
}

interface PrimitiveDomain {
  readonly values: ReadonlySet<string>;
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly required: ReadonlySet<string>;
}

interface ArrayNode {
  readonly kind: 'array';
  readonly items: PrimitiveDomain;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly contains?: PrimitiveDomain;
  readonly minContains?: number;
  readonly maxContains?: number;
}

interface PrimitiveNode {
  readonly kind: 'primitive';
}

type SchemaNode = ObjectNode | ArrayNode | PrimitiveNode;

interface ParsedRoot {
  readonly dialect?: string;
  readonly root: ObjectNode;
}

const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TOP_LEVEL_KEYS = ['$schema', 'type', 'properties', 'required'] as const;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const ARRAY_KEYS = [
  'type',
  'items',
  'minItems',
  'maxItems',
  'uniqueItems',
  'contains',
  'minContains',
  'maxContains',
] as const;
const PRIMITIVE_ENUM_KEYS = ['type', 'enum'] as const;

const CONFLICT_ORDER: Record<ModelArrayContainsConflictCode, number> = {
  'empty-item-domain': 0,
  'no-matching-items': 1,
  'max-items-below-min-contains': 2,
  'min-items-exceeds-max-contains': 3,
};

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

function isPrimitiveType(value: unknown): value is ModelArrayContainsPrimitiveType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}

function isValidLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isBounded(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();

  function visit(node: unknown, depth: number): boolean {
    if (
      ++count > MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxNodes ||
      depth > MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxDepth
    ) {
      return false;
    }
    if (typeof node === 'string') {
      return node.length <= MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxStringLength;
    }
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!isPlainRecord(node) && !Array.isArray(node)) || active.has(node)) return false;

    active.add(node);
    const isArray = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxWidth + (isArray ? 1 : 0) ||
      (isArray &&
        (node.length > MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxWidth ||
          keys.length !== node.length + 1))
    ) {
      return false;
    }
    for (const key of keys) {
      if (isArray && key === 'length') continue;
      if (
        typeof key !== 'string' ||
        key.length > MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxStringLength
      ) {
        return false;
      }
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        (isArray && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length)) ||
        !visit(descriptor.value, depth + 1)
      ) {
        return false;
      }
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

function parsePrimitiveTypes(value: unknown): ReadonlySet<ModelArrayContainsPrimitiveType> | null {
  const raw = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const types = new Set<ModelArrayContainsPrimitiveType>();
  for (const entry of raw) {
    if (!isPrimitiveType(entry) || types.has(entry)) return null;
    types.add(entry);
  }
  return types;
}

function primitiveValueType(value: unknown): ModelArrayContainsPrimitiveType | null {
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isInteger(value) ? 'integer' : 'number';
  }
  return null;
}

function primitiveKey(value: PrimitiveValue): string {
  // JSON Schema treats integer and number as the same JSON number value, and -0 equals 0.
  const kind = value === null ? 'null' : typeof value === 'number' ? 'number' : typeof value;
  return `${kind}:${JSON.stringify(value === 0 ? 0 : value)}`;
}

function matchesDeclaredTypes(
  valueType: ModelArrayContainsPrimitiveType,
  declaredTypes: ReadonlySet<ModelArrayContainsPrimitiveType> | undefined,
): boolean {
  if (!declaredTypes) return true;
  return declaredTypes.has(valueType) || (valueType === 'integer' && declaredTypes.has('number'));
}

function parseFinitePrimitiveEnum(value: unknown): PrimitiveDomain | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, PRIMITIVE_ENUM_KEYS)) return null;

  let declaredTypes: ReadonlySet<ModelArrayContainsPrimitiveType> | undefined;
  if (Object.hasOwn(value, 'type')) {
    const parsedTypes = parsePrimitiveTypes(value.type);
    if (!parsedTypes) return null;
    declaredTypes = parsedTypes;
  }

  if (
    !Object.hasOwn(value, 'enum') ||
    !Array.isArray(value.enum) ||
    value.enum.length === 0 ||
    value.enum.length > MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxEnumValues
  ) {
    return null;
  }

  const seen = new Set<string>();
  const admitted = new Set<string>();
  for (const entry of value.enum) {
    const valueType = primitiveValueType(entry);
    if (!valueType) return null;
    const identity = primitiveKey(entry as PrimitiveValue);
    if (seen.has(identity)) return null;
    seen.add(identity);
    if (matchesDeclaredTypes(valueType, declaredTypes)) {
      admitted.add(identity);
    }
  }
  return { values: admitted };
}

function parsePrimitiveProperty(value: Record<string, unknown>): PrimitiveNode | null {
  if (!hasOnlyKeys(value, PRIMITIVE_ENUM_KEYS)) return null;
  if (Object.hasOwn(value, 'enum')) {
    return parseFinitePrimitiveEnum(value) ? { kind: 'primitive' } : null;
  }
  if (!Object.hasOwn(value, 'type')) return null;
  return parsePrimitiveTypes(value.type) ? { kind: 'primitive' } : null;
}

function parseRequired(
  requiredValue: unknown,
  properties: ReadonlyMap<string, SchemaNode>,
): ReadonlySet<string> | null {
  const required = new Set<string>();
  if (requiredValue === undefined) return required;
  if (!Array.isArray(requiredValue)) return null;
  for (const name of requiredValue) {
    if (
      typeof name !== 'string' ||
      !PROPERTY_NAME_PATTERN.test(name) ||
      !properties.has(name) ||
      required.has(name)
    ) {
      return null;
    }
    required.add(name);
  }
  return required;
}

function parseArrayNode(value: Record<string, unknown>): ArrayNode | null {
  if (!hasOnlyKeys(value, ARRAY_KEYS)) return null;

  // Restrict to homogeneous arrays allowing repetition; uniqueItems: true stays separate.
  if (Object.hasOwn(value, 'uniqueItems')) {
    if (typeof value.uniqueItems !== 'boolean' || value.uniqueItems) return null;
  }

  if (
    (Object.hasOwn(value, 'minItems') && !isValidLimit(value.minItems)) ||
    (Object.hasOwn(value, 'maxItems') && !isValidLimit(value.maxItems))
  ) {
    return null;
  }
  const minItems = value.minItems as number | undefined;
  const maxItems = value.maxItems as number | undefined;
  if (minItems !== undefined && maxItems !== undefined && minItems > maxItems) return null;

  if (
    (Object.hasOwn(value, 'minContains') && !isValidLimit(value.minContains)) ||
    (Object.hasOwn(value, 'maxContains') && !isValidLimit(value.maxContains))
  ) {
    return null;
  }
  const minContains = value.minContains as number | undefined;
  const maxContains = value.maxContains as number | undefined;

  if (!Object.hasOwn(value, 'items')) return null;
  const items = parseFinitePrimitiveEnum(value.items);
  if (!items) return null;

  let contains: PrimitiveDomain | undefined;
  if (Object.hasOwn(value, 'contains')) {
    const parsedContains = parseFinitePrimitiveEnum(value.contains);
    if (!parsedContains) return null;
    contains = parsedContains;
    // Draft 2019-09 / 2020-12: minContains defaults to 1 when contains is present.
    const effectiveMinContains = minContains ?? 1;
    const effectiveMaxContains = maxContains ?? Number.POSITIVE_INFINITY;
    if (effectiveMinContains > effectiveMaxContains) return null;
  }

  return {
    kind: 'array',
    items,
    ...(minItems === undefined ? {} : { minItems }),
    ...(maxItems === undefined ? {} : { maxItems }),
    ...(contains === undefined ? {} : { contains }),
    ...(minContains === undefined ? {} : { minContains }),
    ...(maxContains === undefined ? {} : { maxContains }),
  };
}

function parseNode(value: unknown, depth: number): SchemaNode | null {
  if (depth > MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxDepth || !isPlainRecord(value)) return null;

  if (value.type === 'object') {
    if (!hasOnlyKeys(value, OBJECT_KEYS) || !isPlainRecord(value.properties)) return null;
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const child = parseNode(value.properties[name], depth + 1);
      if (!child) return null;
      properties.set(name, child);
    }
    const required = parseRequired(value.required, properties);
    if (!required) return null;
    return { kind: 'object', properties, required };
  }

  if (value.type === 'array') {
    return parseArrayNode(value);
  }

  return parsePrimitiveProperty(value);
}

function parseRoot(value: unknown): ParsedRoot | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, TOP_LEVEL_KEYS)) return null;
  let dialect: string | undefined;
  if (Object.hasOwn(value, '$schema')) {
    if (typeof value.$schema !== 'string' || !SUPPORTED_DIALECTS.has(value.$schema)) return null;
    dialect = value.$schema;
  }
  if (value.type !== 'object' || !isPlainRecord(value.properties)) return null;
  const properties = new Map<string, SchemaNode>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const child = parseNode(value.properties[name], 1);
    if (!child) return null;
    properties.set(name, child);
  }
  const required = parseRequired(value.required, properties);
  if (!required) return null;
  return {
    ...(dialect === undefined ? {} : { dialect }),
    root: { kind: 'object', properties, required },
  };
}

interface ArrayEvaluation {
  readonly conflicts: readonly ModelArrayContainsConflictCode[];
  readonly bounds: ModelArrayContainsGoverningBounds;
}

function evaluateArrayDomain(node: ArrayNode): ArrayEvaluation {
  const allowedItemCount = node.items.values.size;
  const effectiveMinItems = node.minItems ?? 0;
  const conflicts: ModelArrayContainsConflictCode[] = [];

  if (allowedItemCount === 0 && effectiveMinItems > 0) {
    conflicts.push('empty-item-domain');
  }

  if (!node.contains) {
    return {
      conflicts,
      bounds: {
        allowedItemCount,
        effectiveMinItems,
        ...(node.minItems === undefined ? {} : { minItems: node.minItems }),
        ...(node.maxItems === undefined ? {} : { maxItems: node.maxItems }),
      },
    };
  }

  let matchingItemCount = 0;
  for (const itemKey of node.items.values) {
    if (node.contains.values.has(itemKey)) matchingItemCount++;
  }
  const nonMatchingItemCount = allowedItemCount - matchingItemCount;
  const effectiveMinContains = node.minContains ?? 1;
  const minContainsImplicit = node.minContains === undefined;

  if (matchingItemCount === 0 && effectiveMinContains > 0) {
    conflicts.push('no-matching-items');
  }
  if (node.maxItems !== undefined && node.maxItems < effectiveMinContains) {
    conflicts.push('max-items-below-min-contains');
  }
  if (
    nonMatchingItemCount === 0 &&
    matchingItemCount > 0 &&
    node.maxContains !== undefined &&
    effectiveMinItems > node.maxContains
  ) {
    conflicts.push('min-items-exceeds-max-contains');
  }

  return {
    conflicts,
    bounds: {
      allowedItemCount,
      matchingItemCount,
      nonMatchingItemCount,
      effectiveMinItems,
      ...(node.minItems === undefined ? {} : { minItems: node.minItems }),
      ...(node.maxItems === undefined ? {} : { maxItems: node.maxItems }),
      effectiveMinContains,
      minContainsImplicit,
      ...(node.minContains === undefined ? {} : { minContains: node.minContains }),
      ...(node.maxContains === undefined ? {} : { maxContains: node.maxContains }),
    },
  };
}

function inconclusive(): ModelArrayContainsItemFitResult {
  return {
    validatorVersion: MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/**
 * Compares decoded before/after ModelGuard object schemas and reports newly empty homogeneous
 * primitive-enum array domains caused by `items`, `contains`, length, or match-count bounds.
 */
export function compareModelArrayContainsItemFit(
  before: unknown,
  after: unknown,
): ModelArrayContainsItemFitResult {
  if (!isBounded(before) || !isBounded(after)) return inconclusive();

  const oldRoot = parseRoot(before);
  const newRoot = parseRoot(after);
  if (!oldRoot || !newRoot || oldRoot.dialect !== newRoot.dialect) {
    return inconclusive();
  }

  const diagnostics: ModelArrayContainsItemFitDiagnostic[] = [];
  let isInconclusive = false;

  function pushConflicts(
    afterArray: ArrayNode,
    beforeArray: ArrayNode | undefined,
    path: readonly string[],
    required: boolean,
  ): void {
    const afterEval = evaluateArrayDomain(afterArray);
    if (afterEval.conflicts.length === 0) return;

    if (beforeArray !== undefined) {
      const beforeEval = evaluateArrayDomain(beforeArray);
      if (beforeEval.conflicts.length > 0) return;
    }

    for (const code of afterEval.conflicts) {
      if (diagnostics.length >= MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxDiagnostics) {
        isInconclusive = true;
        return;
      }
      diagnostics.push({
        code,
        path,
        required,
        bounds: afterEval.bounds,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  function walkObject(
    oldObject: ObjectNode | undefined,
    newObject: ObjectNode,
    parentPath: readonly string[],
    parentRequired: boolean,
  ): void {
    for (const [name, newChild] of newObject.properties) {
      if (isInconclusive) return;
      const oldChild = oldObject?.properties.get(name);
      if (oldChild !== undefined && oldChild.kind !== newChild.kind) {
        isInconclusive = true;
        return;
      }
      const childPath = [...parentPath, name];
      const childRequired = parentRequired && newObject.required.has(name);

      if (newChild.kind === 'object') {
        walkObject(
          oldChild?.kind === 'object' ? oldChild : undefined,
          newChild,
          childPath,
          childRequired,
        );
      } else if (newChild.kind === 'array') {
        pushConflicts(
          newChild,
          oldChild?.kind === 'array' ? oldChild : undefined,
          childPath,
          childRequired,
        );
      }
    }
  }

  walkObject(oldRoot.root, newRoot.root, [], true);
  if (isInconclusive) return inconclusive();

  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    const pathOrder = comparePaths(a.path, b.path);
    if (pathOrder !== 0) return pathOrder;
    return CONFLICT_ORDER[a.code] - CONFLICT_ORDER[b.code];
  });

  return {
    validatorVersion: MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

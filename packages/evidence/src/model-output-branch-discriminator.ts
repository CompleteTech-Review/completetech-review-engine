/** Bounded offline comparison of inline ModelGuard output union discriminator tags. */
export const MODEL_OUTPUT_BRANCH_DISCRIMINATOR_VERSION = '1.0.0';

export type ModelOutputBranchDiscriminatorDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'removed-discriminator-tag' | 'ambiguous-discriminator-tag';
      readonly property: string;
      readonly tag: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputBranchDiscriminatorResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_BRANCH_DISCRIMINATOR_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputBranchDiscriminatorDiagnostic[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const FORBIDDEN_KEYWORDS = new Set([
  '$ref',
  '$dynamicRef',
  '$recursiveRef',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
]);
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Check the full decoded graph before interpretation so traversal and evidence stay bounded.
function isBoundedJson(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!isPlainRecord(node) && !Array.isArray(node)) || active.has(node)) return false;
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

function containsUnsupportedKeyword(value: unknown, root = true): boolean {
  if (Array.isArray(value)) return value.some((child) => containsUnsupportedKeyword(child, false));
  if (!isPlainRecord(value)) return false;
  return Object.entries(value).some(
    ([key, child]) =>
      (FORBIDDEN_KEYWORDS.has(key) && !(root && key === 'oneOf')) ||
      containsUnsupportedKeyword(child, false),
  );
}

function extract(
  value: unknown,
  property: string,
  allowDuplicates: boolean,
): readonly string[] | null {
  if (!isPlainRecord(value) || Object.keys(value).length !== 1 || !Array.isArray(value.oneOf))
    return null;
  if (value.oneOf.length === 0) return null;
  const tags: string[] = [];
  for (const alternative of value.oneOf) {
    if (
      !isPlainRecord(alternative) ||
      alternative.type !== 'object' ||
      !isPlainRecord(alternative.properties) ||
      !Array.isArray(alternative.required)
    )
      return null;
    const required = alternative.required;
    if (
      required.some((name) => typeof name !== 'string') ||
      new Set(required).size !== required.length ||
      !required.includes(property)
    )
      return null;
    const discriminator = alternative.properties[property];
    if (
      !isPlainRecord(discriminator) ||
      typeof discriminator.const !== 'string' ||
      Object.keys(discriminator).some((key) => key !== 'const' && key !== 'type') ||
      (discriminator.type !== undefined && discriminator.type !== 'string')
    )
      return null;
    tags.push(discriminator.const);
  }
  if (!allowDuplicates && new Set(tags).size !== tags.length) return null;
  return tags;
}

function inconclusive(): ModelOutputBranchDiscriminatorResult {
  return {
    validatorVersion: MODEL_OUTPUT_BRANCH_DISCRIMINATOR_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares tag dispatch in the bounded inline oneOf object subset. */
export function compareModelOutputBranchDiscriminators(
  before: unknown,
  after: unknown,
  discriminatorProperty: string,
): ModelOutputBranchDiscriminatorResult {
  if (
    !PROPERTY_NAME_PATTERN.test(discriminatorProperty) ||
    !isBoundedJson(before) ||
    !isBoundedJson(after) ||
    containsUnsupportedKeyword(before) ||
    containsUnsupportedKeyword(after)
  )
    return inconclusive();
  const oldTags = extract(before, discriminatorProperty, false);
  const newTags = extract(after, discriminatorProperty, true);
  if (!oldTags || !newTags) return inconclusive();

  const oldCounts = new Map<string, number>();
  const newCounts = new Map<string, number>();
  for (const tag of oldTags) oldCounts.set(tag, (oldCounts.get(tag) ?? 0) + 1);
  for (const tag of newTags) newCounts.set(tag, (newCounts.get(tag) ?? 0) + 1);
  const diagnostics: ModelOutputBranchDiscriminatorDiagnostic[] = [];
  for (const tag of [...oldCounts.keys()].sort(compareStrings)) {
    if (!newCounts.has(tag)) {
      diagnostics.push({
        code: 'removed-discriminator-tag',
        property: discriminatorProperty,
        tag,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  for (const tag of [...newCounts.keys()].sort(compareStrings)) {
    if (newCounts.get(tag)! > 1 && oldCounts.get(tag) === 1) {
      diagnostics.push({
        code: 'ambiguous-discriminator-tag',
        property: discriminatorProperty,
        tag,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  diagnostics.sort((a, b) => {
    if (!('tag' in a)) return -1;
    if (!('tag' in b)) return 1;
    return compareStrings(a.tag, b.tag) || compareStrings(a.code, b.code);
  });
  return {
    validatorVersion: MODEL_OUTPUT_BRANCH_DISCRIMINATOR_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

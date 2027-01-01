/**
 * Offline detection of incompatible resource shapes for i18next consumers
 * using caller-supplied lookup observations and decoded locale trees.
 * Distinguishes string lookups, explicit object returns, explicit array
 * returns, and joined arrays. Uses explicit path segments so dotted literal
 * keys remain distinct from nested objects. Emits static_tool diagnostics
 * without translated text, plugin loading, or I/O.
 */

export const I18NEXT_OBJECT_SHAPE_VERSION = '1.0.0';

export const I18NEXT_OBJECT_SHAPE_LIMITS = {
  maxNodesPerTree: 20_000,
  maxTreeDepth: 32,
  maxValueLength: 100_000,
  maxKeyLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxObservations: 5_000,
  maxPathDepth: 32,
  maxPathSegmentLength: 1_024,
  maxTotalPathCharacters: 1_000_000,
  maxFilePathLength: 1_024,
  maxDiagnostics: 20_000,
} as const;

export type I18nextLookupExpectation = 'string' | 'object' | 'array' | 'joined-array';

export type I18nextValueShape = 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array';

export type I18nextResourceSide = 'source' | 'target';

export interface I18nextLookupObservation {
  readonly path: readonly string[];
  readonly expectation: I18nextLookupExpectation;
}

export interface I18nextObjectShapeInput {
  readonly file: string;
  readonly source: unknown;
  readonly target: unknown;
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
  readonly observations: readonly I18nextLookupObservation[];
}

export type I18nextObjectShapeDiagnosticCode =
  | 'missing-key'
  | 'missing-source-key'
  | 'unknown-key'
  | 'conflicting-expectation'
  | 'shape-mismatch'
  | 'non-string-array-member'
  | 'empty-array';

export interface I18nextObjectShapeDiagnostic {
  readonly code: I18nextObjectShapeDiagnosticCode;
  readonly path: readonly string[];
  readonly side?: I18nextResourceSide | 'pair';
  readonly expected?: I18nextLookupExpectation | I18nextValueShape;
  readonly actual?: I18nextValueShape;
  readonly expectations?: readonly I18nextLookupExpectation[];
  readonly blockingPath?: readonly string[];
  readonly memberIndex?: number;
}

export type I18nextObjectShapeStatus = 'checked' | 'inconclusive';

export interface I18nextObjectShapeResult {
  readonly file: string;
  readonly validatorVersion: typeof I18NEXT_OBJECT_SHAPE_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: I18nextObjectShapeStatus;
  readonly diagnostics: readonly I18nextObjectShapeDiagnostic[];
}

type ResourceValue = string | number | boolean | null | ResourceObject | ResourceArray;
type ResourceObject = { readonly [key: string]: ResourceValue };
type ResourceArray = readonly ResourceValue[];

type LookupOutcome =
  | { readonly kind: 'found'; readonly value: ResourceValue; readonly shape: I18nextValueShape }
  | { readonly kind: 'missing' }
  | {
      readonly kind: 'blocked';
      readonly actual: I18nextValueShape;
      readonly blockingPath: readonly string[];
    };

const VALID_EXPECTATIONS = new Set<string>(['string', 'object', 'array', 'joined-array']);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function getValueShape(value: ResourceValue): I18nextValueShape {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const kind = typeof value;
  if (kind === 'string' || kind === 'number' || kind === 'boolean') return kind;
  return 'object';
}

function validateTree(root: unknown): asserts root is ResourceObject {
  if (!isPlainObject(root)) throw new Error('invalid resource tree');
  let nodes = 0;
  let characters = 0;
  const seen = new Set<object>();

  function visit(value: unknown, depth: number): void {
    if (
      ++nodes > I18NEXT_OBJECT_SHAPE_LIMITS.maxNodesPerTree ||
      depth > I18NEXT_OBJECT_SHAPE_LIMITS.maxTreeDepth
    ) {
      throw new Error('resource limit');
    }
    if (typeof value === 'string') {
      if (value.length > I18NEXT_OBJECT_SHAPE_LIMITS.maxValueLength) {
        throw new Error('resource limit');
      }
      characters += value.length;
      if (characters > I18NEXT_OBJECT_SHAPE_LIMITS.maxTotalCharacters) {
        throw new Error('resource limit');
      }
      return;
    }
    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error('invalid resource tree');
      return;
    }
    if (typeof value !== 'object' || seen.has(value)) {
      throw new Error('invalid resource tree');
    }
    if (Array.isArray(value)) {
      if (Object.getOwnPropertySymbols(value).length > 0) {
        throw new Error('invalid resource tree');
      }
      seen.add(value);
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) throw new Error('invalid resource tree');
        const descriptor = Object.getOwnPropertyDescriptor(value, i);
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
          throw new Error('invalid resource tree');
        }
        visit(descriptor.value, depth + 1);
      }
      return;
    }
    if (!isPlainObject(value)) throw new Error('invalid resource tree');
    seen.add(value);
    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (
        !key ||
        key.length > I18NEXT_OBJECT_SHAPE_LIMITS.maxKeyLength ||
        !descriptor.enumerable ||
        !('value' in descriptor)
      ) {
        throw new Error('invalid resource tree');
      }
      characters += key.length;
      if (characters > I18NEXT_OBJECT_SHAPE_LIMITS.maxTotalCharacters) {
        throw new Error('resource limit');
      }
      visit(descriptor.value, depth + 1);
    }
  }

  visit(root, 0);
}

function validateObservations(
  observations: unknown,
): Map<string, { path: readonly string[]; expectations: Set<I18nextLookupExpectation> }> {
  if (
    !Array.isArray(observations) ||
    observations.length > I18NEXT_OBJECT_SHAPE_LIMITS.maxObservations
  ) {
    throw new Error('invalid input');
  }
  const grouped = new Map<
    string,
    { path: readonly string[]; expectations: Set<I18nextLookupExpectation> }
  >();
  let pathCharacters = 0;

  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) throw new Error('invalid input');
    const observation = observations[i] as unknown;
    if (!isPlainObject(observation)) throw new Error('invalid input');
    const { path, expectation } = observation;
    if (typeof expectation !== 'string' || !VALID_EXPECTATIONS.has(expectation)) {
      throw new Error('invalid input');
    }
    if (
      !Array.isArray(path) ||
      path.length === 0 ||
      path.length > I18NEXT_OBJECT_SHAPE_LIMITS.maxPathDepth
    ) {
      throw new Error('invalid path');
    }
    const normalizedPath: string[] = [];
    for (let j = 0; j < path.length; j++) {
      if (
        !Object.hasOwn(path, j) ||
        typeof path[j] !== 'string' ||
        !path[j] ||
        path[j]!.length > I18NEXT_OBJECT_SHAPE_LIMITS.maxPathSegmentLength
      ) {
        throw new Error('invalid path');
      }
      pathCharacters += path[j]!.length;
      normalizedPath.push(path[j]!);
    }
    if (pathCharacters > I18NEXT_OBJECT_SHAPE_LIMITS.maxTotalPathCharacters) {
      throw new Error('resource limit');
    }
    const key = JSON.stringify(normalizedPath);
    let entry = grouped.get(key);
    if (!entry) {
      entry = { path: normalizedPath, expectations: new Set() };
      grouped.set(key, entry);
    }
    entry.expectations.add(expectation as I18nextLookupExpectation);
  }

  return grouped;
}

function lookupPath(tree: ResourceObject, path: readonly string[]): LookupOutcome {
  let current: ResourceValue = tree;
  for (let i = 0; i < path.length; i++) {
    const shape = getValueShape(current);
    if (shape !== 'object') {
      return {
        kind: 'blocked',
        actual: shape,
        blockingPath: path.slice(0, i),
      };
    }
    const segment = path[i]!;
    const container = current as ResourceObject;
    if (!Object.hasOwn(container, segment)) {
      return { kind: 'missing' };
    }
    current = container[segment]!;
  }
  return { kind: 'found', value: current, shape: getValueShape(current) };
}

export function compareI18nextObjectShapes(
  input: I18nextObjectShapeInput,
): I18nextObjectShapeResult {
  if (
    !isPlainObject(input) ||
    typeof input.file !== 'string' ||
    !input.file.trim() ||
    input.file.length > I18NEXT_OBJECT_SHAPE_LIMITS.maxFilePathLength ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean'
  ) {
    throw new Error('invalid input');
  }
  validateTree(input.source);
  validateTree(input.target);
  const grouped = validateObservations(input.observations);

  const diagnostics: I18nextObjectShapeDiagnostic[] = [];
  let sawUnknown = false;

  function append(diagnostic: I18nextObjectShapeDiagnostic): void {
    if (diagnostics.length >= I18NEXT_OBJECT_SHAPE_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    if (diagnostic.code === 'unknown-key') sawUnknown = true;
    diagnostics.push(diagnostic);
  }

  function checkValueExpectation(
    path: readonly string[],
    side: I18nextResourceSide,
    outcome: Extract<LookupOutcome, { kind: 'found' }>,
    expectation: I18nextLookupExpectation,
  ): void {
    if (expectation === 'string' || expectation === 'object') {
      if (outcome.shape !== expectation) {
        append({
          code: 'shape-mismatch',
          path,
          side,
          expected: expectation,
          actual: outcome.shape,
        });
      }
      return;
    }

    if (outcome.shape !== 'array') {
      append({
        code: 'shape-mismatch',
        path,
        side,
        expected: expectation,
        actual: outcome.shape,
      });
      return;
    }

    const items = outcome.value as ResourceArray;
    if (items.length === 0) {
      append({ code: 'empty-array', path, side });
      return;
    }

    if (expectation === 'joined-array') {
      for (let i = 0; i < items.length; i++) {
        const item = items[i]!;
        if (typeof item !== 'string') {
          append({
            code: 'non-string-array-member',
            path,
            side,
            memberIndex: i,
            actual: getValueShape(item),
          });
        }
      }
    }
  }

  const sortedEntries = [...grouped.entries()].sort(([a], [b]) => compareStrings(a, b));
  for (const [, { path, expectations }] of sortedEntries) {
    const orderedExpectations = [...expectations].sort(compareStrings);
    const hasConflict = orderedExpectations.length > 1;
    if (hasConflict) {
      append({
        code: 'conflicting-expectation',
        path,
        expectations: orderedExpectations,
      });
    }

    const sourceOutcome = lookupPath(input.source, path);
    const targetOutcome = lookupPath(input.target, path);

    if (sourceOutcome.kind === 'missing') {
      append({
        code: input.sourceComplete ? 'missing-source-key' : 'unknown-key',
        path,
        side: 'source',
      });
      if (input.sourceComplete) continue;
    }

    if (targetOutcome.kind === 'missing') {
      append({
        code: input.targetComplete ? 'missing-key' : 'unknown-key',
        path,
        side: 'target',
      });
    }

    if (sourceOutcome.kind === 'blocked') {
      append({
        code: 'shape-mismatch',
        path,
        side: 'source',
        expected: 'object',
        actual: sourceOutcome.actual,
        blockingPath: sourceOutcome.blockingPath,
      });
    }

    if (targetOutcome.kind === 'blocked') {
      append({
        code: 'shape-mismatch',
        path,
        side: 'target',
        expected: 'object',
        actual: targetOutcome.actual,
        blockingPath: targetOutcome.blockingPath,
      });
    }

    if (hasConflict) {
      if (
        sourceOutcome.kind === 'found' &&
        targetOutcome.kind === 'found' &&
        sourceOutcome.shape !== targetOutcome.shape
      ) {
        append({
          code: 'shape-mismatch',
          path,
          side: 'pair',
          expected: sourceOutcome.shape,
          actual: targetOutcome.shape,
        });
      }
      continue;
    }

    const expectation = orderedExpectations[0]!;
    if (sourceOutcome.kind === 'found') {
      checkValueExpectation(path, 'source', sourceOutcome, expectation);
    }
    if (targetOutcome.kind === 'found') {
      checkValueExpectation(path, 'target', targetOutcome, expectation);
    }
  }

  return {
    file: input.file,
    validatorVersion: I18NEXT_OBJECT_SHAPE_VERSION,
    evidenceLevel: 'static_tool',
    status:
      !input.sourceComplete || !input.targetComplete || sawUnknown ? 'inconclusive' : 'checked',
    diagnostics,
  };
}

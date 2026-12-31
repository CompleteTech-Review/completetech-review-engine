/** Bounded offline comparison of required positions in explicit Draft 2020-12 tuple prefixes. */
export const MODEL_TUPLE_REQUIRED_POSITIONS_VERSION = '1.0.0';
export const MODEL_TUPLE_REQUIRED_POSITIONS_DIALECT =
  'https://json-schema.org/draft/2020-12/schema';

export interface ModelTupleRequiredPositionsSnapshot {
  readonly schema: unknown;
  /** Stable caller supplied identity for each prefixItems entry, in schema order. */
  readonly positionIds: readonly string[];
}

export type ModelTupleRequiredPositionsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'reduced-min-items' | 'absent-min-items' | 'removed-position-definition';
      readonly positionId: string;
      readonly path: readonly [{ readonly kind: 'tuple'; readonly index: number }];
      readonly beforeIndex: number;
      readonly afterIndex?: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTupleRequiredPositionsResult {
  readonly validatorVersion: typeof MODEL_TUPLE_REQUIRED_POSITIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTupleRequiredPositionsDiagnostic[];
}

const MAX_WIDTH = 1_000;
const MAX_ID_LENGTH = 128;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function inconclusive(): ModelTupleRequiredPositionsResult {
  return {
    validatorVersion: MODEL_TUPLE_REQUIRED_POSITIONS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function parseSnapshot(
  value: unknown,
): { prefixLength: number; minItems?: number; hasMinItems: boolean } | null {
  if (!record(value) || !record(value.schema) || !Array.isArray(value.positionIds)) return null;
  const schema = value.schema;
  const allowed = ['$schema', 'type', 'prefixItems', 'items', 'minItems', 'maxItems'];
  if (
    Object.keys(schema).some((key) => !allowed.includes(key)) ||
    schema.$schema !== MODEL_TUPLE_REQUIRED_POSITIONS_DIALECT ||
    schema.type !== 'array' ||
    !Array.isArray(schema.prefixItems) ||
    schema.prefixItems.length > MAX_WIDTH ||
    value.positionIds.length !== schema.prefixItems.length ||
    value.positionIds.length > MAX_WIDTH
  )
    return null;
  // Keep the accepted schema surface explicit and reject references/composition at every depth.
  const primitiveTypes = ['string', 'number', 'integer', 'boolean', 'null'];
  const simpleType = (entry: unknown): boolean =>
    record(entry) &&
    Object.keys(entry).length === 1 &&
    typeof entry.type === 'string' &&
    primitiveTypes.includes(entry.type);
  if (!schema.prefixItems.every(simpleType)) return null;
  if (schema.items !== undefined && typeof schema.items !== 'boolean' && !simpleType(schema.items))
    return null;
  const ids = new Set<string>();
  for (const id of value.positionIds) {
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LENGTH || ids.has(id))
      return null;
    ids.add(id);
  }
  let minItems: number | undefined;
  if (schema.minItems !== undefined) {
    if (!Number.isSafeInteger(schema.minItems) || (schema.minItems as number) < 0) return null;
    minItems = schema.minItems as number;
  }
  if (schema.maxItems !== undefined) {
    if (
      !Number.isSafeInteger(schema.maxItems) ||
      (schema.maxItems as number) < 0 ||
      (minItems !== undefined && (schema.maxItems as number) < minItems)
    )
      return null;
  }
  return {
    prefixLength: schema.prefixItems.length,
    hasMinItems: schema.minItems !== undefined,
    ...(minItems === undefined ? {} : { minItems }),
  };
}

/** Compare guarantees only for positions named in both caller supplied snapshots. */
export function compareModelTupleRequiredPositions(
  before: ModelTupleRequiredPositionsSnapshot,
  after: ModelTupleRequiredPositionsSnapshot,
): ModelTupleRequiredPositionsResult {
  const oldSnapshot = parseSnapshot(before);
  const newSnapshot = parseSnapshot(after);
  if (!oldSnapshot || !newSnapshot) return inconclusive();

  const oldGuaranteed = Math.min(oldSnapshot.minItems ?? 0, oldSnapshot.prefixLength);
  const newGuaranteed = Math.min(newSnapshot.minItems ?? 0, newSnapshot.prefixLength);
  const newIndices = new Map(after.positionIds.map((id, index) => [id, index]));
  const diagnostics: ModelTupleRequiredPositionsDiagnostic[] = [];
  before.positionIds.forEach((positionId, beforeIndex) => {
    if (beforeIndex >= oldGuaranteed) return;
    const afterIndex = newIndices.get(positionId);
    if (afterIndex === undefined) {
      diagnostics.push({
        code: 'removed-position-definition',
        positionId,
        path: [{ kind: 'tuple', index: beforeIndex }],
        beforeIndex,
        evidenceLevel: 'model_inferred',
      });
    } else if (afterIndex >= newGuaranteed) {
      diagnostics.push({
        code: newSnapshot.hasMinItems ? 'reduced-min-items' : 'absent-min-items',
        positionId,
        path: [{ kind: 'tuple', index: afterIndex }],
        beforeIndex,
        afterIndex,
        evidenceLevel: 'model_inferred',
      });
    }
  });
  diagnostics.sort((a, b) => {
    if (!('positionId' in a)) return -1;
    if (!('positionId' in b)) return 1;
    return (
      compareStrings(a.positionId, b.positionId) ||
      a.path[0].index - b.path[0].index ||
      compareStrings(a.code, b.code)
    );
  });
  return {
    validatorVersion: MODEL_TUPLE_REQUIRED_POSITIONS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

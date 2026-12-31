import { describe, expect, it } from 'vitest';
import {
  MODEL_TUPLE_REQUIRED_POSITIONS_DIALECT as dialect,
  compareModelTupleRequiredPositions,
  type ModelTupleRequiredPositionsSnapshot,
} from '../src/model-tuple-required-positions.js';

const snapshot = (
  ids: readonly string[],
  options: { minItems?: number; maxItems?: number; extra?: Record<string, unknown> } = {},
): ModelTupleRequiredPositionsSnapshot => ({
  positionIds: ids,
  schema: {
    $schema: dialect,
    type: 'array',
    prefixItems: ids.map(() => ({ type: 'string' })),
    ...(options.minItems === undefined ? {} : { minItems: options.minItems }),
    ...(options.maxItems === undefined ? {} : { maxItems: options.maxItems }),
    ...options.extra,
  },
});

describe('model tuple required positions', () => {
  it('distinguishes a reduced minimum from an absent minimum and preserves schema paths', () => {
    const before = snapshot(['first', 'second', 'third'], { minItems: 3 });
    expect(
      compareModelTupleRequiredPositions(
        before,
        snapshot(['first', 'second', 'third'], { minItems: 1 }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'reduced-min-items',
        positionId: 'second',
        path: [{ kind: 'tuple', index: 1 }],
        beforeIndex: 1,
        afterIndex: 1,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'reduced-min-items',
        positionId: 'third',
        path: [{ kind: 'tuple', index: 2 }],
        beforeIndex: 2,
        afterIndex: 2,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(
      compareModelTupleRequiredPositions(before, snapshot(['first', 'second', 'third']))
        .diagnostics[0],
    ).toMatchObject({ code: 'absent-min-items', positionId: 'first' });
  });

  it('uses stable identities across reordered prefixes and ignores a newly optional tail', () => {
    const before = snapshot(['alpha', 'beta'], { minItems: 2 });
    const reordered = snapshot(['beta', 'alpha', 'tail'], { minItems: 1 });
    expect(compareModelTupleRequiredPositions(before, reordered).diagnostics).toEqual([
      {
        code: 'reduced-min-items',
        positionId: 'alpha',
        path: [{ kind: 'tuple', index: 1 }],
        beforeIndex: 0,
        afterIndex: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(
      compareModelTupleRequiredPositions(
        snapshot(['alpha'], { minItems: 1 }),
        snapshot(['alpha', 'optional'], { minItems: 1 }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports a removed definition, accepts minimums beyond the prefix, and clears after correction', () => {
    const before = snapshot(['one', 'two'], { minItems: 2 });
    expect(
      compareModelTupleRequiredPositions(before, snapshot(['one'], { minItems: 2 })).diagnostics,
    ).toMatchObject([{ code: 'removed-position-definition', positionId: 'two', beforeIndex: 1 }]);
    expect(
      compareModelTupleRequiredPositions(
        snapshot(['one'], { minItems: 4 }),
        snapshot(['one'], { minItems: 4 }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compareModelTupleRequiredPositions(before, snapshot(['one', 'two'], { minItems: 2 }))
        .diagnostics,
    ).toEqual([]);
  });

  it('returns only inconclusive for malformed snapshots, references, and impossible ranges', () => {
    const valid = snapshot(['one'], { minItems: 1 });
    const malformed: unknown[] = [
      null,
      { ...valid, positionIds: ['duplicate', 'duplicate'] },
      { ...valid, positionIds: [] },
      { ...valid, schema: { ...(valid.schema as object), $ref: '#/$defs/Tuple' } },
      snapshot(['one'], { minItems: 3, maxItems: 2 }),
      snapshot(['one'], { minItems: -1 }),
      snapshot(['one'], { extra: { description: 'private sample-like content' } }),
    ];
    for (const candidate of malformed) {
      const result = compareModelTupleRequiredPositions(
        valid,
        candidate as ModelTupleRequiredPositionsSnapshot,
      );
      expect(result.status).toBe('inconclusive');
      expect(result.diagnostics).toEqual([
        { code: 'inconclusive', evidenceLevel: 'model_inferred' },
      ]);
    }
  });
});

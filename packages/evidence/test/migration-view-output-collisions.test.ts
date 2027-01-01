import { describe, expect, it } from 'vitest';
import {
  compareMigrationViewOutputCollisions,
  type ViewOutputProjection,
} from '../src/migration-view-output-collisions.js';

const p = (
  position: number,
  outputName: string,
  relation: string,
  schema = 'public',
  view = 'report',
): ViewOutputProjection => ({
  schema,
  view,
  position,
  outputName,
  source: { schema: 'data', relation, column: 'value' },
});
const inventory = (...projections: ViewOutputProjection[]) => ({ complete: true, projections });

describe('migration view output collisions', () => {
  it('reports every new affected position, including aliases from different relations and three-way collisions', () => {
    const result = compareMigrationViewOutputCollisions({
      before: inventory(
        p(0, 'left_value', 'left'),
        p(1, 'right_value', 'right'),
        p(2, 'third_value', 'third'),
      ),
      after: inventory(p(0, 'value', 'left'), p(1, 'value', 'right'), p(2, 'value', 'third')),
    });
    expect(result.diagnostics.map((d) => [d.position, d.collidingPositions])).toEqual([
      [0, [0, 1, 2]],
      [1, [0, 1, 2]],
      [2, [0, 1, 2]],
    ]);
    expect(result.provenance.maxEvidenceLevel).toBe('static_tool');
  });

  it('keeps schemas and exact case-sensitive normalized names distinct', () => {
    const result = compareMigrationViewOutputCollisions({
      before: inventory(p(0, 'A', 'one'), p(1, 'b', 'two'), p(0, 'A', 'three', 'other')),
      after: inventory(p(0, 'A', 'one'), p(1, 'a', 'two'), p(0, 'A', 'three', 'other')),
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('does not report harmless reordering or a duplicate that already existed', () => {
    const result = compareMigrationViewOutputCollisions({
      before: inventory(p(0, 'dup', 'one'), p(1, 'dup', 'two'), p(2, 'solo', 'three')),
      after: inventory(p(1, 'dup', 'one'), p(0, 'dup', 'two'), p(2, 'solo', 'three')),
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('reports newly joined positions in an existing duplicate group', () => {
    const result = compareMigrationViewOutputCollisions({
      before: inventory(p(0, 'dup', 'one'), p(1, 'dup', 'two')),
      after: inventory(p(0, 'dup', 'one'), p(1, 'dup', 'two'), p(2, 'dup', 'three')),
    });
    expect(result.diagnostics.map((d) => d.position)).toEqual([2]);
  });

  it('marks incomplete wildcard expansion as uncertain while preserving known collisions', () => {
    const result = compareMigrationViewOutputCollisions({
      before: { complete: false, projections: [p(0, 'one', 'a')] },
      after: { complete: false, projections: [p(0, 'same', 'a'), p(1, 'same', 'b')] },
    });
    expect(result.diagnostics.map((d) => d.position)).toEqual([0, 1]);
    expect(result.uncertainties).toEqual([{ code: 'incomplete-inventory', side: 'both' }]);
    expect(result.provenance.maxEvidenceLevel).toBeUndefined();
  });

  it('requires explicit resolved identifiers and unique positions', () => {
    expect(() =>
      compareMigrationViewOutputCollisions({
        before: inventory(),
        after: { complete: true, projections: [{ ...p(0, 'x', 'a'), outputName: '' }] },
      }),
    ).toThrow('invalid projection');
    expect(() =>
      compareMigrationViewOutputCollisions({
        before: inventory(),
        after: inventory(p(0, 'x', 'a'), p(0, 'y', 'b')),
      }),
    ).toThrow('duplicate projection position');
  });
});

import { describe, expect, it } from 'vitest';
import {
  compareMigrationSequenceExhaustionDistance,
  type MigrationSequenceExhaustionDistanceInput,
  type SequenceDefinition,
  type SequenceIdentity,
} from '../src/migration-sequence-exhaustion-distance.js';

const source = { path: 'migrations/050_sequence_capacity.sql', line: 8 };
const seq = (
  schema: string,
  name: string,
  values: Partial<Omit<SequenceDefinition, 'schema' | 'name'>> = {},
): SequenceDefinition => ({ schema, name, cycle: 'no-cycle', ...values });
const makeInput = (
  before: readonly SequenceDefinition[],
  after: readonly SequenceDefinition[],
  renames: readonly { from: SequenceIdentity; to: SequenceIdentity }[] = [],
): MigrationSequenceExhaustionDistanceInput => ({
  before: { complete: true, sequences: before },
  after: { complete: true, sequences: after },
  renames,
  sources: [source],
});

describe('migration sequence exhaustion distance', () => {
  it('uses inclusive integer reachability when the endpoint is unreachable', () => {
    const result = compareMigrationSequenceExhaustionDistance(
      makeInput(
        [seq('app', 'orders', { start: '1', increment: '4', maxValue: '12' })],
        [seq('app', 'orders', { start: '1', increment: '4', maxValue: '8' })],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-reachable-capacity-reduced',
        sequence: { schema: 'app', name: 'orders' },
        before: { start: '1', increment: '4', bound: '12', reachableValues: '3' },
        after: { start: '1', increment: '4', bound: '8', reachableValues: '2' },
        sources: [source],
      },
    ]);
  });

  it('handles one-value and descending sequences', () => {
    const result = compareMigrationSequenceExhaustionDistance(
      makeInput(
        [
          seq('app', 'single', { start: '7', increment: '1', maxValue: '7' }),
          seq('app', 'down', { start: '10', increment: '-3', minValue: '-2' }),
        ],
        [
          seq('app', 'single', { start: '7', increment: '1', maxValue: '6' }),
          seq('app', 'down', { start: '10', increment: '-4', minValue: '-2' }),
        ],
      ),
    );
    expect(result.diagnostics).toMatchObject([
      {
        sequence: { name: 'down' },
        before: { reachableValues: '5' },
        after: { reachableValues: '4' },
      },
    ]);
    expect(result.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'missing-sequence-metadata',
        sequence: { schema: 'app', name: 'single' },
        sources: [source],
      },
    ]);
  });

  it('reports reduced count despite compensating start, step and bound changes', () => {
    const result = compareMigrationSequenceExhaustionDistance(
      makeInput(
        [seq('app', 'compensated', { start: '0', increment: '2', maxValue: '100' })],
        [seq('app', 'compensated', { start: '20', increment: '5', maxValue: '105' })],
      ),
    );
    expect(result.diagnostics[0]).toMatchObject({
      before: { reachableValues: '51' },
      after: { reachableValues: '18' },
    });
  });

  it('uses restart in preference to start and follows explicit renames', () => {
    const result = compareMigrationSequenceExhaustionDistance(
      makeInput(
        [seq('old', 'ticket', { start: '1', increment: '1', maxValue: '100' })],
        [seq('new', 'ticket', { start: '1', restart: '50', increment: '1', maxValue: '100' })],
        [{ from: { schema: 'old', name: 'ticket' }, to: { schema: 'new', name: 'ticket' } }],
      ),
    );
    expect(result.diagnostics[0]).toMatchObject({
      sequence: { schema: 'old', name: 'ticket' },
      renamedTo: { schema: 'new', name: 'ticket' },
      before: { reachableValues: '100' },
      after: { reachableValues: '51' },
    });
  });

  it('uses exact arithmetic for very large integers', () => {
    const start = '900719925474099300000000000000000000';
    const result = compareMigrationSequenceExhaustionDistance(
      makeInput(
        [seq('app', 'large', { start, increment: '-7', minValue: '0' })],
        [seq('app', 'large', { start, increment: '-7', minValue: start })],
      ),
    );
    expect(result.diagnostics[0]?.before.reachableValues).toBe(
      '128674275067728471428571428571428572',
    );
    expect(result.diagnostics[0]?.after.reachableValues).toBe('1');
  });

  it('leaves widening with equal or greater reachable capacity quiet', () => {
    const result = compareMigrationSequenceExhaustionDistance(
      makeInput(
        [seq('app', 'steady', { start: '1', increment: '2', maxValue: '9' })],
        [seq('app', 'steady', { start: '1', increment: '2', maxValue: '11' })],
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('returns deterministic inconclusive results for cycling, unknown and incomplete definitions', () => {
    const result = compareMigrationSequenceExhaustionDistance({
      ...makeInput(
        [
          seq('app', 'cycling', { cycle: 'cycle', start: '1', increment: '1', maxValue: '9' }),
          seq('app', 'unknown', { cycle: 'unknown', start: '1', increment: '1', maxValue: '9' }),
          seq('app', 'missing', { start: '1', increment: '1' }),
        ],
        [
          seq('app', 'cycling', { cycle: 'no-cycle', start: '1', increment: '1', maxValue: '9' }),
          seq('app', 'unknown', { cycle: 'no-cycle', start: '1', increment: '1', maxValue: '9' }),
          seq('app', 'missing', { start: '1', increment: '1', maxValue: '9' }),
        ],
      ),
      after: { complete: false, sequences: [] },
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([{ code: 'inconclusive', reason: 'incomplete-inventory' }]);

    const known = compareMigrationSequenceExhaustionDistance(
      makeInput(
        [
          seq('app', 'cycling', { cycle: 'cycle', start: '1', increment: '1', maxValue: '9' }),
          seq('app', 'unknown', { cycle: 'unknown', start: '1', increment: '1', maxValue: '9' }),
          seq('app', 'missing', { start: '1', increment: '1' }),
        ],
        [
          seq('app', 'cycling', { cycle: 'no-cycle', start: '1', increment: '1', maxValue: '9' }),
          seq('app', 'unknown', { cycle: 'no-cycle', start: '1', increment: '1', maxValue: '9' }),
          seq('app', 'missing', { start: '1', increment: '1', maxValue: '9' }),
        ],
      ),
    );
    expect(known.inconclusive.map((item) => [item.sequence?.name, item.reason])).toEqual([
      ['cycling', 'cycling-sequence'],
      ['missing', 'missing-sequence-metadata'],
      ['unknown', 'unknown-cycle-mode'],
    ]);
  });
});

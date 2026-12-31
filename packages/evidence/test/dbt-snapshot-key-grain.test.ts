import { describe, expect, it } from 'vitest';
import { compareDbtSnapshotKeyGrain } from '../src/dbt-snapshot-key-grain.js';

const side = (
  candidateKeys: readonly (readonly string[])[],
  mappings: readonly { sourceColumn: string; snapshotColumn: string }[],
  evidenceComplete = true,
) => ({ candidateKeys, mappings, evidenceComplete });
const snapshot = (
  unique_id: string,
  snapshotIdentity: readonly string[],
  before: ReturnType<typeof side>,
  after: ReturnType<typeof side>,
) => ({ unique_id, snapshotIdentity, before, after });
const compare = (...snapshots: ReturnType<typeof snapshot>[]) =>
  compareDbtSnapshotKeyGrain({ snapshots });

describe('compareDbtSnapshotKeyGrain', () => {
  it('reports a composite source key transition when a component stops mapping into retained identity', () => {
    const result = compare(
      snapshot(
        'snapshot.pkg.orders',
        ['order_id', 'tenant_id'],
        side(
          [['id', 'tenant']],
          [
            { sourceColumn: 'id', snapshotColumn: 'order_id' },
            { sourceColumn: 'tenant', snapshotColumn: 'tenant_id' },
          ],
        ),
        side([['id', 'tenant']], [{ sourceColumn: 'id', snapshotColumn: 'order_id' }]),
      ),
    );
    expect(result.findings).toEqual([
      {
        unique_id: 'snapshot.pkg.orders',
        code: 'source-grain-no-longer-covered',
        previouslyCoveredKeys: [['id', 'tenant']],
        currentCoveredKeys: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('accepts explicit renamed-column mappings and an alternative key that still fits', () => {
    const result = compare(
      snapshot(
        'snapshot.pkg.events',
        ['event_key', 'account_key'],
        side(
          [['event_id', 'account_id']],
          [
            { sourceColumn: 'event_id', snapshotColumn: 'event_key' },
            { sourceColumn: 'account_id', snapshotColumn: 'account_key' },
          ],
        ),
        side(
          [['event_id', 'account_id'], ['account_id']],
          [
            { sourceColumn: 'event_id', snapshotColumn: 'event_key' },
            { sourceColumn: 'account_id', snapshotColumn: 'account_key' },
          ],
        ),
      ),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not infer a key from names and reports missing or incomplete grain evidence', () => {
    const result = compare(
      snapshot(
        'snapshot.pkg.absent',
        ['id'],
        side([['id']], [{ sourceColumn: 'id', snapshotColumn: 'id' }]),
        side([], []),
      ),
      snapshot(
        'snapshot.pkg.partial',
        ['id'],
        side([['id']], [{ sourceColumn: 'id', snapshotColumn: 'id' }]),
        side([['id']], [{ sourceColumn: 'id', snapshotColumn: 'id' }], false),
      ),
      snapshot(
        'snapshot.pkg.renamed',
        ['id'],
        side([['source_id']], []),
        side([['renamed_id']], []),
      ),
    );
    expect(result.findings).toEqual([]);
    expect(
      result.diagnostics.map(({ unique_id, code, side: at }) => [unique_id, code, at]),
    ).toEqual([
      ['snapshot.pkg.absent', 'missing-grain-evidence', 'after'],
      ['snapshot.pkg.partial', 'incomplete-grain-evidence', 'after'],
    ]);
  });

  it('sorts keys, findings and diagnostics independent of input order', () => {
    const a = snapshot(
      'snapshot.pkg.z',
      ['id'],
      side([['old']], [{ sourceColumn: 'old', snapshotColumn: 'id' }]),
      side([['new']], []),
    );
    const b = snapshot(
      'snapshot.pkg.a',
      ['id'],
      side([], []),
      side([['id']], [{ sourceColumn: 'id', snapshotColumn: 'id' }]),
    );
    expect(compare(a, b)).toEqual(compare(b, a));
    expect(compare(a, b).findings.map((item) => item.unique_id)).toEqual(['snapshot.pkg.z']);
    expect(compare(a, b).diagnostics.map((item) => item.unique_id)).toEqual(['snapshot.pkg.a']);
    const ordered = snapshot(
      'snapshot.pkg.composite',
      ['left_id', 'right_id'],
      side(
        [['left', 'right']],
        [
          { sourceColumn: 'left', snapshotColumn: 'left_id' },
          { sourceColumn: 'right', snapshotColumn: 'right_id' },
        ],
      ),
      side([['replacement']], []),
    );
    const reversed = snapshot(
      'snapshot.pkg.composite',
      ['right_id', 'left_id'],
      side(
        [['right', 'left']],
        [
          { sourceColumn: 'right', snapshotColumn: 'right_id' },
          { sourceColumn: 'left', snapshotColumn: 'left_id' },
        ],
      ),
      side([['replacement']], []),
    );
    expect(compare(ordered)).toEqual(compare(reversed));
  });

  it('rejects malformed, duplicate and unbounded normalized inputs', () => {
    const good = snapshot(
      'snapshot.pkg.one',
      ['id'],
      side([['id']], [{ sourceColumn: 'id', snapshotColumn: 'id' }]),
      side([['other']], []),
    );
    expect(() => compare({ ...good, snapshotIdentity: ['id', 'id'] })).toThrow(
      'invalid normalized',
    );
    expect(() => compare({ ...good, before: side([['id', 'id']], []) })).toThrow(
      'invalid normalized',
    );
    expect(() =>
      compare({
        ...good,
        after: side(
          [['id']],
          [
            { sourceColumn: 'id', snapshotColumn: 'id' },
            { sourceColumn: 'id', snapshotColumn: 'other' },
          ],
        ),
      }),
    ).toThrow('invalid normalized');
    expect(() => compare(good, good)).toThrow('invalid normalized');
    expect(() =>
      compare(
        ...Array.from({ length: 1001 }, (_, index) => ({
          ...good,
          unique_id: `snapshot.pkg.${index}`,
        })),
      ),
    ).toThrow('invalid normalized');
  });
});

import { describe, expect, it } from 'vitest';
import { compareDbtSnapshotStrategy } from '../src/dbt-snapshot-strategy.js';

type Snapshot = Record<string, unknown>;
const snapshot = (unique_id: string, strategy: Snapshot, columns?: string[], complete = true) => ({
  unique_id,
  strategy,
  ...(columns === undefined ? {} : { columns: { names: columns, complete } }),
});
const manifest = (...snapshots: Snapshot[]) => ({ snapshots });
const compare = (base: unknown, head: unknown) =>
  compareDbtSnapshotStrategy({ base: base as never, head: head as never });

describe('dbt snapshot strategy comparison', () => {
  it('matches qualified IDs across package collisions and ignores new snapshots', () => {
    const result = compare(
      manifest(
        snapshot('snapshot.alpha.orders', { type: 'timestamp', updatedAtIdentity: 'updated_at' }),
        snapshot('snapshot.beta.orders', { type: 'timestamp', updatedAtIdentity: 'updated_at' }),
      ),
      manifest(
        snapshot('snapshot.alpha.orders', { type: 'timestamp', updatedAtIdentity: 'changed_at' }),
        snapshot('snapshot.beta.orders', { type: 'timestamp', updatedAtIdentity: 'updated_at' }),
        snapshot('snapshot.alpha.new', { type: 'check', checkColumnIdentities: ['status'] }),
      ),
    );
    expect(result.findings).toEqual([
      {
        code: 'timestamp-column-changed',
        snapshot_id: 'snapshot.alpha.orders',
        base_updated_at: 'updated_at',
        head_updated_at: 'changed_at',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports strategy switches and removed check columns independent of ordering', () => {
    const result = compare(
      manifest(
        snapshot('snapshot.pkg.switching', { type: 'timestamp', updatedAtIdentity: 'modified' }),
        snapshot('snapshot.pkg.checks', { type: 'check', checkColumnIdentities: ['b', 'a', 'c'] }),
      ),
      manifest(
        snapshot('snapshot.pkg.switching', { type: 'check', checkColumnIdentities: ['modified'] }),
        snapshot('snapshot.pkg.checks', { type: 'check', checkColumnIdentities: ['c', 'b'] }),
      ),
    );
    expect(result.findings).toEqual([
      {
        code: 'check-column-removed',
        snapshot_id: 'snapshot.pkg.checks',
        column_identity: 'a',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'strategy-changed',
        snapshot_id: 'snapshot.pkg.switching',
        base_strategy: 'timestamp',
        head_strategy: 'check',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('compares all-column selection to a subset only with a complete base inventory', () => {
    const head = manifest(
      snapshot('snapshot.pkg.known', { type: 'check', checkColumnIdentities: ['id'] }),
      snapshot('snapshot.pkg.unknown', { type: 'check', checkColumnIdentities: ['id'] }),
    );
    const result = compare(
      manifest(
        snapshot('snapshot.pkg.known', { type: 'all' }, ['id', 'status', 'updated_at']),
        snapshot('snapshot.pkg.unknown', { type: 'all' }, ['id', 'status'], false),
      ),
      head,
    );
    expect(result.findings).toEqual([
      {
        code: 'check-column-removed',
        snapshot_id: 'snapshot.pkg.known',
        column_identity: 'status',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'check-column-removed',
        snapshot_id: 'snapshot.pkg.known',
        column_identity: 'updated_at',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'strategy-changed',
        snapshot_id: 'snapshot.pkg.known',
        base_strategy: 'all',
        head_strategy: 'check',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'strategy-changed',
        snapshot_id: 'snapshot.pkg.unknown',
        base_strategy: 'all',
        head_strategy: 'check',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'uncomparable-snapshot-strategy',
        snapshot_id: 'snapshot.pkg.unknown',
        side: 'base',
        reason: 'incomplete-column-inventory',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('surfaces dynamic settings and rejects duplicate IDs', () => {
    const dynamic = compare(
      manifest(snapshot('snapshot.pkg.dynamic', { type: 'dynamic' })),
      manifest(
        snapshot('snapshot.pkg.dynamic', { type: 'timestamp', updatedAtIdentity: 'updated_at' }),
      ),
    );
    expect(dynamic.findings).toEqual([]);
    expect(dynamic.diagnostics).toEqual([
      {
        code: 'uncomparable-snapshot-strategy',
        snapshot_id: 'snapshot.pkg.dynamic',
        side: 'base',
        reason: 'dynamic-strategy',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(() =>
      compare(
        manifest(
          snapshot('snapshot.pkg.dup', { type: 'all' }),
          snapshot('snapshot.pkg.dup', { type: 'all' }),
        ),
        manifest(),
      ),
    ).toThrow(/duplicate dbt snapshot unique_id/);
  });
});

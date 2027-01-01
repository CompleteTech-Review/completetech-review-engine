import { describe, expect, it } from 'vitest';
import {
  compareMigrationViewColumnOriginDrift,
  type MigrationViewColumnOriginDriftInput,
  type ViewColumnOriginEntry,
} from '../src/migration-view-column-origin-drift.js';

const direct = (id: string, schema = 'sales', name = 'orders', columnId = 'c1', column = 'id') => ({
  kind: 'direct' as const,
  source: { relation: { id, kind: 'table' as const, schema, name }, columnId, column },
});
const col = (
  name: string,
  ordinal: number,
  type: string,
  binding: ReturnType<typeof direct>,
): ViewColumnOriginEntry => ({ name, ordinal, type, origin: binding });
const make = (
  beforeCols: ViewColumnOriginEntry[],
  afterCols = beforeCols,
): MigrationViewColumnOriginDriftInput => ({
  before: {
    complete: true,
    views: [
      {
        schema: 'public',
        view: 'v',
        complete: true,
        source: { path: 'migrations/001.sql', line: 10 },
        columns: beforeCols,
      },
    ],
  },
  after: {
    complete: true,
    views: [
      {
        schema: 'public',
        view: 'v',
        complete: true,
        source: { path: 'migrations/002.sql', line: 20 },
        columns: afterCols,
      },
    ],
  },
});

describe('migration view column origin drift', () => {
  it('reports rewired direct origins for fixed output name, ordinal, and type', () => {
    const result = compareMigrationViewColumnOriginDrift(
      make(
        [col('id', 1, 'text', direct('rel-old'))],
        [col('id', 1, 'text', direct('rel-new', 'archive'))],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'rewired-view-output',
        view: { schema: 'public', view: 'v' },
        output: 'id',
        ordinal: 1,
        previousOrigin: direct('rel-old').source,
        nextOrigin: direct('rel-new', 'archive').source,
        previousSource: { path: 'migrations/001.sql', line: 10 },
        nextSource: { path: 'migrations/002.sql', line: 20 },
      },
    ]);
  });

  it('ignores aliases and display renames when stable relation and column identities match', () => {
    expect(
      compareMigrationViewColumnOriginDrift(
        make(
          [col('id', 1, 'text', direct('stable', 'old_schema', 'old_name'))],
          [col('id', 1, 'text', direct('stable', 'new_schema', 'new_name'))],
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('detects swapped same-typed fields but ignores reordering alone', () => {
    const a = col('a', 1, 'text', direct('ra', 's', 't', 'ca', 'a'));
    const b = col('b', 2, 'text', direct('rb', 's', 't', 'cb', 'b'));
    expect(
      compareMigrationViewColumnOriginDrift(
        make(
          [a, b],
          [
            { ...b, ordinal: 1 },
            { ...a, ordinal: 2 },
          ],
        ),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compareMigrationViewColumnOriginDrift(
        make([a, b], [{ ...a, origin: direct('rb', 's', 't', 'cb', 'b') }, b]),
      ).diagnostics,
    ).toHaveLength(1);
  });

  it('treats same relation names in different schemas as different stable origins', () => {
    const result = compareMigrationViewColumnOriginDrift(
      make(
        [col('id', 1, 'text', direct('a', 'schema_a', 't'))],
        [col('id', 1, 'text', direct('b', 'schema_b', 't'))],
      ),
    );
    expect(result.diagnostics).toHaveLength(1);
  });

  it('leaves changed shape, computed expressions, unresolved bindings, and ambiguous gaps inconclusive', () => {
    const old = col('id', 1, 'text', direct('old'));
    expect(
      compareMigrationViewColumnOriginDrift(make([old], [col('id', 2, 'text', direct('new'))]))
        .diagnostics,
    ).toEqual([]);
    expect(
      compareMigrationViewColumnOriginDrift(make([old], [{ ...old, origin: { kind: 'computed' } }]))
        .diagnostics,
    ).toEqual([]);
    expect(
      compareMigrationViewColumnOriginDrift(
        make([old], [{ ...old, origin: { kind: 'unresolved' } }]),
      ).diagnostics,
    ).toEqual([]);
    expect(() => compareMigrationViewColumnOriginDrift(make([old], [old, old]))).toThrow(
      'duplicate column',
    );
  });
});

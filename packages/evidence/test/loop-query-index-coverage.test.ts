import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_INDEX_COVERAGE_VERSION,
  compareLoopQueryIndexCoverage,
  type LoopQueryIndexCoverageSnapshot,
  type LoopQueryIndexSite,
} from '../src/loop-query-index-coverage.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  file: string,
  line: number,
  multiplicity: 'single' | 'repeated' | 'unknown',
  schema: string,
  relation: string,
  equalityColumns: string[],
): LoopQueryIndexSite => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file,
  line,
  multiplicity,
  schema,
  relation,
  equalityColumns,
});
const ordinary = (schema: string, relation: string, name: string, columns: string[]) => ({
  schema,
  relation,
  name,
  kind: 'ordinary' as const,
  columns,
});
const snapshot = (
  sites: LoopQueryIndexSite[],
  indexes: LoopQueryIndexCoverageSnapshot['indexes'],
): LoopQueryIndexCoverageSnapshot => ({ complete: true, sites, indexes });
const compare = (before: LoopQueryIndexCoverageSnapshot, after: LoopQueryIndexCoverageSnapshot) =>
  compareLoopQueryIndexCoverage({ before, after });

const beforeSite = site('fn', 'read', 'load', 'src/a.ts', 4, 'repeated', 'public', 'items', [
  'tenant_id',
]);
const afterSite = { ...beforeSite, file: 'src/moved.ts', line: 30 };
const oldIndex = ordinary('public', 'items', 'items_tenant_created_idx', [
  'tenant_id',
  'created_at',
]);

describe('loop query index coverage', () => {
  it('reports a lost composite leading prefix after index columns are reordered', () => {
    const result = compare(
      snapshot([beforeSite], [oldIndex]),
      snapshot(
        [afterSite],
        [ordinary('public', 'items', 'items_created_tenant_idx', ['created_at', 'tenant_id'])],
      ),
    );
    expect(result).toMatchObject({
      validatorVersion: LOOP_QUERY_INDEX_COVERAGE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'index-prefix-coverage-lost',
          functionIdentity: 'fn',
          siteIdentity: 'read',
          before: { file: 'src/a.ts', line: 4, coveredPrefixLength: 1 },
          after: { file: 'src/moved.ts', line: 30, coveredPrefixLength: 0 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report loss when another ordinary index preserves the prefix', () => {
    const result = compare(
      snapshot([beforeSite], [oldIndex]),
      snapshot(
        [afterSite],
        [
          ordinary('public', 'items', 'reordered', ['created_at', 'tenant_id']),
          ordinary('public', 'items', 'alternate', ['tenant_id', 'created_at', 'id']),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps schemas separate for same named relations', () => {
    const other = ordinary('archive', 'items', 'archive_idx', ['created_at', 'tenant_id']);
    const result = compare(
      snapshot([beforeSite], [oldIndex]),
      snapshot([{ ...afterSite, schema: 'archive' }], [other]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores single reads and sites with changed stable identities', () => {
    const single = { ...beforeSite, multiplicity: 'single' as const };
    const result = compare(
      snapshot([single], [oldIndex]),
      snapshot(
        [
          { ...afterSite, multiplicity: 'single' },
          { ...afterSite, siteIdentity: 'new-read' },
        ],
        [],
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive when unsupported index metadata could change the result', () => {
    for (const kind of ['partial', 'expression', 'unknown'] as const) {
      const unsupported = { schema: 'public', relation: 'items', name: `${kind}_idx`, kind };
      const result = compare(
        snapshot([beforeSite], [oldIndex]),
        snapshot([afterSite], [unsupported]),
      );
      expect(result.status).toBe('inconclusive');
      expect(result.diagnostics).toEqual([{ code: 'inconclusive' }]);
    }
  });

  it('does not report a loss when source locations change but identities remain stable', () => {
    const result = compare(snapshot([beforeSite], [oldIndex]), snapshot([afterSite], [oldIndex]));
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import { compareLoopQueryEmptyBatchWork } from '../src/loop-query-empty-batch-work.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  line: number,
  emptyBatchCount: number,
  emptyBatchCalls: number,
  emptyInputBehavior: 'no-work' | 'work-required' | 'unknown' = 'no-work',
  multiplicity: 'unknown' | 'single' | 'repeated' = 'repeated',
) => ({
  functionIdentity,
  siteIdentity,
  functionName: 'loadGroups',
  file: 'src/groups.ts',
  line,
  multiplicity,
  emptyBatchCount,
  emptyBatchCalls,
  emptyInputBehavior,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryEmptyBatchWork({ before: before as never, after: after as never });

describe('loop query empty-batch work', () => {
  it('reports more calls on comparable proven empty batches in a sparse workload', () => {
    expect(
      compare(
        snapshot(site('groups', 'retained-query', 12, 4, 0)),
        snapshot(site('groups', 'retained-query', 24, 4, 4)),
      ),
    ).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'empty-batch-calls-increased',
          functionIdentity: 'groups',
          siteIdentity: 'retained-query',
          before: { emptyBatchCount: 4, calls: 0 },
          after: { emptyBatchCount: 4, calls: 4 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('keeps an all-populated workload clean', () => {
    expect(
      compare(
        snapshot(site('groups', 'retained-query', 12, 0, 0)),
        snapshot(site('groups', 'retained-query', 24, 0, 0)),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('keeps a removed guard clean when upstream filtering prevents empty invocations', () => {
    expect(
      compare(
        snapshot(site('groups', 'retained-query', 12, 4, 0)),
        snapshot(site('groups', 'retained-query', 24, 4, 0)),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('ignores unrelated sites and sites that are not repeated in both revisions', () => {
    expect(
      compare(
        snapshot(site('groups', 'retained-query', 12, 2, 0)),
        snapshot(
          site('groups', 'retained-query', 24, 2, 2),
          site('other', 'other-query', 30, 2, 2),
        ),
      ).diagnostics,
    ).toHaveLength(1);
    expect(
      compare(
        snapshot(site('groups', 'retained-query', 12, 2, 0)),
        snapshot(site('groups', 'retained-query', 24, 2, 2, 'no-work', 'single')),
      ).diagnostics,
    ).toEqual([]);
  });

  it('keeps unknown behavior or mismatched empty inputs inconclusive', () => {
    expect(
      compare(
        snapshot(site('groups', 'retained-query', 12, 2, 0)),
        snapshot(site('groups', 'retained-query', 24, 2, 2, 'unknown')),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    expect(
      compare(
        snapshot(site('groups', 'retained-query', 12, 2, 0)),
        snapshot(site('groups', 'retained-query', 24, 3, 2)),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    expect(
      compare(snapshot(site('groups', 'retained-query', 12, 2, 0)), {
        complete: false,
        sites: [site('groups', 'retained-query', 24, 2, 2)],
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('does not claim work is avoidable without a caller-proven no-work contract', () => {
    expect(
      compare(
        snapshot(site('groups', 'retained-query', 12, 2, 0, 'work-required')),
        snapshot(site('groups', 'retained-query', 24, 2, 2, 'work-required')),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });
});

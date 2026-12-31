import { describe, expect, it } from 'vitest';
import { compareDbtTestTimeWindows } from '../src/dbt-test-time-window.js';

const duration = (count: number, unit = 'day') => ({ count, unit });
const source = (source_id: string, retention: unknown) => ({ source_id, retention });
const check = (
  test_id: string,
  check_id: string,
  source_ids: string[],
  lookback: unknown,
  inherited_filter: 'known' | 'unknown' = 'known',
) => ({ test_id, check_id, source_ids, lookback, inherited_filter });
const inventory = (sources: unknown[], tests: unknown[]) => ({ sources, tests });
const compare = (before: unknown, after: unknown) =>
  compareDbtTestTimeWindows({ before: before as never, after: after as never });

describe('dbt test time window comparison', () => {
  it('reports only newly uncovered retained duration after a complete test shortens', () => {
    const result = compare(
      inventory(
        [source('source.pkg.events', duration(90))],
        [check('test.events', 'not_null:event_id', ['source.pkg.events'], duration(90))],
      ),
      inventory(
        [source('source.pkg.events', duration(90))],
        [check('test.events', 'not_null:event_id', ['source.pkg.events'], duration(30))],
      ),
    );
    expect(result.findings).toEqual([
      {
        code: 'retention-window-uncovered',
        source_id: 'source.pkg.events',
        test_id: 'test.events',
        check_id: 'not_null:event_id',
        newly_uncovered_minutes: 86400,
        before_covered_minutes: 129600,
        after_covered_minutes: 43200,
        retention_minutes: 129600,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('uses exact horizon equality and overlapping same-identity checks', () => {
    const result = compare(
      inventory(
        [source('source.pkg.events', duration(30))],
        [check('test.old', 'accepted:events', ['source.pkg.events'], duration(30))],
      ),
      inventory(
        [source('source.pkg.events', duration(30))],
        [
          check('test.short', 'accepted:events', ['source.pkg.events'], duration(10)),
          check('test.overlap', 'accepted:events', ['source.pkg.events'], duration(30)),
        ],
      ),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not let a different check identity preserve coverage', () => {
    const result = compare(
      inventory(
        [source('source.pkg.events', duration(60))],
        [check('test.old', 'unique:event_id', ['source.pkg.events'], duration(60))],
      ),
      inventory(
        [source('source.pkg.events', duration(60))],
        [check('test.new', 'not_null:event_id', ['source.pkg.events'], duration(10))],
      ),
    );
    expect(result.findings[0]).toMatchObject({
      test_id: 'test.old',
      check_id: 'unique:event_id',
      newly_uncovered_minutes: 86400,
    });
  });

  it('marks unknown inherited filters inconclusive and respects shortened retention', () => {
    const result = compare(
      inventory(
        [source('source.pkg.events', duration(90))],
        [check('test.events', 'accepted:events', ['source.pkg.events'], duration(90))],
      ),
      inventory(
        [source('source.pkg.events', duration(20))],
        [check('test.events', 'accepted:events', ['source.pkg.events'], duration(30), 'unknown')],
      ),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-inherited-filter',
        source_id: 'source.pkg.events',
        test_id: 'test.events',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('sorts reordered records deterministically and rejects malformed or incomplete inputs', () => {
    const sources = [source('source.pkg.z', duration(20)), source('source.pkg.a', duration(20))];
    const oldTests = [
      check('test.z', 'check:z', ['source.pkg.z'], duration(20)),
      check('test.a', 'check:a', ['source.pkg.a'], duration(20)),
    ];
    const newTests = [
      check('test.z', 'check:z', ['source.pkg.z'], duration(10)),
      check('test.a', 'check:a', ['source.pkg.a'], duration(10)),
    ];
    const a = compare(inventory(sources, oldTests), inventory(sources, newTests));
    const b = compare(
      inventory(sources.toReversed(), oldTests.toReversed()),
      inventory(sources.toReversed(), newTests.toReversed()),
    );
    expect(a).toEqual(b);
    expect(a.findings.map(({ source_id }) => source_id)).toEqual(['source.pkg.a', 'source.pkg.z']);
    expect(() =>
      compare(
        inventory([source('source.pkg.a', duration(1))], []),
        inventory(
          [source('source.pkg.a', duration(1))],
          [check('test.orphan', 'check:a', ['source.pkg.missing'], duration(1))],
        ),
      ),
    ).toThrow('invalid dbt test time window input');
    expect(() =>
      compare(
        inventory([source('source.pkg.a', { count: 0, unit: 'day' })], []),
        inventory([], []),
      ),
    ).toThrow('invalid dbt test time window input');
    expect(() =>
      compare(
        inventory(
          [source('source.pkg.a', duration(1))],
          [check('test.a', 'check:a', ['source.pkg.a'], duration(1))],
        ),
        inventory(
          [source('source.pkg.a', duration(1))],
          [check('test.a', 'check:a', ['source.pkg.a'], duration(1))],
        ),
      ),
    ).not.toThrow();
  });
});

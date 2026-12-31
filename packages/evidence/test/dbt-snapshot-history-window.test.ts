import { describe, expect, it } from 'vitest';
import { reviewDbtSnapshotHistoryWindow } from '../src/dbt-snapshot-history-window.js';

const node = (
  unique_id: string,
  hard_deletes: string | undefined,
  line: number,
  enabled = true,
  file = 'snapshots.yml',
): {
  unique_id: string;
  enabled: boolean;
  hard_deletes?: string;
  source: { file: string; line: number };
  invalidate_hard_deletes?: boolean;
} => ({
  unique_id,
  enabled,
  ...(hard_deletes === undefined ? {} : { hard_deletes }),
  source: { file, line },
});
const compare = (before: ReturnType<typeof node>[], after: ReturnType<typeof node>[]) =>
  reviewDbtSnapshotHistoryWindow({ before: { nodes: before }, after: { nodes: after } });

describe('reviewDbtSnapshotHistoryWindow', () => {
  it('reports the precise new_record to invalidate transition and its locations', () => {
    expect(
      compare(
        [node('snapshot.pkg.daily', 'new_record', 4, true, 'old.yml')],
        [node('snapshot.pkg.daily', 'invalidate', 9, true, 'new.yml')],
      ).assessments,
    ).toEqual([
      {
        unique_id: 'snapshot.pkg.daily',
        status: 'distinct-record-lost',
        beforeMode: 'new_record',
        afterMode: 'invalidate',
        beforeSource: { file: 'old.yml', line: 4 },
        afterSource: { file: 'new.yml', line: 9 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps reverse transitions distinct and does not report them as a loss', () => {
    expect(
      compare(
        [node('snapshot.pkg.daily', 'invalidate', 1)],
        [node('snapshot.pkg.daily', 'new_record', 2)],
      ).assessments[0]?.status,
    ).toBe('reverse-transition');
  });

  it.each([
    ['new_record', 'ignore', 'distinct-record-lost'],
    ['invalidate', 'ignore', 'deletion-tracking-lost'],
    ['ignore', 'new_record', 'deletion-tracking-enabled'],
    ['ignore', 'invalidate', 'deletion-tracking-enabled'],
    ['ignore', 'ignore', 'unchanged'],
    ['invalidate', 'invalidate', 'unchanged'],
    ['new_record', 'new_record', 'unchanged'],
  ])('classifies %s to %s as %s', (before, after, status) => {
    expect(
      compare([node('snapshot.pkg.daily', before, 1)], [node('snapshot.pkg.daily', after, 2)])
        .assessments[0],
    ).toMatchObject({ status, beforeMode: before, afterMode: after });
  });

  it('ignores disabled sides and leaves legacy or unknown modes inconclusive', () => {
    const result = compare(
      [
        node('snapshot.pkg.disabled', 'new_record', 1),
        { ...node('snapshot.pkg.legacy', undefined, 2), invalidate_hard_deletes: true },
        node('snapshot.pkg.unknown', 'future-mode', 3),
      ],
      [
        node('snapshot.pkg.disabled', 'invalidate', 4, false),
        node('snapshot.pkg.legacy', 'invalidate', 5),
        node('snapshot.pkg.unknown', 'invalidate', 6),
      ],
    );
    expect(result.assessments.map(({ unique_id, status }) => [unique_id, status])).toEqual([
      ['snapshot.pkg.disabled', 'disabled'],
      ['snapshot.pkg.legacy', 'inconclusive'],
      ['snapshot.pkg.unknown', 'inconclusive'],
    ]);
  });

  it('matches exact IDs across packages and produces stable sorted output for reordered manifests', () => {
    const before = [
      node('snapshot.beta.daily', 'new_record', 2, true, 'beta.yml'),
      node('snapshot.alpha.daily', 'new_record', 1, true, 'alpha.yml'),
    ];
    const after = [
      node('snapshot.alpha.daily', 'invalidate', 3, true, 'alpha-new.yml'),
      node('snapshot.beta.daily', 'new_record', 4, true, 'beta-new.yml'),
    ];
    const first = compare(before, after);
    const reordered = compare([...before].reverse(), [...after].reverse());
    expect(first).toEqual(reordered);
    expect(first.assessments.map(({ unique_id, status }) => [unique_id, status])).toEqual([
      ['snapshot.alpha.daily', 'distinct-record-lost'],
      ['snapshot.beta.daily', 'unchanged'],
    ]);
  });

  it('compares retained nodes only and rejects duplicate or malformed normalized nodes', () => {
    expect(compare([node('snapshot.pkg.removed', 'new_record', 1)], []).assessments).toEqual([]);
    expect(() =>
      compare([node('snapshot.pkg.one', 'new_record', 1)], [node('bad id', 'invalidate', 2)]),
    ).toThrow('invalid dbt snapshot history-window input');
    expect(() =>
      compare(
        [node('snapshot.pkg.one', 'new_record', 1), node('snapshot.pkg.one', 'ignore', 2)],
        [],
      ),
    ).toThrow('invalid dbt snapshot history-window input');
  });
});

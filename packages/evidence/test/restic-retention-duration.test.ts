import { describe, expect, it } from 'vitest';
import {
  compareResticRetentionDuration,
  type ResticRetentionDurationInput,
} from '../src/restic-retention-duration.js';

const req = (referencePoint: string, value: number, unit: 'hour' | 'day' = 'day') => ({
  repository: 'repo-a',
  hostId: 'host-a',
  groupId: 'group-a',
  referencePoint,
  minimum: { value, unit },
});
const decl = (
  referencePoint: string,
  value: number,
  unit: 'hour' | 'day' | 'month' = 'day',
  options: {
    grouping?: 'resolved' | 'unresolved';
    filterScope?: 'known' | 'unknown';
    line?: number;
  } = {},
) => ({
  repository: 'repo-a',
  hostId: 'host-a',
  groupId: 'group-a',
  referencePoint,
  groupingStatus: options.grouping ?? 'resolved',
  filterScope: options.filterScope ?? 'known',
  keepWithin: { value, unit },
  source: { file: 'backup/restic.yaml', line: options.line ?? 1 },
});
const input = (
  before: ResticRetentionDurationInput['before']['declarations'],
  after: ResticRetentionDurationInput['after']['declarations'],
  requirements = [req('snapshot-2025-01-01', 30)],
): ResticRetentionDurationInput => ({
  requirements,
  before: { inventoryComplete: true, declarations: before },
  after: { inventoryComplete: true, declarations: after },
});

describe('compareResticRetentionDuration', () => {
  it('uses exact fixed duration conversion and accepts equality at the boundary', () => {
    const report = compareResticRetentionDuration(
      input([decl('snapshot-2025-01-01', 720, 'hour')], [decl('snapshot-2025-01-01', 30)]),
    );
    expect(report.assessments[0]).toMatchObject({
      status: 'unchanged',
      beforeSeconds: '2592000',
      afterSeconds: '2592000',
    });
  });

  it('reports lost and shortened guaranteed windows with both source locations', () => {
    const report = compareResticRetentionDuration(
      input(
        [decl('snapshot-2025-01-01', 40, 'day', { line: 4 })],
        [decl('snapshot-2025-01-01', 20, 'day', { line: 8 })],
      ),
    );
    expect(report.findings[0]).toMatchObject({
      kind: 'shortened',
      beforeSeconds: '3456000',
      afterSeconds: '1728000',
      sources: [
        { file: 'backup/restic.yaml', line: 4 },
        { file: 'backup/restic.yaml', line: 8 },
      ],
    });
    expect(report.assessments[0]!.status).toBe('shortfall');
  });

  it('reports a lost window when a complete head inventory removes its declaration', () => {
    const report = compareResticRetentionDuration(input([decl('snapshot-2025-01-01', 40)], []));
    expect(report.findings[0]).toMatchObject({
      kind: 'lost',
      beforeSeconds: '3456000',
      sources: [{ file: 'backup/restic.yaml', line: 1 }],
    });
    expect(report.assessments[0]!.status).toBe('shortfall');
  });

  it.each([15, 20])('reports a shorter window meeting a %i-day minimum', (minimum) => {
    const report = compareResticRetentionDuration(
      input(
        [decl('snapshot-2025-01-01', 40)],
        [decl('snapshot-2025-01-01', 20)],
        [req('snapshot-2025-01-01', minimum)],
      ),
    );
    expect(report.assessments[0]).toMatchObject({
      status: 'shortened',
      beforeSeconds: '3456000',
      afterSeconds: '1728000',
      minimumSeconds: String(minimum * 86400),
    });
    expect(report.findings[0]!.kind).toBe(report.assessments[0]!.status);
  });

  it('reports improvement when the window grows and meets the minimum', () => {
    const report = compareResticRetentionDuration(
      input([decl('snapshot-2025-01-01', 20)], [decl('snapshot-2025-01-01', 40)]),
    );
    expect(report.assessments[0]!.status).toBe('improved');
    expect(report.findings).toEqual([]);
  });

  it('keeps independent groups and reference points separate', () => {
    const extra = { ...req('snapshot-2025-01-01', 30), groupId: 'group-b' };
    const report = compareResticRetentionDuration(
      input(
        [
          decl('snapshot-2025-01-01', 40),
          { ...decl('snapshot-2025-01-01', 40), groupId: 'group-b' },
        ],
        [
          decl('snapshot-2025-01-01', 20),
          { ...decl('snapshot-2025-01-01', 40), groupId: 'group-b' },
        ],
        [req('snapshot-2025-01-01', 30), extra, req('snapshot-other', 30)],
      ),
    );
    expect(
      report.assessments.map((item) => [item.groupId, item.referencePoint, item.status]),
    ).toEqual([
      ['group-a', 'snapshot-2025-01-01', 'shortfall'],
      ['group-a', 'snapshot-other', 'unknown'],
      ['group-b', 'snapshot-2025-01-01', 'unchanged'],
    ]);
  });

  it('preserves uncertainty for calendar units, unresolved grouping, unknown filters, and conflicting declarations', () => {
    const report = compareResticRetentionDuration(
      input(
        [
          decl('snapshot-2025-01-01', 1, 'month'),
          decl('snapshot-2025-01-01', 40, 'day', { line: 2 }),
        ],
        [
          decl('snapshot-2025-01-01', 35, 'day', { grouping: 'unresolved', line: 3 }),
          decl('snapshot-2025-01-01', 34, 'day', { filterScope: 'unknown', line: 4 }),
        ],
      ),
    );
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: [
        'conflicting-declarations',
        'unknown-filter-scope',
        'unresolved-grouping-rule',
        'unsupported-calendar-unit',
      ],
    });
    expect(report.findings[0]!.kind).toBe('unknown');
  });

  it('does not infer continuous duration from count-only evidence', () => {
    expect(() =>
      compareResticRetentionDuration(
        input(
          [{ ...decl('snapshot-2025-01-01', 30), keepWithin: undefined } as never],
          [decl('snapshot-2025-01-01', 30)],
        ),
      ),
    ).toThrow('invalid normalized input');
  });

  it('rejects unsafe duration conversion instead of rounding', () => {
    const report = compareResticRetentionDuration(
      input(
        [decl('snapshot-2025-01-01', Number.MAX_SAFE_INTEGER, 'day')],
        [decl('snapshot-2025-01-01', Number.MAX_SAFE_INTEGER, 'day')],
        [req('snapshot-2025-01-01', Number.MAX_SAFE_INTEGER, 'day')],
      ),
    );
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['duration-overflow'],
    });
  });
});

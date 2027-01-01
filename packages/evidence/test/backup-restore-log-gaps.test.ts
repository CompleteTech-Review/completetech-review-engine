import { describe, expect, it } from 'vitest';
import {
  BACKUP_RESTORE_LOG_GAPS_VERSION,
  reviewBackupRestoreLogGaps,
  type BackupRestoreTimelineInput,
} from '../src/backup-restore-log-gaps.js';

const timeline = (
  overrides: Partial<BackupRestoreTimelineInput> = {},
): BackupRestoreTimelineInput => ({
  id: 'timeline-a',
  inventoryComplete: true,
  bases: [{ id: 'base-1', completionPosition: '10' }],
  targets: [{ id: 'target-1', position: '30' }],
  logs: [{ id: 'log-a', start: '10', end: '30' }],
  ...overrides,
});

const run = (...timelines: BackupRestoreTimelineInput[]) =>
  reviewBackupRestoreLogGaps({ timelines });

describe('reviewBackupRestoreLogGaps', () => {
  it('reports a covered target and stamps model inferred evidence', () => {
    const report = run(timeline());
    expect(report.checkerVersion).toBe(BACKUP_RESTORE_LOG_GAPS_VERSION);
    expect(report.assessments[0]).toMatchObject({
      status: 'reachable',
      timelineId: 'timeline-a',
      targetId: 'target-1',
      eligibleBaseIds: ['base-1'],
      assessments: [{ baseId: 'base-1', status: 'reachable' }],
      evidenceLevel: 'model_inferred',
    });
  });

  it('finds the first uncovered middle span and merges redundant adjacent or overlapping archives', () => {
    const report = run(
      timeline({
        logs: [
          { id: 'first', start: '10', end: '15' },
          { id: 'redundant', start: '10', end: '15' },
          { id: 'next', start: '15', end: '20' },
          { id: 'overlap', start: '19', end: '22' },
          { id: 'tail', start: '25', end: '30' },
        ],
      }),
    );
    expect(report.assessments[0]).toMatchObject({
      status: 'unreachable',
      firstUncoveredSpan: { start: '22', end: '25' },
    });
  });

  it('treats the target as an exclusive endpoint and accepts exact adjacency', () => {
    expect(
      run(timeline({ logs: [{ id: 'exact', start: '10', end: '30' }] })).assessments[0]?.status,
    ).toBe('reachable');
    expect(
      run(timeline({ targets: [{ id: 'at-base', position: '10' }], logs: [] })).assessments[0],
    ).toMatchObject({ status: 'reachable', assessments: [{ status: 'reachable' }] });
  });

  it('uses an alternative eligible base when the earlier base has a gap', () => {
    const result = run(
      timeline({
        bases: [
          { id: 'older', completionPosition: '5' },
          { id: 'newer', completionPosition: '20' },
        ],
        logs: [{ id: 'from-newer', start: '20', end: '30' }],
      }),
    ).assessments[0];
    expect(result).toMatchObject({ status: 'reachable', eligibleBaseIds: ['older', 'newer'] });
    expect(result?.assessments).toEqual([
      { baseId: 'older', status: 'unreachable', firstUncoveredSpan: { start: '5', end: '20' } },
      { baseId: 'newer', status: 'reachable' },
    ]);
  });

  it('keeps incomplete inventories unknown and does not mix timelines', () => {
    const incomplete = timeline({ inventoryComplete: false });
    const unrelated = timeline({
      id: 'timeline-b',
      bases: [{ id: 'other-base', completionPosition: '1' }],
      logs: [],
    });
    expect(run(incomplete, unrelated).assessments).toMatchObject([
      { timelineId: 'timeline-a', status: 'unknown' },
      {
        timelineId: 'timeline-b',
        status: 'unreachable',
        firstUncoveredSpan: { start: '1', end: '30' },
      },
    ]);
  });

  it('marks a target before every base unknown with no eligible bases', () => {
    expect(
      run(
        timeline({
          bases: [{ id: 'later', completionPosition: '31' }],
        }),
      ).assessments[0],
    ).toMatchObject({ status: 'unknown', eligibleBaseIds: [], assessments: [] });
  });

  it('compares large decimal positions without numeric precision loss', () => {
    const start = '90071992547409931234567890';
    const middle = '90071992547409931234567891';
    const end = '90071992547409931234567892';
    expect(
      run(
        timeline({
          bases: [{ id: 'huge', completionPosition: start }],
          targets: [{ id: 'huge-target', position: end }],
          logs: [
            { id: 'left', start, end: middle },
            { id: 'right', start: middle, end },
          ],
        }),
      ).assessments[0]?.status,
    ).toBe('reachable');
  });

  it('rejects malformed, duplicate, sparse and oversized normalized input generically', () => {
    expect(() => run(timeline({ logs: [{ id: 'bad', start: '02', end: '3' }] }))).toThrow(
      /^invalid normalized input$/,
    );
    expect(() =>
      run(
        timeline({
          bases: [
            { id: 'same', completionPosition: '1' },
            { id: 'same', completionPosition: '2' },
          ],
        }),
      ),
    ).toThrow(/^invalid normalized input$/);
    const sparse = new Array(3);
    sparse[0] = { id: 'first', completionPosition: '1' };
    sparse[2] = { id: 'last', completionPosition: '2' };
    expect(() => run(timeline({ bases: sparse as BackupRestoreTimelineInput['bases'] }))).toThrow(
      /^invalid normalized input$/,
    );
    expect(() =>
      run(
        timeline({
          logs: Array.from({ length: 1000 }, (_, i) => ({
            id: `log-${i}`,
            start: '1',
            end: '2',
          })),
        }),
      ),
    ).toThrow(/^invalid normalized input$/);
  });
});

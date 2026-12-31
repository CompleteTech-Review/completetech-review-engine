import { describe, expect, it } from 'vitest';
import {
  BORG_PRUNE_SCHEDULE_FIT_VERSION,
  reviewBorgPruneScheduleFit,
  type BorgPruneScheduleFitInput,
  type BorgPruneScheduleGroup,
} from '../src/borg-prune-schedule-fit.js';

const group = (
  groupId: string,
  dailyKeepCount: number,
  planned: readonly { instant: string; localDay: string }[],
): BorgPruneScheduleGroup => ({
  groupId,
  dailyKeepCount,
  planned: planned.map((item, index) => ({
    ...item,
    source: { file: 'borgmatic.yaml', line: index + 1 },
  })),
});

const run = (overrides: Partial<BorgPruneScheduleFitInput> = {}) =>
  reviewBorgPruneScheduleFit({
    window: { startDay: '2026-05-01', endDay: '2026-05-05' },
    requiredDailyBuckets: 4,
    groups: [
      group('primary', 7, [
        { instant: '2026-05-01T01:00:00Z', localDay: '2026-05-01' },
        { instant: '2026-05-01T13:00:00Z', localDay: '2026-05-01' },
        { instant: '2026-05-03T01:00:00Z', localDay: '2026-05-03' },
        { instant: '2026-05-04T01:00:00Z', localDay: '2026-05-04' },
        { instant: '2026-05-05T01:00:00Z', localDay: '2026-05-05' },
      ]),
    ],
    ...overrides,
  });

describe('reviewBorgPruneScheduleFit', () => {
  it('counts distinct days and separates schedule gaps from sufficient capacity', () => {
    const report = run();
    expect(report.checkerVersion).toBe(BORG_PRUNE_SCHEDULE_FIT_VERSION);
    expect(report.assessments[0]).toMatchObject({
      groupId: 'primary',
      scheduledDayCount: 4,
      attainableDailyBuckets: 4,
      requiredDailyBuckets: 4,
      dailyKeepCount: 7,
      missingDays: ['2026-05-02'],
      scheduleStatus: 'sufficient',
      keepCountStatus: 'sufficient',
      status: 'sufficient',
      evidenceLevel: 'model_inferred',
    });
  });

  it('identifies missing days and a low keep count independently', () => {
    const report = run({
      requiredDailyBuckets: 5,
      groups: [
        group('primary', 2, [
          { instant: '2026-05-01T00:00:00Z', localDay: '2026-05-01' },
          { instant: '2026-05-03T00:00:00Z', localDay: '2026-05-03' },
        ]),
      ],
    });
    expect(report.assessments[0]).toMatchObject({
      scheduledDayCount: 2,
      attainableDailyBuckets: 2,
      missingDays: ['2026-05-02', '2026-05-04', '2026-05-05'],
      scheduleStatus: 'insufficient',
      keepCountStatus: 'insufficient',
      status: 'insufficient',
    });
  });

  it('supports partial windows and independent groups', () => {
    const report = run({
      window: { startDay: '2026-05-02', endDay: '2026-05-04' },
      requiredDailyBuckets: 2,
      groups: [
        group('a', 4, [{ instant: '2026-05-03T08:00:00Z', localDay: '2026-05-03' }]),
        group('b', 2, [
          { instant: '2026-05-02T08:00:00Z', localDay: '2026-05-02' },
          { instant: '2026-05-04T08:00:00Z', localDay: '2026-05-04' },
        ]),
      ],
    });
    expect(
      report.assessments.map((item) => [item.groupId, item.scheduledDayCount, item.missingDays]),
    ).toEqual([
      ['a', 1, ['2026-05-02', '2026-05-04']],
      ['b', 2, ['2026-05-03']],
    ]);
    expect(report.assessments.map((item) => item.status)).toEqual(['insufficient', 'sufficient']);
  });

  it('sorts deterministically regardless of group or planned instant order', () => {
    const first = run({ groups: [group('z', 1, []), group('a', 1, [])] });
    const second = run({ groups: [group('a', 1, []), group('z', 1, [])] });
    expect(first).toEqual(second);
  });

  it.each([
    { window: { startDay: '2026-02-30', endDay: '2026-03-01' } },
    { window: { startDay: '2026-05-05', endDay: '2026-05-01' } },
    { requiredDailyBuckets: 0 },
    { groups: [group('bad id', 2, [])] },
    { groups: [group('same', 2, []), group('same', 3, [])] },
    { groups: [group('g', -1, [])] },
    { groups: [group('g', 1, [{ instant: 'not-an-instant', localDay: '2026-05-01' }])] },
    { groups: [group('g', 1, [{ instant: '2026-05-01T00:00:00Z', localDay: '2026-02-30' }])] },
  ])('rejects malformed or incomplete normalized input', (partial) => {
    expect(() => run(partial as Partial<BorgPruneScheduleFitInput>)).toThrow(
      'invalid normalized input',
    );
  });
});

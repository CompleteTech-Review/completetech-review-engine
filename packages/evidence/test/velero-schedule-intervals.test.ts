import { describe, expect, it } from 'vitest';
import {
  reviewVeleroScheduleIntervals,
  type VeleroScheduleIntervalsInput,
} from '../src/velero-schedule-intervals.js';

const base = (overrides: Partial<VeleroScheduleIntervalsInput> = {}) =>
  ({
    window: { start: '2026-01-01T00:00:00Z', end: '2026-01-02T00:00:00Z' },
    schedules: [
      {
        namespace: 'velero',
        name: 'daily',
        paused: false,
        expansion: 'complete' as const,
        maxGapSeconds: 86400,
        occurrences: [
          { at: '2025-12-31T00:00:00Z', source: 'schedule.yaml:4' },
          { at: '2026-01-01T00:00:00Z', source: 'schedule.yaml:4' },
          { at: '2026-01-02T00:00:00Z', source: 'schedule.yaml:4' },
          { at: '2026-01-03T00:00:00Z', source: 'schedule.yaml:4' },
        ],
      },
    ],
    ...overrides,
  }) satisfies VeleroScheduleIntervalsInput;

describe('reviewVeleroScheduleIntervals', () => {
  it('accepts the exact maximum and returns deterministic interval evidence', () => {
    const report = reviewVeleroScheduleIntervals(base());
    expect(report.assessments[0]).toMatchObject({
      namespace: 'velero',
      name: 'daily',
      status: 'within-limit',
      largestGapSeconds: 86400,
      interval: {
        from: { at: '2025-12-31T00:00:00.000Z', source: 'schedule.yaml:4' },
        to: { at: '2026-01-01T00:00:00.000Z', source: 'schedule.yaml:4' },
      },
      evidenceLevel: 'model_inferred',
    });
    expect(report.limitations.join(' ')).toMatch(/do not establish.*recovery point/i);
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('identifies a missed interval that exceeds the caller supplied limit', () => {
    const input = base({
      schedules: [
        {
          ...base().schedules[0]!,
          occurrences: [
            { at: '2025-12-31T00:00:00Z', source: 'a' },
            { at: '2026-01-01T00:00:00Z', source: 'a' },
            { at: '2026-01-03T00:00:00Z', source: 'b' },
          ],
        },
      ],
    });
    const result = reviewVeleroScheduleIntervals(input).assessments[0]!;
    expect(result.status).toBe('excessive-gap');
    expect(result.largestGapSeconds).toBe(172800);
    expect(result.interval?.from.source).toBe('a');
    expect(result.interval?.to.source).toBe('b');
  });

  it('distinguishes paused and missing expansion from a known gap', () => {
    const original = base().schedules[0]!;
    const schedules = [
      original,
      { ...original, namespace: 'other', paused: true },
      { ...original, name: 'missing', expansion: 'missing' as const, occurrences: [] },
    ];
    const result = reviewVeleroScheduleIntervals(base({ schedules }));
    expect(result.assessments.map((item) => item.status)).toEqual([
      'paused',
      'within-limit',
      'missing-expansion',
    ]);
  });

  it('keeps same names in different namespaces distinct', () => {
    const original = base().schedules[0]!;
    const schedules = [original, { ...original, namespace: 'other' }];
    expect(reviewVeleroScheduleIntervals(base({ schedules })).assessments.map((x) => x.id)).toEqual(
      ['other/daily', 'velero/daily'],
    );
  });

  it('accepts duplicate timestamps and chooses deterministically among tied intervals', () => {
    const original = base().schedules[0]!;
    const schedules = [
      {
        ...original,
        occurrences: [
          { at: '2025-12-31T00:00:00Z', source: 'z' },
          { at: '2026-01-01T00:00:00Z', source: 'z' },
          { at: '2026-01-01T00:00:00Z', source: 'a' },
          { at: '2026-01-02T00:00:00Z', source: 'z' },
          { at: '2026-01-03T00:00:00Z', source: 'z' },
        ],
      },
    ];
    const result = reviewVeleroScheduleIntervals(base({ schedules })).assessments[0]!;
    expect(result.status).toBe('within-limit');
    expect(result.interval?.to.source).toBe('a');
  });

  it('reports incomplete edge coverage as unknown', () => {
    const original = base().schedules[0]!;
    const schedules = [
      { ...original, occurrences: [{ at: '2026-01-01T12:00:00Z', source: 'schedule.yaml:4' }] },
    ];
    expect(reviewVeleroScheduleIntervals(base({ schedules })).assessments[0]?.status).toBe(
      'incomplete-window',
    );
    expect(
      reviewVeleroScheduleIntervals(
        base({ schedules: [{ ...schedules[0]!, expansion: 'incomplete' }] }),
      ).assessments[0]?.status,
    ).toBe('incomplete-expansion');
  });

  it('rejects malformed dates and invalid bounds', () => {
    const input = base({
      schedules: [
        {
          ...base().schedules[0]!,
          occurrences: [
            { at: 'yesterday', source: 'schedule.yaml:4' },
            ...base().schedules[0]!.occurrences.slice(1),
          ],
        },
      ],
    });
    expect(() => reviewVeleroScheduleIntervals(input)).toThrow('invalid normalized input');
    expect(() =>
      reviewVeleroScheduleIntervals(
        base({
          window: { start: '2026-01-02T00:00:00Z', end: '2026-01-01T00:00:00Z' },
        }),
      ),
    ).toThrow('invalid normalized input');
  });
});

import { describe, expect, it } from 'vitest';
import {
  reviewVeleroScheduleCutover,
  type VeleroCutoverSchedule,
} from '../src/velero-schedule-cutover.js';

const schedule = (
  namespace: string,
  name: string,
  targetIds: readonly string[],
  intervals: readonly { start: number; end: number }[],
  plannedOccurrences: readonly number[],
): VeleroCutoverSchedule => ({
  namespace,
  name,
  targetIds,
  activeIntervals: intervals,
  plannedOccurrences,
});

const window = { start: 100, end: 300 };
const run = (schedules: readonly VeleroCutoverSchedule[], maximumInterval = 100) =>
  reviewVeleroScheduleCutover({
    requiredTargets: [{ targetId: 'db' }],
    window,
    maximumInterval,
    schedules,
  });

describe('reviewVeleroScheduleCutover', () => {
  it('combines occurrences across overlapping schedules before detecting a gap', () => {
    const report = run([
      schedule('prod', 'old', ['db'], [{ start: 0, end: 201 }], [0, 100, 200]),
      schedule('prod', 'new', ['db'], [{ start: 150, end: 401 }], [200, 300, 400]),
    ]);
    expect(report.assessments[0]).toMatchObject({ status: 'covered', gaps: [] });
  });

  it('reports a proven gap across the handoff with deterministic adjacent witnesses', () => {
    const report = run([
      schedule('prod', 'old', ['db'], [{ start: 0, end: 151 }], [0, 100, 150]),
      schedule('prod', 'new', ['db'], [{ start: 251, end: 401 }], [300, 400]),
    ]);
    expect(report.assessments[0]).toMatchObject({
      status: 'gap',
      gaps: [
        {
          from: { timestamp: 150, schedules: [{ namespace: 'prod', name: 'old', id: 'prod/old' }] },
          to: { timestamp: 300, schedules: [{ namespace: 'prod', name: 'new', id: 'prod/new' }] },
          interval: 150,
        },
      ],
    });
  });

  it('treats a paused replacement as no planned coverage and distinguishes missing boundaries', () => {
    const report = run([
      schedule('prod', 'old', ['db'], [{ start: 0, end: 151 }], [0, 100, 150]),
      schedule('prod', 'paused', ['db'], [], [300, 400]),
    ]);
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['missing-end-boundary'],
      gaps: [],
    });
  });

  it('accepts exact maximum intervals and collapses duplicate instants deterministically', () => {
    const report = run([
      schedule('prod', 'z', ['db'], [{ start: 0, end: 401 }], [0, 100, 200, 300, 400]),
      schedule('prod', 'a', ['db'], [{ start: 0, end: 401 }], [100]),
    ]);
    expect(report.assessments[0]).toMatchObject({ status: 'covered', gaps: [] });
    expect(report.assessments[0]?.observations[1]).toMatchObject({
      timestamp: 100,
      schedules: [
        { namespace: 'prod', name: 'a', id: 'prod/a' },
        { namespace: 'prod', name: 'z', id: 'prod/z' },
      ],
    });
  });

  it('isolates namespaces and leaves unknown target membership inconclusive', () => {
    const isolated = reviewVeleroScheduleCutover({
      requiredTargets: [{ targetId: 'db' }, { targetId: 'other' }],
      window,
      maximumInterval: 100,
      schedules: [
        schedule('prod', 'daily', ['db'], [{ start: 0, end: 401 }], [0, 100, 200, 300, 400]),
        schedule('stage', 'daily', ['other'], [{ start: 0, end: 401 }], [0, 100, 200, 300, 400]),
      ],
    });
    expect(
      isolated.assessments.map(({ targetId, status, observations }) => [
        targetId,
        status,
        observations[1]?.schedules,
      ]),
    ).toEqual([
      ['db', 'covered', [{ namespace: 'prod', name: 'daily', id: 'prod/daily' }]],
      ['other', 'covered', [{ namespace: 'stage', name: 'daily', id: 'stage/daily' }]],
    ]);
    const unknown = reviewVeleroScheduleCutover({
      requiredTargets: [{ targetId: 'db' }],
      window,
      maximumInterval: 100,
      schedules: [
        {
          namespace: 'stage',
          name: 'daily',
          targetIds: 'unknown',
          activeIntervals: [{ start: 0, end: 401 }],
          plannedOccurrences: [0, 100, 200, 300, 400],
        },
      ],
    });
    expect(unknown.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['unknown-target-membership'],
    });
  });

  it('reports incomplete horizons as unknown even when supplied internal gaps are short', () => {
    const report = run([schedule('prod', 'daily', ['db'], [{ start: 100, end: 300 }], [150, 250])]);
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['missing-end-boundary', 'missing-start-boundary'],
      gaps: [],
    });
  });
});

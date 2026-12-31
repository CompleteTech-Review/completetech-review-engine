import { describe, expect, it } from 'vitest';
import {
  compareResticRetentionAnchorShift,
  type ResticRetentionAnchorShiftInput,
} from '../src/restic-retention-anchor-shift.js';

const scope = { repository: 'repo', hostId: 'host', groupId: 'group' };
const required = { ...scope, snapshotId: 'quarter-end' };
const point = { snapshotId: required.snapshotId, time: '2026-03-31T23:59:59.999Z' };
const latest = { snapshotId: 'latest', time: '2026-04-01T23:00:00.000Z' };
const added = { snapshotId: 'added', time: '2026-04-02T00:00:00.000Z' };
const group = { ...scope, membershipResolved: true, snapshots: [latest, point] };
const before = { inventoryComplete: true, groups: [group] };
const after = {
  inventoryComplete: true,
  groups: [{ ...group, snapshots: [added, point, latest] }],
};
const input: ResticRetentionAnchorShiftInput = {
  keepWithin: { value: 1, unit: 'day' },
  requirements: [required],
  before,
  after,
};

function compare(overrides: Partial<ResticRetentionAnchorShiftInput> = {}) {
  return compareResticRetentionAnchorShift({ ...input, ...overrides });
}

describe('compareResticRetentionAnchorShift', () => {
  it('reports only a named point losing keep-within coverage when a newer member arrives', () => {
    const unrequired = { ...point, snapshotId: 'unrequired' };
    const report = compare({
      before: { ...before, groups: [{ ...group, snapshots: [unrequired, ...group.snapshots] }] },
      after: { ...after, groups: [{ ...group, snapshots: [point, added, unrequired, latest] }] },
    });
    expect(report).toMatchObject({
      checkerVersion: '1.0.0',
      agentId: 'recovery-guard',
      evidenceLevel: 'model_inferred',
      keepWithinSeconds: '86400',
      assessments: [
        {
          ...required,
          before: { newestTime: latest.time, snapshotTime: point.time, coverage: 'inside' },
          after: { newestTime: added.time, snapshotTime: point.time, coverage: 'outside' },
          status: 'lost-window-coverage',
          evidenceLevel: 'model_inferred',
          uncertaintyReasons: [],
        },
      ],
    });
    expect(report.findings).toEqual(report.assessments);
    expect(report.limitations.join(' ')).toMatch(/other.*rules/i);
  });

  it('excludes the lower endpoint and includes the newest instant, even with ties', () => {
    const boundary = { snapshotId: 'exact', time: '2026-04-01T00:00:00Z' };
    const inside = { snapshotId: 'inside', time: '2026-04-01T00:00:00.001Z' };
    const tie = { ...added, snapshotId: 'tie' };
    const snapshots = [point, inside, boundary, latest];
    const report = compare({
      requirements: [point, inside, boundary, tie].map(({ snapshotId }) => ({
        ...scope,
        snapshotId,
      })),
      before: { ...before, groups: [{ ...group, snapshots }] },
      after: { ...after, groups: [{ ...group, snapshots: [tie, ...snapshots, added] }] },
    });
    expect(
      report.assessments.map((a) => [a.snapshotId, a.before.coverage, a.after.coverage]),
    ).toEqual([
      ['exact', 'inside', 'outside'],
      ['inside', 'inside', 'inside'],
      ['quarter-end', 'inside', 'outside'],
      ['tie', 'absent', 'inside'],
    ]);
    expect(report.findings.map((a) => a.snapshotId)).toEqual(['exact', 'quarter-end']);
  });

  it('ignores newer members in other groups, hosts and repositories and an older addition', () => {
    const groups = [
      { ...group, snapshots: [point, latest, { snapshotId: 'old', time: '2020-01-01T00:00:00Z' }] },
      ...[{ groupId: 'other' }, { hostId: 'other' }, { repository: 'other' }].map((other) => ({
        ...group,
        ...other,
        snapshots: [added],
      })),
    ];
    const report = compare({ after: { ...after, groups } });
    expect(report.assessments[0]).toMatchObject({
      status: 'unchanged',
      after: { newestTime: latest.time, coverage: 'inside' },
    });
    expect(report.findings).toEqual([]);
  });

  it('does not report a pre-existing gap or a backwards shift as a loss', () => {
    expect(compare({ before: after }).assessments[0]).toMatchObject({
      status: 'unchanged',
      before: { coverage: 'outside' },
      after: { coverage: 'outside' },
    });
    const report = compare({ before: after, after: before });
    expect(report.assessments[0]?.status).toBe('gained-window-coverage');
    expect(report.findings).toEqual([]);
  });

  it.each([[added], []])(
    'distinguishes absence in a complete group from window loss (%#)',
    (...members) => {
      const report = compare({ after: { ...after, groups: [{ ...group, snapshots: members }] } });
      expect(report.assessments[0]).toMatchObject({
        status: 'absent',
        after: { coverage: 'absent', snapshotTime: null, newestTime: members[0]?.time ?? null },
      });
      expect(report.findings).toEqual([]);
    },
  );

  it.each(['before', 'after'] as const)(
    'leaves missing or uncertain %s membership unknown',
    (side) => {
      for (const [revision, reason] of [
        [{ ...after, groups: [] }, 'missing-group'],
        [{ ...after, groups: [{ ...group, membershipResolved: false }] }, 'unresolved-membership'],
        [{ ...after, inventoryComplete: false }, 'incomplete-inventory'],
      ] as const) {
        const report = compare({ [side]: revision });
        expect(report.assessments[0]).toMatchObject({
          status: 'unknown',
          uncertaintyReasons: [side + '-' + reason],
          [side]: { coverage: 'unknown', newestTime: null, snapshotTime: null },
        });
        expect(report.findings).toEqual([]);
      }
    },
  );

  it.each([
    [604800, 'second'],
    [10080, 'minute'],
    [168, 'hour'],
    [7, 'day'],
    [1, 'week'],
  ] as const)('uses exact fixed durations for %i %s', (value, unit) => {
    const report = compare({ keepWithin: { value, unit } });
    expect(report.keepWithinSeconds).toBe('604800');
    expect(report.assessments[0]?.after.coverage).toBe('inside');
  });

  it.each([
    [1, 'month', 'unsupported-calendar-unit'],
    [1, 'year', 'unsupported-calendar-unit'],
    [Number.MAX_SAFE_INTEGER, 'week', 'duration-overflow'],
  ] as const)('preserves uncertainty for %i %s', (value, unit, reason) => {
    const report = compare({ keepWithin: { value, unit } });
    expect(report.keepWithinSeconds).toBeNull();
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: [reason],
      after: { coverage: 'unknown' },
    });
    expect(report.findings).toEqual([]);
  });

  it('keeps point absence visible when the duration is unknown', () => {
    const empty = { ...before, groups: [{ ...group, snapshots: [] }] };
    const report = compare({
      keepWithin: { value: 1, unit: 'month' },
      before: empty,
      after: empty,
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      before: { coverage: 'absent' },
      after: { coverage: 'absent' },
      uncertaintyReasons: ['unsupported-calendar-unit'],
    });
    expect(report.findings).toEqual([]);
  });

  it('returns stable, detached observations without mutating caller data', () => {
    const second = { ...group, groupId: 'group-a', snapshots: [...group.snapshots] };
    const requirements = [required, { ...required, groupId: second.groupId }];
    const groups = [group, second];
    const data = {
      ...input,
      requirements,
      before: { ...before, groups },
      after: { ...after, groups },
    };
    const original = structuredClone(data);
    const report = compare(data);
    expect(report.assessments.map((a) => a.groupId)).toEqual(['group', 'group-a']);
    expect(data).toEqual(original);
    second.snapshots.reverse();
    groups.reverse();
    requirements.reverse();
    expect(compare(data)).toEqual(report);
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });

  it.each([
    '2026-02-29T00:00:00Z',
    '2026-03-31',
    '2026-03-31T24:00:00Z',
    '2026-03-31T00:00:00+01:00',
    '2026-03-31T00:00:00.0001Z',
    'invalid',
  ])('rejects invalid or non-normalized UTC time %s', (time) => {
    expect(() =>
      compare({ before: { ...before, groups: [{ ...group, snapshots: [{ ...point, time }] }] } }),
    ).toThrow(/^invalid normalized input$/);
  });

  it('rejects ambiguous identities, malformed values and sparse or oversized inputs generically', () => {
    const revision = (snapshots: unknown[]) => ({ ...before, groups: [{ ...group, snapshots }] });
    const many = Array.from({ length: 5001 }, (_, i) => ({ ...point, snapshotId: String(i) }));
    for (const invalid of [
      { requirements: [required, required] },
      { requirements: [{ ...required, repository: 'invalid/opaque' }] },
      { requirements: new Array(1) },
      {
        requirements: Array.from({ length: 1001 }, (_, i) => ({
          ...required,
          snapshotId: String(i),
        })),
      },
      { before: { ...before, groups: [group, group] } },
      { before: { ...before, groups: [{ ...group, membershipResolved: 'true' }] } },
      {
        before: {
          ...before,
          groups: Array.from({ length: 1001 }, (_, i) => ({ ...group, groupId: String(i) })),
        },
      },
      { after: { ...after, inventoryComplete: undefined } },
      { before: revision([point, point]) },
      { before: revision([{ ...point, time: latest.time }]) },
      { before: revision(new Array(1)) },
      {
        before: {
          ...before,
          groups: [
            { ...group, snapshots: many },
            { ...group, groupId: 'other', snapshots: many },
          ],
        },
      },
      { after: null },
      { keepWithin: { value: 1, unit: 'constructor' } },
      ...[0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1].map((value) => ({
        keepWithin: { value, unit: 'hour' },
      })),
    ]) {
      expect(() => compare(invalid as Partial<ResticRetentionAnchorShiftInput>)).toThrow(
        /^invalid normalized input$/,
      );
    }
  });
});

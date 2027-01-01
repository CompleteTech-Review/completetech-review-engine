import { describe, expect, it } from 'vitest';
import { reviewVeleroScheduleOverlap, type VeleroOverlapSchedule } from '../src/velero-schedule-overlap.js';

const at = '2026-12-30T08:00:00.000Z';
const later = '2026-12-30T09:00:00.000Z';
const schedule = (name: string, overrides: Partial<VeleroOverlapSchedule> = {}): VeleroOverlapSchedule => ({
  namespace: 'velero', name, destination: 'primary', paused: false,
  namespaceDiscoveryComplete: true, namespaces: ['app-a'], occurrences: [at], ...overrides,
});
const run = (baseline: readonly VeleroOverlapSchedule[], current: readonly VeleroOverlapSchedule[]) =>
  reviewVeleroScheduleOverlap({ window: { start: '2026-12-30T00:00:00.000Z', end: '2026-12-31T00:00:00.000Z' }, baseline: { schedules: baseline }, current: { schedules: current } });

describe('reviewVeleroScheduleOverlap', () => {
  it('reports a newly overlapping namespace grouped by slot', () => {
    const report = run([schedule('daily', { namespaces: ['app-a', 'app-b'] })], [
      schedule('daily', { namespaces: ['app-a', 'app-b'] }), schedule('hourly', { namespaces: ['app-a'] }),
    ]);
    expect(report.newlyOverlapping).toEqual([{ destination: 'primary', occurrence: at, namespace: 'app-a', schedules: [{ namespace: 'velero', name: 'daily' }, { namespace: 'velero', name: 'hourly' }], evidenceLevel: 'model_inferred' }]);
  });

  it('does not overlap schedules on distinct destinations or paused schedules', () => {
    expect(run([], [schedule('a'), schedule('b', { destination: 'archive' })]).newlyOverlapping).toEqual([]);
    expect(run([], [schedule('a'), schedule('b', { paused: true })]).newlyOverlapping).toEqual([]);
  });

  it('uses exact UTC instants even when caller local-time labels could match', () => {
    expect(run([], [schedule('a'), schedule('b', { occurrences: [later] })]).newlyOverlapping).toEqual([]);
  });

  it('keeps incomplete discovery uncertain and does not assert an overlap', () => {
    const report = run([], [schedule('a'), schedule('b', { namespaceDiscoveryComplete: false })]);
    expect(report.newlyOverlapping).toEqual([]);
    expect(report.uncertainOccurrences).toEqual([{ destination: 'primary', occurrence: at }]);
  });

  it('is deterministic under reordered schedules, namespaces, and occurrences', () => {
    const a = schedule('a', { namespaces: ['app-b', 'app-a'], occurrences: [later, at] });
    const b = schedule('b', { namespaces: ['app-a', 'app-b'], occurrences: [at, later] });
    expect(run([], [a, b])).toEqual(run([], [b, { ...a, namespaces: [...a.namespaces].reverse(), occurrences: [...a.occurrences].reverse() }]));
  });

  it('marks conflicting duplicate identities ambiguous and omits them from overlap', () => {
    const report = run([], [schedule('a'), schedule('a', { destination: 'elsewhere' }), schedule('b')]);
    expect(report.ambiguousSchedules).toEqual([{ namespace: 'velero', name: 'a' }]);
    expect(report.newlyOverlapping).toEqual([]);
  });

  it('rejects oversized input and occurrences outside the shared window', () => {
    expect(() => run([], Array.from({ length: 1001 }, (_, i) => schedule(`s${i}`)))).toThrow('invalid normalized input');
    expect(() => run([], [schedule('a', { occurrences: ['2027-01-01T00:00:00.000Z'] })])).toThrow('invalid normalized input');
  });
});

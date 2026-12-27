import { describe, expect, it } from 'vitest';
import { acceptanceDrop } from '../src/acceptance-drop.js';
import type { FeedbackPrecisionSeriesPoint } from '../src/feedback-precision.js';

const point = (
  asOf: string,
  accepted: number,
  rejected: number,
  extra: Partial<FeedbackPrecisionSeriesPoint> = {},
): FeedbackPrecisionSeriesPoint => ({
  agentId: 'agent',
  preset: 'fast',
  provider: 'vendor',
  model: 'model',
  modelRevision: 'v1',
  asOf,
  findings: accepted + rejected,
  accepted,
  rejected,
  undetermined: 0,
  precision: accepted + rejected === 0 ? null : accepted / (accepted + rejected),
  ...extra,
});
const first = point('2026-01-01T00:00:00Z', 8, 2);
const second = point('2026-01-02T00:00:00Z', 4, 6);
const options = { tolerance: 0.2, minimumDecisions: 5 };

describe('acceptance drop', () => {
  it('returns stable candidates identifying both observations and supplied affected findings', () => {
    const result = acceptanceDrop(first, second, ['f2', 'f1', 'f2'], options);
    expect(result).toEqual({
      previous: first,
      current: second,
      drop: 0.4,
      findingIds: ['f1', 'f2'],
    });
    expect(acceptanceDrop(first, second, ['f1', 'f2'], options)).toEqual(result);
  });
  it('uses a strict tolerance and does not alert on recovery', () => {
    expect(acceptanceDrop(first, point(second.asOf, 6, 4), [], options)).toBeNull();
    expect(acceptanceDrop(second, point('2026-01-03T00:00:00Z', 8, 2), [], options)).toBeNull();
  });
  it('detects a drop smaller than floating point epsilon when tolerance is zero', () => {
    const baseline = point(first.asOf, 4000000000000000, 4000000000000000);
    const lower = point(second.asOf, 3999999999999999, 4000000000000001);
    expect(
      acceptanceDrop(baseline, lower, [], { tolerance: 0, minimumDecisions: 1 }),
    ).not.toBeNull();
  });
  it('does not bridge missing, zero, sparse or incomplete observations', () => {
    expect(acceptanceDrop(null, second, [], options)).toBeNull();
    expect(acceptanceDrop(first, null, [], options)).toBeNull();
    expect(acceptanceDrop(first, point(second.asOf, 0, 0), [], options)).toBeNull();
    expect(acceptanceDrop(first, point(second.asOf, 1, 3), [], options)).toBeNull();
    expect(acceptanceDrop(point(first.asOf, 2, 1), second, [], options)).toBeNull();
    expect(
      acceptanceDrop(
        { ...first, modelRevision: null },
        { ...second, modelRevision: null },
        [],
        options,
      ),
    ).toBeNull();
  });
  it('keeps simultaneous groups separate across every dimension', () => {
    for (const extra of [
      { agentId: 'other' },
      { preset: 'deep' },
      { provider: 'other' },
      { model: 'other' },
      { modelRevision: 'v2' },
    ]) {
      expect(acceptanceDrop(first, { ...second, ...extra }, [], options)).toBeNull();
    }
    const anotherFirst = { ...first, agentId: 'other' };
    const anotherSecond = { ...second, agentId: 'other' };
    expect(
      acceptanceDrop(anotherFirst, anotherSecond, ['other-finding'], options)?.findingIds,
    ).toEqual(['other-finding']);
    expect(acceptanceDrop(first, second, ['first-finding'], options)?.findingIds).toEqual([
      'first-finding',
    ]);
  });
  it('rejects invalid parameters and inconsistent observations', () => {
    for (const bad of [
      { tolerance: -1, minimumDecisions: 1 },
      { tolerance: NaN, minimumDecisions: 1 },
      { tolerance: 1.1, minimumDecisions: 1 },
      { tolerance: 0, minimumDecisions: 0 },
      { tolerance: 0, minimumDecisions: 1.5 },
    ]) {
      expect(() => acceptanceDrop(first, second, [], bad)).toThrow();
    }
    expect(() => acceptanceDrop(first, { ...second, precision: 0 }, [], options)).toThrow();
    expect(() => acceptanceDrop(first, { ...second, accepted: -1 }, [], options)).toThrow();
    expect(() => acceptanceDrop(first, { ...second, asOf: first.asOf }, [], options)).toThrow();
    expect(() => acceptanceDrop(first, second, [''], options)).toThrow();
  });
});

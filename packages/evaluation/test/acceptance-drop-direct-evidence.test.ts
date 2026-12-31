import { describe, expect, it } from 'vitest';
import { acceptanceDrop } from '../src/acceptance-drop.js';
import type { FeedbackPrecisionSeriesPoint } from '../src/feedback-precision.js';

function point(
  asOf: string,
  accepted: number,
  rejected: number,
  extra: Partial<FeedbackPrecisionSeriesPoint> = {},
): FeedbackPrecisionSeriesPoint {
  return {
    agentId: 'agent',
    preset: 'fast',
    provider: 'vendor',
    model: 'model',
    modelRevision: 'r1',
    asOf,
    findings: accepted + rejected,
    accepted,
    rejected,
    undetermined: 0,
    precision: accepted + rejected === 0 ? null : accepted / (accepted + rejected),
    ...extra,
  };
}

const previous = point('2026-01-01T00:00:00Z', 8, 2);
const current = point('2026-01-02T00:00:00Z', 4, 6);
const options = { tolerance: 0.2, minimumDecisions: 5 };

describe('acceptanceDrop direct evidence', () => {
  it('captures changing precision and revision getters once and returns those observations', () => {
    let precisionReads = 0;
    let revisionReads = 0;
    const changingPrevious = {
      ...previous,
      get precision() {
        precisionReads += 1;
        return precisionReads === 1 ? 0.8 : 0;
      },
    };
    const changingCurrent = {
      ...current,
      get modelRevision() {
        revisionReads += 1;
        return revisionReads === 1 ? 'r1' : 'r2';
      },
    };

    const candidate = acceptanceDrop(changingPrevious, changingCurrent, ['f'], options);

    expect(candidate?.previous.precision).toBe(0.8);
    expect(candidate?.current.modelRevision).toBe('r1');
    expect(precisionReads).toBe(1);
    expect(revisionReads).toBe(1);
  });

  it('captures the tolerance once', () => {
    let reads = 0;
    const changingOptions = {
      get tolerance() {
        reads += 1;
        return reads === 1 ? 0.2 : 0.9;
      },
      minimumDecisions: 5,
    };

    expect(acceptanceDrop(previous, current, [], changingOptions)?.drop).toBe(0.4);
    expect(reads).toBe(1);
  });

  it('rejects sparse IDs while supporting empty lists and sorting deduplicated IDs', () => {
    const sparse = new Array<string>(1);
    expect(() => acceptanceDrop(previous, current, sparse, options)).toThrow('finding IDs');
    expect(acceptanceDrop(previous, current, [], options)?.findingIds).toEqual([]);
    expect(acceptanceDrop(previous, current, ['z', 'a', 'z'], options)?.findingIds).toEqual([
      'a',
      'z',
    ]);
  });

  it('returns the same captured counts that establish the candidate decision', () => {
    let accepted = 8;
    const changingPrevious = {
      ...previous,
      get accepted() {
        const captured = accepted;
        accepted = 0;
        return captured;
      },
    };

    const candidate = acceptanceDrop(changingPrevious, current, [], options);

    expect(candidate?.previous.accepted).toBe(8);
    expect(candidate?.previous.precision).toBe(0.8);
    expect(candidate?.drop).toBeGreaterThan(options.tolerance);
    expect(accepted).toBe(0);
  });

  it('keeps equality quiet and interprets scientific notation exactly', () => {
    expect(
      acceptanceDrop(previous, point(current.asOf, 6, 4), [], { ...options, tolerance: 0.2 }),
    ).toBeNull();
    expect(
      acceptanceDrop(previous, current, [], {
        tolerance: 4e-1,
        minimumDecisions: 5,
      }),
    ).toBeNull();
    expect(
      acceptanceDrop(previous, current, [], {
        tolerance: 1e-1,
        minimumDecisions: 5,
      })?.drop,
    ).toBe(0.4);
  });
});

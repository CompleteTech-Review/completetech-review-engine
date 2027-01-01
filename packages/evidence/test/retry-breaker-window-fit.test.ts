import { describe, expect, it } from 'vitest';
import { assessRetryBreakerWindowFit } from '../src/retry-breaker-window-fit.js';

const window = (scope: string, openedAtMs: number, reopenedAtMs: number) => ({
  scope,
  openedAtMs,
  reopenedAtMs,
});
const attempt = (
  id: string,
  scope: string,
  offsetMs: number | undefined,
  kind: 'initial' | 'retry' = 'retry',
  classification?: 'eligible' | 'half-open' | 'ineligible',
) => ({
  id,
  scope,
  ...(offsetMs === undefined ? {} : { offsetMs }),
  kind,
  ...(classification === undefined ? {} : { classification }),
});
const assess = (windows: unknown[], attempts: unknown[]) =>
  assessRetryBreakerWindowFit({
    windows: windows as Parameters<typeof assessRetryBreakerWindowFit>[0]['windows'],
    attempts: attempts as Parameters<typeof assessRetryBreakerWindowFit>[0]['attempts'],
  });

describe('retry breaker window fit', () => {
  it('uses open-start and reopen-exclusive boundaries and finds the first later attempt', () => {
    expect(
      assess(
        [window('providerA', 10, 20)],
        [
          attempt('before', 'providerA', 9),
          attempt('at-open', 'providerA', 10),
          attempt('at-close', 'providerA', 20, 'retry', 'eligible'),
          attempt('later', 'providerA', 21),
        ],
      ),
    ).toMatchObject({
      status: 'retries-in-open-window',
      matches: [
        { retryIds: ['at-open'], firstLaterEligibleAttempt: { id: 'at-close', offsetMs: 20 } },
      ],
    });
  });

  it('merges overlapping windows per scope and preserves separate breaker scopes', () => {
    const result = assess(
      [window('a', 5, 15), window('a', 10, 20), window('b', 8, 12)],
      [
        attempt('a1', 'a', 16),
        attempt('a2', 'a', 20, 'retry', 'eligible'),
        attempt('b1', 'b', 9),
        attempt('b2', 'b', 12, 'retry', 'eligible'),
      ],
    );
    expect(result.matches).toEqual([
      {
        scope: 'a',
        window: { openedAtMs: 5, reopenedAtMs: 20 },
        retryIds: ['a1'],
        firstLaterEligibleAttempt: { id: 'a2', offsetMs: 20 },
      },
      {
        scope: 'b',
        window: { openedAtMs: 8, reopenedAtMs: 12 },
        retryIds: ['b1'],
        firstLaterEligibleAttempt: { id: 'b2', offsetMs: 12 },
      },
    ]);
  });

  it('keeps multiple breaker cycles distinct and handles a changed explicit delay schedule', () => {
    const windows = [window('p', 10, 20), window('p', 30, 40)];
    const schedule = [
      attempt('r1', 'p', 15),
      attempt('r2', 'p', 25),
      attempt('r3', 'p', 35),
      attempt('r4', 'p', 40),
    ];
    expect(assess(windows, schedule).matches.map((m) => m.retryIds)).toEqual([['r1'], ['r3']]);
    expect(
      assess(
        windows,
        schedule.map((a) => (a.id === 'r2' ? { ...a, offsetMs: 32 } : a)),
      ).matches.map((m) => m.retryIds),
    ).toEqual([['r1'], ['r2', 'r3']]);
  });

  it('marks half-open or unclassified later attempts uncertain unless explicitly eligible', () => {
    const open = [window('p', 2, 5)];
    expect(
      assess(open, [attempt('retry', 'p', 3), attempt('probe', 'p', 5, 'retry', 'half-open')])
        .matches[0],
    ).toMatchObject({ laterAttemptUncertain: { id: 'probe' } });
    expect(
      assess(open, [attempt('retry', 'p', 3), attempt('probe', 'p', 5)]).matches[0],
    ).toMatchObject({ laterAttemptUncertain: { id: 'probe' } });
    expect(
      assess(open, [attempt('retry', 'p', 3), attempt('probe', 'p', 5, 'retry', 'eligible')])
        .matches[0],
    ).toMatchObject({ firstLaterEligibleAttempt: { id: 'probe' } });
  });

  it('reports missing offsets as unknown when no known violation is present', () => {
    expect(assess([window('p', 2, 5)], [attempt('unknown', 'p', undefined)])).toMatchObject({
      status: 'unknown',
      missingTimingAttemptIds: ['unknown'],
      matches: [],
    });
  });

  it('rejects malformed offsets, intervals, duplicates and oversized input', () => {
    for (const invalid of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN])
      expect(() => assess([window('p', 2, 5)], [attempt('r', 'p', invalid)])).toThrow(
        'invalid normalized input',
      );
    expect(() => assess([window('p', 5, 5)], [])).toThrow('invalid normalized input');
    expect(() => assess([], [attempt('x', 'p', 0), attempt('x', 'p', 1)])).toThrow(
      'invalid normalized input',
    );
    expect(() => assess(Array(1001).fill(window('p', 1, 2)), [])).toThrow(
      'invalid normalized input',
    );
  });
});

import { describe, expect, it } from 'vitest';
import { reviewQueueRetention } from '../src/queue-retention-review.js';

const headSha = 'c'.repeat(40);
const revision = 'queue-config@abc123';
const setting = (name: string, retention: unknown, scope = 'payments') => ({
  queue: { scope, name },
  revision,
  location: { file: 'queue.yaml', line: 12 },
  retention,
});
const minimum = (name: string, value: number, unit: string, scope = 'payments') => ({
  queue: { scope, name },
  revision,
  location: { file: 'requirements.yaml', line: 7 },
  purpose: 'recovery',
  duration: { value, unit },
});
const explicit = (value: number, unit: string) => ({ kind: 'explicit', duration: { value, unit } });
const assess = (settings: unknown[], minimums: unknown[]) =>
  reviewQueueRetention({ headSha, settings, minimums });

describe('offline queue retention review', () => {
  it('accepts exact boundaries and equivalent fixed units', () => {
    expect(assess([setting('q', explicit(2, 'h'))], [minimum('q', 120, 'm')]).observations).toEqual(
      [],
    );
    expect(assess([setting('q', explicit(7, 'd'))], [minimum('q', 1, 'w')]).observations).toEqual(
      [],
    );
  });

  it('reports shortened retention with scoped identity, revision and source', () => {
    expect(
      assess([setting('q', explicit(119, 'm'))], [minimum('q', 2, 'h')]).observations,
    ).toMatchObject([
      {
        code: 'retention-below-minimum',
        queue: { scope: 'payments', name: 'q' },
        revision,
        file: 'queue.yaml',
        line: 12,
        headSha,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps identical names in distinct scopes separate', () => {
    const result = assess(
      [setting('tasks', explicit(2, 'h'), 'alpha'), setting('tasks', explicit(1, 'h'), 'beta')],
      [minimum('tasks', 90, 'm', 'alpha'), minimum('tasks', 90, 'm', 'beta')],
    );
    expect(result.observations.map((item) => [item.queue.scope, item.code])).toEqual([
      ['beta', 'retention-below-minimum'],
    ]);
  });

  it('leaves absent, conflicting, inherited, unknown, and missing observations unresolved', () => {
    const states = ['absent', 'conflicting', 'inherited', 'unknown'].map((kind, index) =>
      setting(`q${index}`, { kind }),
    );
    const result = assess(states, [
      ...states.map((item, index) => minimum(`q${index}`, 1, 'h')),
      minimum('missing', 1, 'h'),
    ]);
    expect(result.observations).toHaveLength(5);
    expect(result.observations.every((item) => item.code === 'observation-unresolved')).toBe(true);
  });

  it('rejects revision drift and duplicate identities', () => {
    expect(() =>
      assess(
        [setting('q', explicit(1, 'h'))],
        [
          {
            ...minimum('q', 1, 'h'),
            revision: 'other-revision',
          },
        ],
      ),
    ).toThrow(/mixed revisions/);
    expect(() =>
      assess([setting('q', { kind: 'absent' })], [minimum('q', 1, 'h'), minimum('q', 2, 'h')]),
    ).toThrow(/Duplicate/);
  });

  it('rejects invalid, fractional, and oversized durations', () => {
    for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER]) {
      expect(() => assess([setting('q', explicit(value, 'w'))], [minimum('q', 1, 's')])).toThrow();
    }
    expect(() => assess([setting('q', explicit(1, 'month'))], [minimum('q', 1, 's')])).toThrow();
    expect(() => assess([setting('q', explicit(1, 's'))], [minimum('q', 1.1, 's')])).toThrow();
  });

  it('does not compare visibility timeout or capacity fields as retention', () => {
    expect(() =>
      reviewQueueRetention({
        headSha,
        settings: [
          {
            ...setting('q', { kind: 'unknown' }),
            visibilityTimeout: { value: 10, unit: 'd' },
            capacity: 100,
          },
        ],
        minimums: [minimum('q', 1, 'h')],
      }),
    ).toThrow();
  });
});

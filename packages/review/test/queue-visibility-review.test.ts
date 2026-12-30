import { describe, expect, it } from 'vitest';
import { reviewQueueVisibility } from '../src/queue-visibility-review.js';

const headSha = 'c'.repeat(40);
const revision = 'queue-config@abc123';
const visibility = (
  name: string,
  value: number,
  unit: string,
  scope = 'payments',
  renewal: 'enabled' | 'disabled' | 'unknown' = 'disabled',
) => ({
  queue: { scope, name },
  revision,
  location: { file: 'queue.yaml', line: 12 },
  duration: { value, unit },
  renewal,
});
const consumer = (
  name: string,
  value: number,
  unit: string,
  scope = 'payments',
  file = 'worker.ts',
) => ({
  queue: { scope, name },
  revision,
  location: { file, line: 8 },
  maximumProcessing: { value, unit },
});
const assess = (settings: unknown[], consumers: unknown[]) =>
  reviewQueueVisibility({ headSha, settings, consumers });

describe('offline queue visibility review', () => {
  it('accepts equal durations and exact unit conversions', () => {
    expect(
      assess(
        [visibility('equal', 60, 'seconds'), visibility('converted', 1, 'minute')],
        [consumer('equal', 1, 'minute'), consumer('converted', 60, 'seconds')],
      ).observations,
    ).toEqual([]);
  });

  it('reports a shorter fixed window with source, head and model attribution', () => {
    expect(
      assess([visibility('jobs', 30, 'seconds')], [consumer('jobs', 45, 'seconds')]).observations,
    ).toMatchObject([
      {
        code: 'visibility-window-short',
        queue: { scope: 'payments', name: 'jobs' },
        revision,
        file: 'queue.yaml',
        line: 12,
        headSha,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not flag a shorter window when renewal is enabled', () => {
    expect(
      assess(
        [visibility('jobs', 30, 'seconds', 'payments', 'enabled')],
        [consumer('jobs', 45, 'seconds')],
      ).observations,
    ).toEqual([]);
  });

  it('reports missing bounds, missing settings and unknown renewal as unknown', () => {
    const result = assess(
      [
        visibility('unknown-renewal', 5, 'seconds', 'payments', 'unknown'),
        visibility('no-bound', 5, 'seconds'),
      ],
      [
        consumer('orphan', 1, 'second'),
        consumer('unknown-renewal', 10, 'seconds'),
        { ...consumer('no-bound', 1, 'seconds'), maximumProcessing: undefined },
      ],
    );
    expect(result.observations.map((item) => item.code)).toEqual([
      'observation-unknown',
      'observation-unknown',
      'observation-unknown',
    ]);
  });

  it('assesses multiple consumers independently', () => {
    const result = assess(
      [visibility('jobs', 10, 'seconds')],
      [
        consumer('jobs', 5, 'seconds', 'payments', 'fast.ts'),
        consumer('jobs', 15, 'seconds', 'payments', 'slow.ts'),
      ],
    );
    expect(result.observations).toMatchObject([
      { code: 'visibility-window-short', file: 'queue.yaml' },
    ]);
  });

  it('keeps identical queue names distinct across scopes', () => {
    const result = assess(
      [visibility('tasks', 4, 'seconds', 'alpha'), visibility('tasks', 8, 'seconds', 'beta')],
      [consumer('tasks', 5, 'seconds', 'alpha'), consumer('tasks', 5, 'seconds', 'beta')],
    );
    expect(result.observations.map((item) => [item.queue.scope, item.code])).toEqual([
      ['alpha', 'visibility-window-short'],
    ]);
  });

  it('marks conflicting or incomparable declarations unknown', () => {
    const result = assess(
      [
        visibility('conflict', 5, 'seconds'),
        visibility('conflict', 8, 'seconds'),
        visibility('unit', 1, 'fortnight'),
      ],
      [consumer('conflict', 10, 'seconds'), consumer('unit', 1, 'fortnight')],
    );
    expect(result.observations.map((item) => item.code)).toEqual([
      'observation-unknown',
      'observation-unknown',
    ]);
  });

  it('rejects invalid values and mixed revisions', () => {
    expect(() => assess([visibility('q', 0, 'seconds')], [consumer('q', 2, 'seconds')])).toThrow();
    expect(() =>
      assess(
        [visibility('q', 2, 'seconds')],
        [{ ...consumer('q', 3, 'seconds'), revision: 'other' }],
      ),
    ).toThrow(/mixed revisions/);
  });
});

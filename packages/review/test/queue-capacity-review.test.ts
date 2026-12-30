import { describe, expect, it } from 'vitest';
import { reviewQueueCapacity } from '../src/queue-capacity-review.js';

const headSha = 'b'.repeat(40);
const revision = 'queue-config@abc123';
const setting = (name: string, value: unknown, scope = 'payments', file = 'queue.yaml') => ({
  queue: { scope, name },
  revision,
  location: { file, line: 12 },
  capacity: value,
});
const limit = (name: string, value: number, scope = 'payments') => ({
  queue: { scope, name },
  revision,
  location: { file: 'limits.json', line: 3 },
  maximum: { value, unit: 'messages' },
});
const assess = (settings: unknown[], limits: unknown[]) =>
  reviewQueueCapacity({ headSha, settings, limits });

describe('offline queue capacity review', () => {
  it('accepts capacity equal to its explicit maximum', () => {
    expect(
      assess(
        [setting('invoices', { kind: 'finite', value: 50, unit: 'messages' })],
        [limit('invoices', 50)],
      ).observations,
    ).toEqual([]);
  });

  it('reports a one-unit excess with source location, reviewed head and model attribution', () => {
    expect(
      assess(
        [setting('invoices', { kind: 'finite', value: 51, unit: 'messages' })],
        [limit('invoices', 50)],
      ).observations,
    ).toMatchObject([
      {
        code: 'capacity-exceeded',
        queue: { scope: 'payments', name: 'invoices' },
        revision,
        file: 'queue.yaml',
        line: 12,
        headSha,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports declared unbounded capacity and unknown capacity separately', () => {
    expect(
      assess(
        [setting('events', { kind: 'unbounded' }), setting('jobs', { kind: 'unknown' })],
        [limit('events', 20), limit('jobs', 20)],
      ).observations.map((item) => item.code),
    ).toEqual(['unbounded-capacity', 'observation-missing']);
  });

  it('keeps same display names distinct across scopes', () => {
    const result = assess(
      [
        setting('tasks', { kind: 'finite', value: 4, unit: 'messages' }, 'alpha'),
        setting('tasks', { kind: 'finite', value: 6, unit: 'messages' }, 'beta'),
      ],
      [limit('tasks', 5, 'alpha'), limit('tasks', 5, 'beta')],
    );
    expect(result.observations.map((item) => [item.queue.scope, item.code])).toEqual([
      ['beta', 'capacity-exceeded'],
    ]);
  });

  it('reports missing settings or limits as missing observations', () => {
    expect(assess([], [limit('lost', 10)]).observations[0]).toMatchObject({
      code: 'observation-missing',
      file: 'limits.json',
    });
    expect(
      assess([setting('orphan', { kind: 'finite', value: 2, unit: 'messages' })], []).observations,
    ).toMatchObject([{ code: 'observation-missing', file: 'queue.yaml' }]);
  });

  it('rejects inconsistent units, duplicate identities and mixed revisions', () => {
    expect(() =>
      assess([setting('q', { kind: 'finite', value: 2, unit: 'workers' })], [limit('q', 3)]),
    ).toThrow(/inconsistent units/);
    expect(() =>
      assess([setting('q', { kind: 'unknown' }), setting('q', { kind: 'unknown' })], []),
    ).toThrow(/Duplicate/);
    expect(() =>
      assess(
        [setting('q', { kind: 'unknown' })],
        [{ ...limit('other', 2), revision: 'other-revision' }],
      ),
    ).toThrow(/mixed revisions/);
  });

  it('rejects invalid limits and invalid review heads', () => {
    expect(() =>
      assess([setting('q', { kind: 'finite', value: 2, unit: 'messages' })], [limit('q', 0)]),
    ).toThrow();
    expect(() => reviewQueueCapacity({ headSha: 'bad', settings: [], limits: [] })).toThrow();
  });
});

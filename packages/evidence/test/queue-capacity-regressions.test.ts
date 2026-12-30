import { describe, expect, it } from 'vitest';
import { compareQueueCapacityRegressions } from '../src/queue-capacity-regressions.js';

const item = (
  scope: string,
  name: string,
  capacity: unknown,
  revision: string,
  file: string,
  line = 1,
) => ({ queue: { scope, name }, capacity, revision, location: { file, line } });
const finite = (value: number, unit = 'messages') => ({ kind: 'finite', value, unit });
const limit = (scope: string, name: string, maximum: number, unit = 'messages') => ({
  queue: { scope, name },
  maximum: { value: maximum, unit },
  location: { file: 'limits.yaml', line: 9 },
});
const compare = (base: unknown[], head: unknown[], limits: unknown[]) =>
  compareQueueCapacityRegressions({
    base: { revision: 'base-r1', settings: base },
    head: { revision: 'head-r2', settings: head },
    limits,
  });

describe('offline queue capacity regressions', () => {
  it('reports movement from exactly the limit to above it with both source coordinates', () => {
    const result = compare(
      [item('prod', 'jobs', finite(10), 'base-r1', 'old.yaml', 4)],
      [item('prod', 'jobs', finite(11), 'head-r2', 'new.yaml', 8)],
      [limit('prod', 'jobs', 10)],
    );
    expect(result.diagnostics).toMatchObject([
      {
        code: 'newly-exceeded-limit',
        queue: { scope: 'prod', name: 'jobs' },
        base: { revision: 'base-r1', location: { file: 'old.yaml', line: 4 }, value: 10 },
        head: { revision: 'head-r2', location: { file: 'new.yaml', line: 8 }, value: 11 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('separates newly unbounded, persistent exceeded, and persistent unbounded states', () => {
    const result = compare(
      [
        item('s', 'finite', finite(5), 'base-r1', 'base.yaml'),
        item('s', 'exceeded', finite(8), 'base-r1', 'base.yaml'),
        item('s', 'open', { kind: 'unbounded' }, 'base-r1', 'base.yaml'),
      ],
      [
        item('s', 'finite', { kind: 'unbounded' }, 'head-r2', 'head.yaml'),
        item('s', 'exceeded', finite(9), 'head-r2', 'head.yaml'),
        item('s', 'open', { kind: 'unbounded' }, 'head-r2', 'head.yaml'),
      ],
      [limit('s', 'finite', 5), limit('s', 'exceeded', 5), limit('s', 'open', 5)],
    );
    expect(result.diagnostics.map((x) => [x.queue.name, x.code])).toEqual([
      ['exceeded', 'persistent-exceeded-limit'],
      ['finite', 'newly-unbounded'],
      ['open', 'persistent-unbounded'],
    ]);
  });

  it('marks unavailable prior capacity uncertain instead of calling it a regression', () => {
    const result = compare(
      [item('s', 'q', { kind: 'unknown' }, 'base-r1', 'base.yaml')],
      [item('s', 'q', finite(7), 'head-r2', 'head.yaml')],
      [limit('s', 'q', 5)],
    );
    expect(result.diagnostics[0]).toMatchObject({ code: 'prior-capacity-uncertain' });
  });

  it('matches scope and name together and reports missing head settings as uncertain', () => {
    const result = compare(
      [item('a', 'q', finite(1), 'base-r1', 'a.yaml')],
      [item('b', 'q', finite(8), 'head-r2', 'b.yaml')],
      [limit('a', 'q', 2), limit('b', 'q', 2)],
    );
    expect(result.diagnostics.map((x) => [x.queue.scope, x.code])).toEqual([
      ['a', 'head-capacity-uncertain'],
      ['b', 'prior-capacity-uncertain'],
    ]);
  });

  it('distinguishes missing settings from missing limits and validates units', () => {
    expect(compare([], [], [limit('s', 'q', 2)]).diagnostics[0]?.code).toBe('capacity-unavailable');
    expect(
      compare(
        [item('s', 'q', finite(1), 'base-r1', 'a')],
        [item('s', 'q', finite(2), 'head-r2', 'b')],
        [],
      ).diagnostics[0]?.code,
    ).toBe('limit-missing');
    expect(() =>
      compare(
        [item('s', 'q', finite(1), 'base-r1', 'a')],
        [item('s', 'q', finite(3, 'workers'), 'head-r2', 'b')],
        [limit('s', 'q', 2)],
      ),
    ).toThrow(/inconsistent units/);
  });

  it('rejects duplicate identities, incoherent snapshot revisions and oversized inventories', () => {
    expect(() =>
      compare([item('s', 'q', finite(1), 'wrong-revision', 'a')], [], [limit('s', 'q', 2)]),
    ).toThrow(/revision/);
    expect(() =>
      compare(
        [item('s', 'q', finite(1), 'base-r1', 'a'), item('s', 'q', finite(1), 'base-r1', 'b')],
        [],
        [limit('s', 'q', 2)],
      ),
    ).toThrow(/duplicate/);
    expect(() =>
      compare(
        [],
        [],
        Array.from({ length: 1001 }, (_, i) => limit('s', `q${i}`, 1)),
      ),
    ).toThrow();
  });

  it('sorts diagnostics deterministically and does not mutate input', () => {
    const base = [
      item('z', 'q', finite(1), 'base-r1', 'a'),
      item('a', 'q', finite(1), 'base-r1', 'a'),
    ];
    const head = [
      item('z', 'q', finite(3), 'head-r2', 'z'),
      item('a', 'q', finite(3), 'head-r2', 'a'),
    ];
    const limits = [limit('z', 'q', 2), limit('a', 'q', 2)];
    const before = structuredClone({ base, head, limits });
    const result = compare(base, head, limits);
    expect(result).toEqual(compare(base, head, limits));
    expect(result.diagnostics.map((x) => x.queue.scope)).toEqual(['a', 'z']);
    expect({ base, head, limits }).toEqual(before);
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});

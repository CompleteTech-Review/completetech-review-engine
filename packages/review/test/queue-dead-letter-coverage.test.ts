import { describe, expect, it } from 'vitest';
import { reviewQueueDeadLetterCoverage } from '../src/queue-dead-letter-coverage.js';

const headSha = 'c'.repeat(40);
const revision = 'queue-config@abc123';
const setting = (
  name: string,
  deadLetter: unknown,
  scope = 'payments',
  deliveryLimit?: number,
) => ({
  queue: { scope, name },
  revision,
  location: { file: 'queues.yaml', line: 9 },
  deadLetter,
  ...(deliveryLimit === undefined ? {} : { deliveryLimit }),
});
const requirement = (
  name: string,
  routeRequired = true,
  scope = 'payments',
  maximumDeliveryLimit?: number,
) => ({
  queue: { scope, name },
  revision,
  location: { file: 'requirements.json', line: 4 },
  routeRequired,
  ...(maximumDeliveryLimit === undefined ? {} : { maximumDeliveryLimit }),
});
const configured = (name: string, scope = 'payments') => ({
  kind: 'configured',
  destination: { scope, name },
});
const assess = (
  settings: unknown[],
  requirements: unknown[],
  queues: Array<{ scope: string; name: string }> = [],
  complete = true,
) =>
  reviewQueueDeadLetterCoverage({
    headSha,
    settings,
    requirements,
    inventory: { complete, queues },
  });

describe('offline queue dead-letter coverage review', () => {
  it('reports missing required routes and preserves source, head, revision and evidence', () => {
    expect(
      assess([setting('source', { kind: 'none' })], [requirement('source')]).observations,
    ).toMatchObject([
      {
        code: 'missing-required-route',
        queue: { scope: 'payments', name: 'source' },
        revision,
        file: 'queues.yaml',
        line: 9,
        headSha,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(assess([], [requirement('absent')]).observations).toMatchObject([
      { code: 'missing-required-route', file: 'requirements.json' },
    ]);
  });

  it('distinguishes self-routing and only reports an absent destination against complete inventory', () => {
    const self = assess([setting('same', configured('same'))], []);
    expect(self.observations.map((item) => item.code)).toEqual(['route-to-self']);
    const absent = [setting('source', configured('gone'))];
    expect(assess(absent, [], [], false).observations).toEqual([]);
    expect(assess(absent, [], [], true).observations.map((item) => item.code)).toEqual([
      'unresolved-destination',
    ]);
  });

  it('matches identities by scope and accepts exact delivery-limit equality', () => {
    const result = assess(
      [setting('same', { kind: 'none' }, 'alpha', 5), setting('same', { kind: 'none' }, 'beta', 6)],
      [requirement('same', false, 'alpha', 5), requirement('same', false, 'beta', 5)],
    );
    expect(result.observations.map((item) => [item.queue.scope, item.code])).toEqual([
      ['beta', 'delivery-limit-exceeded'],
    ]);
  });

  it('does not infer an absent route requirement or delivery maximum', () => {
    expect(
      assess([setting('q', { kind: 'none' }, 'payments', 999)], [requirement('q', false)])
        .observations,
    ).toEqual([]);
  });

  it('reports a bounded multi-destination cycle once', () => {
    const settings = [
      setting('a', configured('b')),
      setting('b', configured('c')),
      setting('c', configured('a')),
    ];
    const result = assess(
      settings,
      [],
      [
        { scope: 'payments', name: 'a' },
        { scope: 'payments', name: 'b' },
        { scope: 'payments', name: 'c' },
      ],
    );
    expect(result.observations.map((item) => item.code)).toEqual(['dead-letter-cycle']);
  });

  it('rejects conflicting identities, mixed revisions and invalid inputs', () => {
    expect(() =>
      assess([setting('q', { kind: 'none' }), setting('q', configured('dest'))], []),
    ).toThrow(/Conflicting/);
    expect(() =>
      assess(
        [setting('q', { kind: 'none' })],
        [{ ...requirement('other'), revision: 'other-rev' }],
      ),
    ).toThrow(/mixed revisions/);
    expect(() =>
      assess([setting('q', { kind: 'none' })], [requirement('q', true, 'payments', 0)]),
    ).toThrow();
    expect(() =>
      reviewQueueDeadLetterCoverage({
        headSha: 'bad',
        settings: [],
        requirements: [],
        inventory: { complete: true, queues: [] },
      }),
    ).toThrow();
  });
});

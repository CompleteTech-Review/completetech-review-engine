import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertRoutingCollisions } from '../src/prometheus-alert-routing-collisions.js';

type Observation = {
  id: string;
  evaluation?: { evaluatedAtMs?: number; labels?: Record<string, string> };
};
const obs = (id: string, labels: Record<string, string>, evaluatedAtMs = 1_000): Observation => ({
  id,
  evaluation: { evaluatedAtMs, labels },
});
const compare = (
  before: Observation[],
  after: Observation[],
  routingLabels = ['cluster', 'service'],
) =>
  comparePrometheusAlertRoutingCollisions({
    before: { complete: true, observations: before },
    after: { complete: true, observations: after },
    routingLabels,
  });

describe('Prometheus alert routing collisions', () => {
  it('reports identities newly merged by a constant override of a distinguishing label', () => {
    const result = compare(
      [
        obs('case-a', { cluster: 'east', service: 'api' }),
        obs('case-b', { cluster: 'west', service: 'api' }),
      ],
      [
        obs('case-a', { cluster: 'all', service: 'api' }),
        obs('case-b', { cluster: 'all', service: 'api' }),
      ],
    );
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.identities).toEqual(['case-a', 'case-b']);
  });

  it('retains separation when another selected routing label differs', () => {
    const result = compare(
      [
        obs('case-a', { cluster: 'east', service: 'api' }),
        obs('case-b', { cluster: 'west', service: 'worker' }),
      ],
      [
        obs('case-a', { cluster: 'all', service: 'api' }),
        obs('case-b', { cluster: 'all', service: 'worker' }),
      ],
    );
    expect(result.groups).toEqual([]);
  });

  it('does not report a pair that was already grouped', () => {
    expect(
      compare(
        [
          obs('case-a', { cluster: 'east', service: 'api' }),
          obs('case-b', { cluster: 'east', service: 'api' }),
        ],
        [
          obs('case-a', { cluster: 'all', service: 'api' }),
          obs('case-b', { cluster: 'all', service: 'api' }),
        ],
      ).groups,
    ).toEqual([]);
  });

  it('keeps different evaluation times separate', () => {
    expect(
      compare(
        [
          obs('case-a', { cluster: 'east', service: 'api' }),
          obs('case-b', { cluster: 'west', service: 'api' }, 2_000),
        ],
        [
          obs('case-a', { cluster: 'all', service: 'api' }),
          obs('case-b', { cluster: 'all', service: 'api' }, 2_000),
        ],
      ).groups,
    ).toEqual([]);
  });

  it('preserves missing versus present empty labels', () => {
    const result = compare(
      [obs('case-a', { service: 'api' }), obs('case-b', { cluster: 'west', service: 'api' })],
      [obs('case-a', { service: 'api' }), obs('case-b', { cluster: '', service: 'api' })],
      ['cluster'],
    );
    expect(result.groups).toEqual([]);
  });

  it('is stable under input order and marks missing observations incomplete', () => {
    const before = [
      obs('case-a', { cluster: 'east', service: 'api' }),
      obs('case-b', { cluster: 'west', service: 'api' }),
    ];
    const after = [
      obs('case-a', { cluster: 'all', service: 'api' }),
      obs('case-b', { cluster: 'all', service: 'api' }),
    ];
    expect(compare(before, after)).toEqual(compare([...before].reverse(), [...after].reverse()));
    expect(compare([before[0]!], after).status).toBe('incomplete');
    expect(
      compare([obs('case-a', { cluster: 'east', service: 'api' }), { id: 'case-b' }], after).status,
    ).toBe('incomplete');
    expect(
      comparePrometheusAlertRoutingCollisions({
        before: { complete: false, observations: before },
        after: { complete: true, observations: after },
        routingLabels: ['cluster'],
      }).groups,
    ).toEqual([]);
  });

  it('rejects duplicate identities and duplicate routing labels', () => {
    expect(() => compare([obs('case-a', {})], [obs('case-a', {}), obs('case-a', {})])).toThrow();
    expect(() =>
      compare([obs('case-a', {})], [obs('case-a', {})], ['cluster', 'cluster']),
    ).toThrow();
  });
});

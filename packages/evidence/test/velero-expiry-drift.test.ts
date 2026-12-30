import { describe, expect, it } from 'vitest';
import {
  reviewVeleroExpiryDrift,
  type VeleroExpiryInventory,
  type VeleroExpirySchedule,
} from '../src/velero-expiry-drift.js';
const row = (
  namespace: string,
  name: string,
  amount: string,
  unit: 'h' | 'd' | 's' = 'd',
  extra: Partial<VeleroExpirySchedule> = {},
): VeleroExpirySchedule => ({
  namespace,
  name,
  revision: 'r1',
  paused: false,
  effectiveTtl: {
    kind: 'resolved',
    amount,
    unit,
    source: { file: `config/${namespace}.yaml`, line: 4 },
  },
  ...extra,
});
const inv = (...schedules: VeleroExpirySchedule[]): VeleroExpiryInventory => ({
  revision: 'r1',
  complete: true,
  schedules,
});
const compare = (base: VeleroExpiryInventory, head: VeleroExpiryInventory) =>
  reviewVeleroExpiryDrift({ base, head }).comparisons;
describe('reviewVeleroExpiryDrift', () => {
  it('detects a shortening even if the new duration could still meet a policy minimum', () => {
    expect(
      compare(inv(row('team', 'daily', '30')), inv(row('team', 'daily', '14')))[0]?.status,
    ).toBe('shortened');
  });
  it('compares mixed units exactly and recognizes equal durations', () => {
    expect(
      compare(inv(row('team', 'daily', '24', 'h')), inv(row('team', 'daily', '1', 'd')))[0]?.status,
    ).toBe('unchanged');
    expect(
      compare(inv(row('team', 'daily', '86400', 's')), inv(row('team', 'daily', '25', 'h')))[0]
        ?.status,
    ).toBe('increased');
  });
  it('keeps distinct namespace identities and sorts shuffled input deterministically', () => {
    const a = row('team-a', 'daily', '4'),
      b = row('team-b', 'daily', '8');
    const first = reviewVeleroExpiryDrift({
      base: inv(a, b),
      head: inv(row('team-b', 'daily', '7'), row('team-a', 'daily', '3')),
    });
    const second = reviewVeleroExpiryDrift({
      base: inv(b, a),
      head: inv(row('team-a', 'daily', '3'), row('team-b', 'daily', '7')),
    });
    expect(first.comparisons).toEqual(second.comparisons);
    expect(first.comparisons.map((x) => [x.id, x.status])).toEqual([
      ['team-a/daily', 'shortened'],
      ['team-b/daily', 'shortened'],
    ]);
  });
  it('keeps missing defaults, ambiguous identities, unresolved TTLs, and paused schedules distinct', () => {
    const cases = [
      [row('team', 'missing', '1', 'd', { effectiveTtl: { kind: 'missing-default' } }), 'unknown'],
      [row('team', 'ambig', '1', 'd', { effectiveTtl: { kind: 'ambiguous' } }), 'unknown'],
      [row('team', 'unknown', '1', 'd', { effectiveTtl: { kind: 'unresolved' } }), 'unknown'],
      [row('team', 'paused', '1', 'd', { paused: true }), 'paused'],
    ] as const;
    for (const [entry, status] of cases)
      expect(compare(inv(entry), inv(row(entry.namespace, entry.name, '2')))[0]?.status).toBe(
        status,
      );
    expect(
      compare(
        inv(row('team', 'dupe', '1'), row('team', 'dupe', '2')),
        inv(row('team', 'dupe', '1')),
      )[0]?.status,
    ).toBe('ambiguous');
  });
  it('does not infer an absent TTL or compare incomplete inventories', () => {
    const unresolved = {
      ...row('team', 'daily', '1'),
      effectiveTtl: { kind: 'missing-default' } as const,
    };
    expect(compare(inv(unresolved), inv(row('team', 'daily', '2')))[0]).toMatchObject({
      status: 'unknown',
      reasons: ['base-missing-default'],
    });
    expect(
      compare(
        { ...inv(row('team', 'daily', '4')), complete: false },
        inv(row('team', 'daily', '2')),
      )[0]?.status,
    ).toBe('unknown');
  });
  it('uses exact arbitrary precision duration arithmetic and preserves source locations', () => {
    const result = compare(
      inv(row('team', 'daily', '9007199254740993', 's')),
      inv(row('team', 'daily', '9007199254740992', 's')),
    )[0]!;
    expect(result.status).toBe('shortened');
    expect(result.baseSource).toEqual({ file: 'config/team.yaml', line: 4 });
    expect(() => compare(inv(row('team', 'daily', '0')), inv(row('team', 'daily', '1')))).toThrow(
      'invalid normalized input',
    );
  });
});

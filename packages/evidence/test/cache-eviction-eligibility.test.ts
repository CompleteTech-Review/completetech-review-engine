import { describe, expect, it } from 'vitest';
import {
  CACHE_EVICTION_ELIGIBILITY_VERSION,
  reviewCacheEvictionEligibility,
} from '../src/cache-eviction-eligibility.js';

const capacity = (
  environment: string,
  resource: string,
  state: 'bounded' | 'unlimited' | 'unknown' = 'bounded',
) => ({ environment, resource, capacity: state, source: { file: 'capacity.yaml', line: 4 } });
const policy = (
  environment: string,
  resource: string,
  currentMode: string,
  proposedMode = currentMode,
) => ({
  environment,
  resource,
  currentMode,
  proposedMode,
  source: { file: 'policy.yaml', line: 9 },
});
const inventory = (
  environment: string,
  resource: string,
  expiries: Array<'expiring' | 'non-expiring' | 'unknown'>,
  complete = true,
) => ({
  environment,
  resource,
  complete,
  source: { file: 'families.yaml', line: 2 },
  families: expiries.map((expiry, index) => ({
    name: `family-${index}`,
    expiry,
    source: { file: 'families.yaml', line: index + 3 },
  })),
});
const run = (capacities: unknown[], policies: unknown[], inventories: unknown[]) =>
  reviewCacheEvictionEligibility({ capacities, policies, inventories });

describe('offline cache eviction eligibility review', () => {
  it('joins capacity, policy and complete family inventory for mixed expiry coverage', () => {
    const result = run(
      [capacity('prod', 'sessions')],
      [policy('prod', 'sessions', 'capacity-based', 'expiry-only')],
      [inventory('prod', 'sessions', ['expiring', 'non-expiring'])],
    );
    expect(result.version).toBe(CACHE_EVICTION_ELIGIBILITY_VERSION);
    expect(result.observations.find(({ resource }) => resource === 'sessions')).toMatchObject({
      code: 'eligible',
      policyChanged: true,
      familyCount: 2,
      expiringFamilyCount: 1,
      evidenceLevel: 'model_inferred',
      evidenceGaps: [],
    });
    expect(JSON.stringify(result)).not.toContain('family-0');
  });

  it('flags changing to expiry-only after the final TTL family is removed', () => {
    expect(
      run(
        [capacity('prod', 'sessions')],
        [policy('prod', 'sessions', 'capacity-based', 'expiry-only')],
        [inventory('prod', 'sessions', ['non-expiring'])],
      ).observations[0],
    ).toMatchObject({
      code: 'expiry-only-without-expiring-families',
      policyChanged: true,
      familyCount: 1,
      expiringFamilyCount: 0,
    });
  });

  it('distinguishes unchanged expiry-only policy from a changed policy and explicit no eviction', () => {
    const result = run(
      [capacity('prod', 'sessions'), capacity('prod', 'jobs'), capacity('prod', 'audit')],
      [
        policy('prod', 'sessions', 'expiry-only'),
        policy('prod', 'jobs', 'capacity-based', 'expiry-only'),
        policy('prod', 'audit', 'capacity-based', 'no-eviction'),
      ],
      [
        inventory('prod', 'sessions', ['non-expiring']),
        inventory('prod', 'jobs', ['non-expiring']),
        inventory('prod', 'audit', []),
      ],
    );
    expect(
      result.observations.map(({ resource, code, policyChanged }) => [
        resource,
        code,
        policyChanged,
      ]),
    ).toEqual([
      ['audit', 'explicit-no-eviction', true],
      ['jobs', 'expiry-only-without-expiring-families', true],
      ['sessions', 'no-eligible-entries', false],
    ]);
  });

  it('keeps environments distinct and reports unlimited resources', () => {
    const result = run(
      [
        capacity('prod', 'redis'),
        capacity('staging', 'redis'),
        capacity('dev', 'redis', 'unlimited'),
      ],
      [
        policy('prod', 'redis', 'expiry-only'),
        policy('staging', 'redis', 'expiry-only'),
        policy('dev', 'redis', 'capacity-based'),
      ],
      [
        inventory('prod', 'redis', ['expiring']),
        inventory('staging', 'redis', ['non-expiring']),
        inventory('dev', 'redis', []),
      ],
    );
    expect(result.observations.map(({ environment, code }) => [environment, code])).toEqual([
      ['dev', 'unlimited'],
      ['prod', 'eligible'],
      ['staging', 'no-eligible-entries'],
    ]);
  });

  it('reports missing or incomplete family observations as evidence gaps', () => {
    const result = run(
      [capacity('prod', 'sessions'), capacity('prod', 'jobs')],
      [policy('prod', 'sessions', 'expiry-only'), policy('prod', 'jobs', 'expiry-only')],
      [inventory('prod', 'jobs', ['non-expiring'], false)],
    );
    expect(result.observations.find(({ resource }) => resource === 'sessions')).toMatchObject({
      code: 'evidence-incomplete',
      evidenceGaps: ['family-inventory-missing'],
    });
    expect(result.observations.find(({ resource }) => resource === 'jobs')).toMatchObject({
      code: 'evidence-incomplete',
      evidenceGaps: ['family-inventory-incomplete'],
    });
  });

  it('does not infer eligibility from unknown capacity, mode or family expiry', () => {
    const result = run(
      [capacity('prod', 'sessions', 'unknown')],
      [policy('prod', 'sessions', 'unknown')],
      [inventory('prod', 'sessions', ['unknown'])],
    );
    expect(result.observations[0]?.code).toBe('evidence-incomplete');
    expect(result.observations[0]?.evidenceGaps).toEqual([
      'capacity-unknown',
      'eviction-mode-unknown',
      'family-expiry-unknown',
    ]);
  });

  it('rejects malformed or oversized normalized inputs without echoing configuration', () => {
    expect(() =>
      reviewCacheEvictionEligibility({
        capacities: [],
        policies: [],
        inventories: [],
        extra: 'secret',
      }),
    ).toThrow('invalid normalized cache eviction eligibility input');
    expect(() =>
      run(
        Array.from({ length: 1001 }, () => capacity('prod', 'redis')),
        [],
        [],
      ),
    ).toThrow('invalid normalized cache eviction eligibility input');
    expect(() => run([capacity('prod', 'redis'), capacity('prod', 'redis')], [], [])).toThrow(
      'invalid normalized cache eviction eligibility input',
    );
  });
});

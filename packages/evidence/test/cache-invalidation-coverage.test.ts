import { describe, expect, it } from 'vitest';
import { reviewCacheInvalidationCoverage } from '../src/cache-invalidation-coverage.js';

const src = (file: string, line = 1) => ({ file, line });
const writer = (
  keyFamily: string | null,
  file = 'writer.ts',
  environment = 'prod',
  resource = 'accounts',
  mutation = 'save',
) => ({ environment, resource, mutation, keyFamily, source: src(file) });
const direct = (
  target: string,
  file = 'invalidate.ts',
  environment = 'prod',
  mutation = 'save',
) => ({ environment, mutation, kind: 'direct' as const, target, source: src(file) });
const groupInvalidation = (
  target: string,
  file = 'invalidate.ts',
  environment = 'prod',
  mutation = 'save',
) => ({ environment, mutation, kind: 'group' as const, target, source: src(file) });
const group = (name: string, keyFamilies: string[], file = 'groups.ts', environment = 'prod') => ({
  environment,
  group: name,
  keyFamilies,
  source: src(file),
});
const snapshot = (
  writers: unknown[] = [],
  invalidations: unknown[] = [],
  groups: unknown[] = [],
) => ({ writers, invalidations, groups });
const requirement = (
  keyFamily = 'account-by-id',
  environment = 'prod',
  resource = 'accounts',
  mutation = 'save',
) => ({ environment, resource, mutation, keyFamily, source: src('requirements.yaml', 4) });
const review = (previous: unknown, current: unknown, requirements: unknown[] = [requirement()]) =>
  reviewCacheInvalidationCoverage({ previous, current, requirements });

describe('offline cache invalidation coverage', () => {
  it('detects a lost direct invalidator and reports declaration locations', () => {
    const result = review(
      snapshot([writer('account-by-id')], [direct('account-by-id')]),
      snapshot([writer('account-by-id', 'new-writer.ts')]),
    );
    expect(result.observations).toEqual([
      {
        environment: 'prod',
        resource: 'accounts',
        mutation: 'save',
        keyFamily: 'account-by-id',
        status: 'invalidation-regression',
        evidenceLevel: 'model_inferred',
        sources: [
          { role: 'previous-invalidation', file: 'invalidate.ts', line: 1 },
          { role: 'current-writer', file: 'new-writer.ts', line: 1 },
          { role: 'requirement', file: 'requirements.yaml', line: 4 },
          { role: 'previous-writer', file: 'writer.ts', line: 1 },
        ],
      },
    ]);
  });

  it('accepts direct invalidation and a surviving grouped invalidation as alternate paths', () => {
    const previous = snapshot([writer('account-by-id')], [direct('account-by-id')]);
    expect(
      review(previous, snapshot([writer('account-by-id')], [direct('account-by-id')]))
        .observations[0]?.status,
    ).toBe('covered');
    const current = snapshot(
      [writer('account-by-id')],
      [groupInvalidation('accounts')],
      [group('accounts', ['account-by-id'])],
    );
    expect(review(previous, current).observations[0]?.status).toBe('covered');
  });

  it('reports a changed namespace even when the previous namespace had coverage', () => {
    const result = review(
      snapshot([writer('account-by-id')], [direct('account-by-id')]),
      snapshot([writer('account-by-slug', 'writer-v2.ts')]),
    );
    expect(result.observations[0]).toMatchObject({
      keyFamily: 'account-by-slug',
      status: 'namespace-changed',
      evidenceLevel: 'model_inferred',
    });
  });

  it('keeps identical resource and family identities independent across environments', () => {
    const result = review(
      snapshot(
        [
          writer('account-by-id', 'prod-writer.ts'),
          writer('account-by-id', 'stage-writer.ts', 'stage'),
        ],
        [direct('account-by-id')],
      ),
      snapshot(
        [
          writer('account-by-id', 'prod-writer.ts'),
          writer('account-by-id', 'stage-writer.ts', 'stage'),
        ],
        [direct('account-by-id')],
      ),
      [requirement(), requirement('account-by-id', 'stage')],
    );
    expect(result.observations.map((item) => [item.environment, item.status])).toEqual([
      ['prod', 'covered'],
      ['stage', 'uncovered'],
    ]);
  });

  it('finds a newly added write in a tracked mutation without an invalidator', () => {
    const result = review(snapshot(), snapshot([writer('account-by-id', 'new-write.ts')]));
    expect(result.observations[0]).toMatchObject({
      status: 'new-write-uncovered',
      sources: expect.arrayContaining([{ role: 'current-writer', file: 'new-write.ts', line: 1 }]),
    });

    const additionalWriter = review(
      snapshot([writer('account-by-id')], [direct('account-by-id')]),
      snapshot(
        [writer('account-by-id'), writer('account-by-email', 'additional-write.ts')],
        [direct('account-by-id')],
      ),
    );
    expect(additionalWriter.observations).toEqual([
      expect.objectContaining({ keyFamily: 'account-by-email', status: 'new-write-uncovered' }),
      expect.objectContaining({ keyFamily: 'account-by-id', status: 'covered' }),
    ]);
  });

  it('leaves unresolved dynamic keys inconclusive and ignores TTL-only families outside requirements', () => {
    const result = review(
      snapshot([writer('account-by-id')]),
      snapshot([
        writer(null, 'dynamic.ts'),
        writer('ttl-only-family', 'ttl.ts', 'prod', 'sessions', 'refresh'),
      ]),
    );
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      status: 'dynamic-key-inconclusive',
      keyFamily: 'account-by-id',
    });
  });

  it('uses deterministic output ordering and rejects malformed or oversized normalized input', () => {
    const result = review(
      snapshot(),
      snapshot([
        writer('z-family', 'z.ts', 'prod', 'z-resource', 'z-write'),
        writer('a-family', 'a.ts', 'dev', 'a-resource', 'a-write'),
      ]),
      [
        requirement('z-family', 'prod', 'z-resource', 'z-write'),
        requirement('a-family', 'dev', 'a-resource', 'a-write'),
      ],
    );
    expect(result.observations.map(({ environment }) => environment)).toEqual(['dev', 'prod']);
    expect(() =>
      reviewCacheInvalidationCoverage({
        previous: snapshot(),
        current: snapshot(),
        requirements: new Array(1001).fill(requirement()),
      }),
    ).toThrow('invalid normalized cache invalidation input');
    expect(() =>
      reviewCacheInvalidationCoverage({
        previous: snapshot(),
        current: snapshot(),
        requirements: [{ ...requirement(), unexpected: true }],
      }),
    ).toThrow('invalid normalized cache invalidation input');
  });
});

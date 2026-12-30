import { describe, expect, it, vi } from 'vitest';
import { collectShipReadyEnvironmentHealth } from '../src/shipready-environment-health.js';

const digest = 'b'.repeat(64);
const makeTarget = (environment: string, installationId: number) => {
  const scope = { installationId, repositoryId: 20 + installationId, headSha: 'a'.repeat(40) };
  return {
    environment,
    scope,
    expectedArtifactDigest: digest,
    required: ['approval'],
    provenance: { ...scope, artifactDigest: digest, verification: 'verified' as const },
    releaseEvidence: {
      complete: true,
      items: [{ ...scope, artifactDigest: digest, name: 'approval' }],
    },
  };
};

const observation = (target: ReturnType<typeof makeTarget>, observedAt = 1_000) => ({
  environment: target.environment,
  ...target.scope,
  artifactDigest: target.expectedArtifactDigest,
  status: 'healthy' as const,
  observedAt,
});

const collect = (
  targets: ReturnType<typeof makeTarget>[],
  readers: Record<string, (request: unknown) => Promise<unknown>>,
) =>
  collectShipReadyEnvironmentHealth({
    targets,
    healthReaders: readers,
    now: () => 1_000,
    maxObservationAgeMs: 500,
  });

describe('collectShipReadyEnvironmentHealth', () => {
  it('keeps identical artifacts independently bound to each required environment', async () => {
    const staging = makeTarget('staging', 1);
    const production = makeTarget('production', 2);
    const stagingReader = vi.fn(async () => observation(staging));
    const productionReader = vi.fn(async () => observation(production));

    const result = await collect([production, staging], {
      staging: stagingReader,
      production: productionReader,
    });

    expect(stagingReader).toHaveBeenCalledWith({
      environment: 'staging',
      ...staging.scope,
      artifactDigest: digest,
    });
    expect(productionReader).toHaveBeenCalledWith({
      environment: 'production',
      ...production.scope,
      artifactDigest: digest,
    });
    expect(result.environments.map(({ environment }) => environment)).toEqual([
      'production',
      'staging',
    ]);
    expect(
      result.environments.every(({ assessment }) => assessment.health.status === 'healthy'),
    ).toBe(true);
    expect(result.missingEvidence).toEqual([]);
    expect(result.unknown).toEqual([]);
  });

  it('rejects swapped environment responses even when artifact digests match', async () => {
    const staging = makeTarget('staging', 1);
    const production = makeTarget('production', 2);
    const result = await collect([staging, production], {
      staging: async () => observation(production),
      production: async () => observation(staging),
    });

    expect(result.environments.map(({ assessment }) => assessment.health)).toEqual([
      { status: 'unknown', evidenceLevel: null },
      { status: 'unknown', evidenceLevel: null },
    ]);
    expect(result.unknown).toEqual([
      { environment: 'production', area: 'health' },
      { environment: 'staging', area: 'health' },
    ]);
  });

  it('keeps an outdated deployment of the same artifact unknown', async () => {
    const target = makeTarget('production', 1);
    const result = await collect([target], {
      production: async () => ({ ...observation(target), headSha: 'c'.repeat(40) }),
    });
    expect(result.environments[0]?.assessment.health).toEqual({
      status: 'unknown',
      evidenceLevel: null,
    });
  });

  it('preserves a healthy sibling when one environment reader fails', async () => {
    const staging = makeTarget('staging', 1);
    const production = makeTarget('production', 2);
    const result = await collect([staging, production], {
      staging: async () => observation(staging),
      production: async () => {
        throw new Error('private reader detail');
      },
    });
    expect(
      result.environments.find(({ environment }) => environment === 'staging')?.assessment.health
        .status,
    ).toBe('healthy');
    expect(
      result.environments.find(({ environment }) => environment === 'production')?.assessment.health
        .status,
    ).toBe('unknown');
    expect(result.unknown).toEqual([{ environment: 'production', area: 'health' }]);
    expect(JSON.stringify(result)).not.toContain('private reader detail');
  });

  it('keeps stale observations unknown and reports missing required evidence', async () => {
    const target = {
      ...makeTarget('production', 1),
      releaseEvidence: { complete: true, items: [] },
    };
    const result = await collect([target], {
      production: async () => observation(target, 499),
    });
    expect(result.environments[0]?.assessment.health.status).toBe('unknown');
    expect(result.environments[0]?.assessment.releaseEvidence).toEqual([
      { name: 'approval', status: 'missing' },
    ]);
    expect(result.missingEvidence).toEqual([{ environment: 'production', name: 'approval' }]);
  });

  it('returns an empty deterministic summary for an empty required roster', async () => {
    await expect(collect([], {})).resolves.toEqual({
      environments: [],
      missingEvidence: [],
      unknown: [],
    });
  });
});

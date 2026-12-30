import { describe, expect, it, vi } from 'vitest';
import { collectShipReadyEvidence } from '../src/shipready-health-collection.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const digest = 'b'.repeat(64);
const provenance = { ...scope, artifactDigest: digest, verification: 'verified' as const };
const releaseEvidence = {
  complete: true,
  items: [{ ...scope, artifactDigest: digest, name: 'approval' }],
};
const observation = {
  ...scope,
  artifactDigest: digest,
  status: 'healthy' as const,
  observedAt: 1_000,
};
const collect = (
  healthReader: (input: typeof scope & { artifactDigest: string }) => Promise<unknown>,
) =>
  collectShipReadyEvidence({
    scope,
    expectedArtifactDigest: digest,
    required: ['approval'],
    provenance,
    releaseEvidence,
    healthReader,
    now: () => 1_000,
    maxObservationAgeMs: 500,
  });

describe('collectShipReadyEvidence', () => {
  it('passes matching health through as runtime verified', async () => {
    const healthReader = vi.fn(async (input) => {
      expect(input).toEqual({ ...scope, artifactDigest: digest });
      return observation;
    });
    await expect(collect(healthReader)).resolves.toEqual({
      provenance: 'verified',
      releaseEvidence: [{ name: 'approval', status: 'present' }],
      health: { status: 'healthy', evidenceLevel: 'runtime_verified' },
    });
    expect(healthReader).toHaveBeenCalledTimes(1);
  });

  it('preserves an unhealthy matching observation', async () => {
    await expect(
      collect(async () => ({ ...observation, status: 'unhealthy' })),
    ).resolves.toMatchObject({
      health: { status: 'unhealthy', evidenceLevel: 'runtime_verified' },
    });
  });

  it('keeps rejected reads unknown and hides raw diagnostics', async () => {
    const diagnostic = 'secret endpoint detail';
    const result = await collect(async () => {
      throw new Error(diagnostic);
    });
    expect(result.health).toEqual({ status: 'unknown', evidenceLevel: null });
    expect(JSON.stringify(result)).not.toContain(diagnostic);
  });

  it('keeps mismatched digest, stale head, and future observations unknown', async () => {
    for (const response of [
      { ...observation, artifactDigest: 'c'.repeat(64) },
      { ...observation, headSha: 'd'.repeat(40) },
      { ...observation, observedAt: 0 },
    ]) {
      await expect(collect(async () => response)).resolves.toMatchObject({
        health: { status: 'unknown', evidenceLevel: null },
      });
    }
    await expect(
      collect(async () => ({ ...observation, observedAt: 1_001 })),
    ).resolves.toMatchObject({
      health: { status: 'unknown', evidenceLevel: null },
    });
  });

  it('does not promote incomplete required evidence to success', async () => {
    const result = await collectShipReadyEvidence({
      scope,
      expectedArtifactDigest: digest,
      required: ['approval', 'tests'],
      provenance,
      releaseEvidence: { complete: false, items: [] },
      healthReader: async () => observation,
      now: () => 1_000,
      maxObservationAgeMs: 500,
    });
    expect(result.releaseEvidence).toEqual([
      { name: 'approval', status: 'unknown' },
      { name: 'tests', status: 'unknown' },
    ]);
    expect(result.health).toEqual({ status: 'healthy', evidenceLevel: 'runtime_verified' });
  });

  it('rejects provenance bound to a different artifact digest', async () => {
    await expect(
      collectShipReadyEvidence({
        scope,
        expectedArtifactDigest: digest,
        required: ['approval'],
        provenance: { ...provenance, artifactDigest: 'c'.repeat(64) },
        releaseEvidence,
        healthReader: async () => observation,
        now: () => 1_000,
        maxObservationAgeMs: 500,
      }),
    ).rejects.toThrow('ShipReady evidence scope mismatch');
  });
});

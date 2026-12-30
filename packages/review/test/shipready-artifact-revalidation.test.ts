import { describe, expect, it, vi } from 'vitest';
import {
  collectShipReadyEvidenceWithArtifactRevalidation,
  type ShipReadyArtifactBinding,
} from '../src/shipready-artifact-revalidation.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const digest = 'b'.repeat(64);
const binding: ShipReadyArtifactBinding = { ...scope, artifactDigest: digest };
const provenance = { ...binding, verification: 'verified' as const };
const releaseEvidence = {
  complete: true,
  items: [{ ...binding, name: 'approval' }],
};
const observation = { ...binding, status: 'healthy' as const, observedAt: 1_000 };
const baseInput = {
  scope,
  expectedArtifactDigest: digest,
  required: ['approval'],
  provenance,
  releaseEvidence,
  healthReader: async () => observation,
  now: () => 1_000,
  maxObservationAgeMs: 500,
};

function collect(readArtifact: () => Promise<ShipReadyArtifactBinding>) {
  return collectShipReadyEvidenceWithArtifactRevalidation(baseInput, { readArtifact });
}

describe('collectShipReadyEvidenceWithArtifactRevalidation', () => {
  it('keeps a fresh assessment when independent artifact observations match', async () => {
    const readArtifact = vi.fn(async () => binding);
    await expect(collect(readArtifact)).resolves.toEqual({
      status: 'available',
      assessment: {
        provenance: 'verified',
        releaseEvidence: [{ name: 'approval', status: 'present' }],
        health: { status: 'healthy', evidenceLevel: 'runtime_verified' },
      },
    });
    expect(readArtifact).toHaveBeenCalledTimes(2);
  });

  it('keeps stable assessment and marks expired health unknown', async () => {
    const result = await collectShipReadyEvidenceWithArtifactRevalidation(
      { ...baseInput, now: () => 1_501 },
      { readArtifact: async () => binding },
    );
    expect(result).toMatchObject({
      status: 'available',
      assessment: { health: { status: 'unknown', evidenceLevel: null } },
    });
  });

  it('does not collect health when the initial authoritative artifact differs', async () => {
    const healthReader = vi.fn(async () => observation);
    const result = await collectShipReadyEvidenceWithArtifactRevalidation(
      { ...baseInput, healthReader },
      { readArtifact: async () => ({ ...binding, artifactDigest: 'c'.repeat(64) }) },
    );
    expect(result).toEqual({ status: 'unavailable', reason: 'artifact_changed' });
    expect(healthReader).not.toHaveBeenCalled();
  });

  it('discards collection if the selected artifact is rebuilt on the same head', async () => {
    const readArtifact = vi
      .fn<() => Promise<ShipReadyArtifactBinding>>()
      .mockResolvedValueOnce(binding)
      .mockResolvedValueOnce({ ...binding, artifactDigest: 'c'.repeat(64) });
    await expect(collect(readArtifact)).resolves.toEqual({
      status: 'unavailable',
      reason: 'artifact_changed',
    });
  });

  it('discards collection when the head changes', async () => {
    const readArtifact = vi
      .fn<() => Promise<ShipReadyArtifactBinding>>()
      .mockResolvedValueOnce(binding)
      .mockResolvedValueOnce({ ...binding, headSha: 'c'.repeat(40) });
    await expect(collect(readArtifact)).resolves.toEqual({
      status: 'unavailable',
      reason: 'scope_changed',
    });
  });

  it('discards collection when the installation changes', async () => {
    const readArtifact = vi
      .fn<() => Promise<ShipReadyArtifactBinding>>()
      .mockResolvedValueOnce(binding)
      .mockResolvedValueOnce({ ...binding, installationId: 3 });
    await expect(collect(readArtifact)).resolves.toEqual({
      status: 'unavailable',
      reason: 'scope_changed',
    });
  });

  it('returns unavailable when either authoritative read fails', async () => {
    const beforeFailure = vi.fn().mockRejectedValue(new Error('private reader detail'));
    await expect(collect(beforeFailure)).resolves.toEqual({
      status: 'unavailable',
      reason: 'reader_failure',
    });
    const afterFailure = vi
      .fn<() => Promise<ShipReadyArtifactBinding>>()
      .mockResolvedValueOnce(binding)
      .mockRejectedValueOnce(new Error('private reader detail'));
    const result = await collect(afterFailure);
    expect(result).toEqual({ status: 'unavailable', reason: 'reader_failure' });
    expect(JSON.stringify(result)).not.toContain('private reader detail');
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  collectShipReadyReleaseInventory,
  type ShipReadyReleaseEvidenceReader,
  type ShipReadyReleaseEvidenceRequest,
} from '../src/shipready-release-inventory.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const artifactDigest = 'b'.repeat(64);
const provenance = { ...scope, artifactDigest, verification: 'verified' as const };
const health = { ...scope, artifactDigest, status: 'healthy' as const, observedAt: 1_000 };
type Page = {
  installationId: number;
  repositoryId: number;
  headSha: string;
  artifactDigest: string;
  items: { name: string }[];
  nextCursor: string | null;
};
const page = (items: string[], nextCursor: string | null): Page => ({
  ...scope,
  artifactDigest,
  items: items.map((name) => ({ name })),
  nextCursor,
});
const run = (releaseEvidenceReader: ShipReadyReleaseEvidenceReader) =>
  collectShipReadyReleaseInventory({
    scope,
    expectedArtifactDigest: artifactDigest,
    required: ['approval', 'tests', 'security'],
    provenance,
    releaseEvidenceReader,
    healthReader: async () => health,
    now: () => 1_000,
    maxObservationAgeMs: 500,
  });

describe('collectShipReadyReleaseInventory', () => {
  it('deduplicates overlapping pages deterministically and assesses complete evidence', async () => {
    const reader = vi.fn(async ({ cursor }: ShipReadyReleaseEvidenceRequest) =>
      cursor === null ? page(['tests', 'approval'], 'next') : page(['tests', 'security'], null),
    );

    await expect(run(reader)).resolves.toEqual({
      provenance: 'verified',
      releaseEvidence: [
        { name: 'approval', status: 'present' },
        { name: 'tests', status: 'present' },
        { name: 'security', status: 'present' },
      ],
      health: { status: 'healthy', evidenceLevel: 'runtime_verified' },
    });
    expect(reader.mock.calls.map(([request]) => request)).toEqual([
      { ...scope, artifactDigest, cursor: null },
      { ...scope, artifactDigest, cursor: 'next' },
    ]);
  });

  it('allows empty intermediate pages and requires a terminal page', async () => {
    const reader = vi.fn(async ({ cursor }: ShipReadyReleaseEvidenceRequest) => {
      if (cursor === null) return page([], 'empty');
      if (cursor === 'empty') return page([], 'final');
      return page(['approval'], null);
    });
    await expect(run(reader)).resolves.toMatchObject({
      releaseEvidence: [
        { name: 'approval', status: 'present' },
        { name: 'tests', status: 'missing' },
        { name: 'security', status: 'missing' },
      ],
    });
    expect(reader).toHaveBeenCalledTimes(3);
  });

  it('leaves coverage incomplete when the final page changes artifact digest', async () => {
    const reader = vi.fn(async ({ cursor }: ShipReadyReleaseEvidenceRequest) =>
      cursor === null
        ? page(['approval'], 'last')
        : { ...page(['tests'], null), artifactDigest: 'c'.repeat(64) },
    );
    await expect(run(reader)).resolves.toMatchObject({
      releaseEvidence: [
        { name: 'approval', status: 'present' },
        { name: 'tests', status: 'unknown' },
        { name: 'security', status: 'unknown' },
      ],
    });
  });

  it('keeps unavailable reads unknown and does not expose reader diagnostics', async () => {
    const secret = 'private reader diagnostic';
    const reader = vi.fn(async () => {
      throw new Error(secret);
    });
    const result = await run(reader);
    expect(result.releaseEvidence).toEqual([
      { name: 'approval', status: 'unknown' },
      { name: 'tests', status: 'unknown' },
      { name: 'security', status: 'unknown' },
    ]);
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('does not treat repeated cursors or changed scope as complete coverage', async () => {
    const repeated = vi.fn(async () => page(['approval'], 'again'));
    await expect(run(repeated)).resolves.toMatchObject({
      releaseEvidence: [
        { name: 'approval', status: 'present' },
        { status: 'unknown' },
        { status: 'unknown' },
      ],
    });
    expect(repeated).toHaveBeenCalledTimes(2);

    await expect(
      run(async ({ cursor }) =>
        cursor === null ? page([], 'wrong-scope') : { ...page([], null), repositoryId: 99 },
      ),
    ).resolves.toMatchObject({
      releaseEvidence: [{ status: 'unknown' }, { status: 'unknown' }, { status: 'unknown' }],
    });
  });

  it('caps unique items at the assessor bound and leaves overflow incomplete', async () => {
    const reader = vi.fn(async () =>
      page(
        Array.from({ length: 2001 }, (_, i) => `item-${i}`),
        null,
      ),
    );
    const result = await collectShipReadyReleaseInventory({
      scope,
      expectedArtifactDigest: artifactDigest,
      required: ['absent'],
      provenance,
      releaseEvidenceReader: reader,
      healthReader: async () => health,
      now: () => 1_000,
      maxObservationAgeMs: 500,
    });
    expect(result.releaseEvidence).toEqual([{ name: 'absent', status: 'unknown' }]);
    expect(reader).toHaveBeenCalledTimes(1);
  });
});

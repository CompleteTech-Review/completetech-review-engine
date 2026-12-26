import { describe, expect, it } from 'vitest';
import { assessShipReadyEvidence } from '../src/ship-ready-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const digest = 'b'.repeat(64);
const snapshot = {
  scope,
  artifactDigest: digest,
  provenance: { ...scope, artifactDigest: digest, verification: 'verified' as const },
  releaseEvidence: {
    complete: true,
    items: [{ ...scope, artifactDigest: digest, name: 'approval' }],
  },
  health: { ...scope, status: 'healthy' as const },
};

describe('ShipReady enhanced evidence', () => {
  it('assesses verified provenance, required evidence and runtime health', () => {
    expect(assessShipReadyEvidence(scope, ['approval'], snapshot)).toEqual({
      provenance: 'verified',
      releaseEvidence: [{ name: 'approval', status: 'present' }],
      health: { status: 'healthy', evidenceLevel: 'runtime_verified' },
    });
  });
  it('does not turn missing, failed or incomplete evidence into success', () => {
    expect(
      assessShipReadyEvidence(scope, ['approval', 'tests'], {
        ...snapshot,
        provenance: { ...snapshot.provenance, verification: 'failed' },
        releaseEvidence: { complete: false, items: [] },
        health: null,
      }),
    ).toEqual({
      provenance: 'failed',
      releaseEvidence: [
        { name: 'approval', status: 'unknown' },
        { name: 'tests', status: 'unknown' },
      ],
      health: { status: 'unknown', evidenceLevel: null },
    });
    expect(
      assessShipReadyEvidence(scope, ['tests'], {
        ...snapshot,
        provenance: null,
        health: { ...scope, status: 'unhealthy' },
      }),
    ).toEqual({
      provenance: 'unknown',
      releaseEvidence: [{ name: 'tests', status: 'missing' }],
      health: { status: 'unhealthy', evidenceLevel: 'runtime_verified' },
    });
  });
  it.each([{ installationId: 3 }, { repositoryId: 3 }, { headSha: 'c'.repeat(40) }])(
    'rejects mismatched scope in every evidence source: %s',
    (change) => {
      for (const value of [
        { ...snapshot, scope: { ...scope, ...change } },
        { ...snapshot, provenance: { ...snapshot.provenance, ...change } },
        {
          ...snapshot,
          releaseEvidence: {
            ...snapshot.releaseEvidence,
            items: [{ ...snapshot.releaseEvidence.items[0]!, ...change }],
          },
        },
        { ...snapshot, health: { ...snapshot.health, ...change } },
      ])
        expect(() => assessShipReadyEvidence(scope, ['approval'], value)).toThrow();
    },
  );
  it('rejects evidence for a different artifact and malformed requirements', () => {
    expect(() =>
      assessShipReadyEvidence(scope, ['approval'], {
        ...snapshot,
        provenance: { ...snapshot.provenance, artifactDigest: 'd'.repeat(64) },
      }),
    ).toThrow();
    expect(() =>
      assessShipReadyEvidence(scope, ['approval'], {
        ...snapshot,
        releaseEvidence: {
          complete: true,
          items: [{ ...snapshot.releaseEvidence.items[0]!, artifactDigest: 'd'.repeat(64) }],
        },
      }),
    ).toThrow();
    expect(() => assessShipReadyEvidence(scope, ['approval', 'approval'], snapshot)).toThrow();
    expect(() => assessShipReadyEvidence(scope, [], snapshot)).toThrow();
  });
});

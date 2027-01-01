import { describe, expect, it } from 'vitest';
import {
  collectShipReadyEnvironmentHealth,
  type ShipReadyEnvironmentHealthReader,
  type ShipReadyEnvironmentHealthInput,
} from '../src/shipready-environment-health.js';

const digest = 'b'.repeat(64);
const scopeA = { installationId: 1, repositoryId: 11, headSha: 'a'.repeat(40) };
const scopeB = { installationId: 2, repositoryId: 22, headSha: 'c'.repeat(40) };

function makeTarget(
  environment: string,
  scope = scopeA,
): ShipReadyEnvironmentHealthInput['targets'][number] {
  return {
    environment,
    scope: { ...scope },
    expectedArtifactDigest: digest,
    required: ['approval'],
    provenance: { ...scope, artifactDigest: digest, verification: 'verified' as const },
    releaseEvidence: {
      complete: true,
      items: [{ ...scope, artifactDigest: digest, name: 'approval' }],
    },
  };
}

function healthy(target: ReturnType<typeof makeTarget>) {
  return {
    environment: target.environment,
    ...target.scope,
    artifactDigest: target.expectedArtifactDigest,
    status: 'healthy',
    observedAt: 1_000,
  };
}

function collect(
  targets: ReturnType<typeof makeTarget>[],
  healthReaders: Record<string, ShipReadyEnvironmentHealthReader>,
) {
  return collectShipReadyEnvironmentHealth({
    targets,
    healthReaders,
    now: () => 1_000,
    maxObservationAgeMs: 500,
  });
}

describe('ship-ready environment input isolation', () => {
  it('uses captured deployment identity and evidence while a delayed reader is pending', async () => {
    const target = makeTarget('production');
    let resolveRead!: (value: unknown) => void;
    const pendingRead = new Promise<unknown>((resolve) => {
      resolveRead = resolve;
    });
    const resultPromise = collect([target], { production: async () => pendingRead });

    target.scope.headSha = 'd'.repeat(40);
    (target.required as string[]).splice(0, 1, 'tests');
    target.expectedArtifactDigest = 'e'.repeat(64);
    if (target.provenance) target.provenance.verification = 'failed';
    target.releaseEvidence.items.splice(0, 1);

    resolveRead(healthy({ ...target, scope: scopeA, expectedArtifactDigest: digest }));
    const result = await resultPromise;
    expect(result.environments[0]).toEqual({
      environment: 'production',
      scope: scopeA,
      artifactDigest: digest,
      assessment: {
        provenance: 'verified',
        releaseEvidence: [{ name: 'approval', status: 'present' }],
        health: { status: 'healthy', evidenceLevel: 'runtime_verified' },
      },
    });
    expect(result.missingEvidence).toEqual([]);
  });

  it('captures every reader and target before a reader can mutate a later target', async () => {
    const first = makeTarget('alpha', scopeA);
    const second = makeTarget('beta', scopeB);
    const calls: unknown[] = [];
    const result = await collect([first, second], {
      alpha: async (request) => {
        calls.push(request);
        second.environment = 'changed';
        second.scope.headSha = 'd'.repeat(40);
        (second.required as string[]).splice(0, 1, 'tests');
        second.expectedArtifactDigest = 'e'.repeat(64);
        second.provenance = null;
        second.releaseEvidence.items.splice(0, 1);
        return healthy(first);
      },
      beta: async (request) => {
        calls.push(request);
        return {
          environment: 'beta',
          ...scopeB,
          artifactDigest: digest,
          status: 'healthy',
          observedAt: 1_000,
        };
      },
    });

    expect(calls).toEqual([
      { environment: 'alpha', ...scopeA, artifactDigest: digest },
      { environment: 'beta', ...scopeB, artifactDigest: digest },
    ]);
    expect(result.environments.map(({ environment }) => environment)).toEqual(['alpha', 'beta']);
    expect(result.environments[1]).toMatchObject({
      scope: scopeB,
      artifactDigest: digest,
      assessment: {
        provenance: 'verified',
        releaseEvidence: [{ name: 'approval', status: 'present' }],
        health: { status: 'healthy' },
      },
    });
  });

  it('keeps a captured empty required roster empty after caller mutation', async () => {
    const target = makeTarget('production');
    target.required = [];
    let resolveRead!: (value: unknown) => void;
    const pendingRead = new Promise<unknown>((resolve) => {
      resolveRead = resolve;
    });
    const resultPromise = collect([target], { production: async () => pendingRead });
    (target.required as string[]).push('approval');
    resolveRead(healthy(target));

    const result = await resultPromise;
    expect(result.environments[0]?.assessment.releaseEvidence).toEqual([]);
    expect(result.missingEvidence).toEqual([]);
  });

  it('does not let evidence added while a reader waits erase a captured missing item', async () => {
    const target = makeTarget('production');
    target.releaseEvidence.items = [];
    let resolveRead!: (value: unknown) => void;
    const pendingRead = new Promise<unknown>((resolve) => {
      resolveRead = resolve;
    });
    const resultPromise = collect([target], { production: async () => pendingRead });
    target.releaseEvidence.items.push({ ...scopeA, artifactDigest: digest, name: 'approval' });
    resolveRead(healthy(target));

    const result = await resultPromise;
    expect(result.environments[0]?.assessment.releaseEvidence).toEqual([
      { name: 'approval', status: 'missing' },
    ]);
    expect(result.missingEvidence).toEqual([{ environment: 'production', name: 'approval' }]);
  });

  it('returns an independent scope snapshot after the reader settles', async () => {
    const target = makeTarget('production');
    const result = await collect([target], { production: async () => healthy(target) });
    target.scope.headSha = 'd'.repeat(40);
    expect(result.environments[0]?.scope).toEqual(scopeA);
  });
});

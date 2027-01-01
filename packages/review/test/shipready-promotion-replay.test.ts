import { describe, expect, it, vi } from 'vitest';
import {
  collectShipReadyEnvironmentHealth,
  type ShipReadyEnvironmentHealthRequest,
} from '../src/shipready-environment-health.js';

type Release = { headSha: string; digest: string };
type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

const v1: Release = { headSha: 'a'.repeat(40), digest: '1'.repeat(64) };
const v2: Release = { headSha: 'b'.repeat(40), digest: '2'.repeat(64) };
const rollback: Release = { headSha: 'c'.repeat(40), digest: v1.digest };

const makeScope = (environment: 'staging' | 'production', headSha: string) => ({
  installationId: environment === 'staging' ? 101 : 102,
  repositoryId: environment === 'staging' ? 201 : 202,
  headSha,
});

const makeTarget = (
  environment: 'staging' | 'production',
  release: Release,
  overrides: {
    provenance?: 'verified' | 'failed' | null;
    complete?: boolean;
    evidenceNames?: readonly string[];
    required?: readonly string[];
  } = {},
) => {
  const scope = makeScope(environment, release.headSha);
  const required = overrides.required ?? ['approval', 'smoke'];
  const evidenceNames = overrides.evidenceNames ?? required;
  const verification = overrides.provenance === undefined ? 'verified' : overrides.provenance;

  return {
    environment,
    scope,
    expectedArtifactDigest: release.digest,
    required,
    provenance:
      verification === null ? null : { ...scope, artifactDigest: release.digest, verification },
    releaseEvidence: {
      complete: overrides.complete ?? true,
      items: evidenceNames.map((name) => ({ ...scope, artifactDigest: release.digest, name })),
    },
  };
};

const makeObservation = (
  environment: 'staging' | 'production',
  release: Release,
  observedAt: number,
  status: 'healthy' | 'unhealthy' = 'healthy',
) => ({
  environment,
  ...makeScope(environment, release.headSha),
  artifactDigest: release.digest,
  status,
  observedAt,
});

describe('collectShipReadyEnvironmentHealth staged promotion replay', () => {
  it('replays a staged promotion across rosters with delayed observations and rollback', async () => {
    let now = 1_000;
    const maxObservationAgeMs = 500;
    const clock = () => now;

    // Stage 1: identical artifact (v1) deployed in both environments.
    const stage1Staging = makeTarget('staging', v1);
    const stage1Production = makeTarget('production', v1);
    const stage1StagingReader = vi.fn(async (_req: ShipReadyEnvironmentHealthRequest) =>
      makeObservation('staging', v1, 1_000),
    );
    const stage1ProductionReader = vi.fn(async (_req: ShipReadyEnvironmentHealthRequest) =>
      makeObservation('production', v1, 1_000),
    );

    const stage1 = await collectShipReadyEnvironmentHealth({
      targets: [stage1Staging, stage1Production],
      healthReaders: {
        staging: stage1StagingReader,
        production: stage1ProductionReader,
      },
      now: clock,
      maxObservationAgeMs,
    });
    const stage1Snapshot = structuredClone(stage1);

    expect(stage1StagingReader).toHaveBeenCalledWith({
      environment: 'staging',
      ...stage1Staging.scope,
      artifactDigest: v1.digest,
    });
    expect(stage1ProductionReader).toHaveBeenCalledWith({
      environment: 'production',
      ...stage1Production.scope,
      artifactDigest: v1.digest,
    });
    expect(stage1).toEqual({
      environments: [
        {
          environment: 'production',
          scope: stage1Production.scope,
          artifactDigest: v1.digest,
          assessment: {
            provenance: 'verified',
            releaseEvidence: [
              { name: 'approval', status: 'present' },
              { name: 'smoke', status: 'present' },
            ],
            health: { status: 'healthy', evidenceLevel: 'runtime_verified' },
          },
        },
        {
          environment: 'staging',
          scope: stage1Staging.scope,
          artifactDigest: v1.digest,
          assessment: {
            provenance: 'verified',
            releaseEvidence: [
              { name: 'approval', status: 'present' },
              { name: 'smoke', status: 'present' },
            ],
            health: { status: 'healthy', evidenceLevel: 'runtime_verified' },
          },
        },
      ],
      missingEvidence: [],
      unknown: [],
    });

    // Stage 2: advance staging to v2 with valid health and incomplete release evidence;
    // keep production on v1 with complete release evidence and stale health.
    now = 2_000;
    const stage2Staging = makeTarget('staging', v2, {
      complete: false,
      evidenceNames: ['approval'],
    });
    const stage2Production = makeTarget('production', v1, {
      complete: true,
      evidenceNames: ['approval', 'smoke'],
    });

    const stage2 = await collectShipReadyEnvironmentHealth({
      targets: [stage2Staging, stage2Production],
      healthReaders: {
        staging: async () => makeObservation('staging', v2, 2_000),
        production: async () => makeObservation('production', v1, 1_499),
      },
      now: clock,
      maxObservationAgeMs,
    });
    const stage2Snapshot = structuredClone(stage2);

    expect(stage2).toEqual({
      environments: [
        {
          environment: 'production',
          scope: stage2Production.scope,
          artifactDigest: v1.digest,
          assessment: {
            provenance: 'verified',
            releaseEvidence: [
              { name: 'approval', status: 'present' },
              { name: 'smoke', status: 'present' },
            ],
            health: { status: 'unknown', evidenceLevel: null },
          },
        },
        {
          environment: 'staging',
          scope: stage2Staging.scope,
          artifactDigest: v2.digest,
          assessment: {
            provenance: 'verified',
            releaseEvidence: [
              { name: 'approval', status: 'present' },
              { name: 'smoke', status: 'unknown' },
            ],
            health: { status: 'healthy', evidenceLevel: 'runtime_verified' },
          },
        },
      ],
      missingEvidence: [],
      unknown: [
        { environment: 'production', area: 'health' },
        { environment: 'staging', area: 'releaseEvidence', name: 'smoke' },
      ],
    });
    expect(stage1).toEqual(stage1Snapshot);

    // Stage 3: advance production to v2 with current evidence while staging returns
    // a delayed old v1 observation and has a missing required release item.
    now = 3_000;
    const stage3Staging = makeTarget('staging', v2, {
      complete: true,
      evidenceNames: ['approval'],
    });
    const stage3Production = makeTarget('production', v2);
    const delayedStaging = deferred<unknown>();
    const currentProduction = deferred<unknown>();

    const stage3Promise = collectShipReadyEnvironmentHealth({
      targets: [stage3Staging, stage3Production],
      healthReaders: {
        staging: () => delayedStaging.promise,
        production: () => currentProduction.promise,
      },
      now: clock,
      maxObservationAgeMs,
    });

    currentProduction.resolve(makeObservation('production', v2, 3_000));
    await Promise.resolve();
    now = 3_100;
    delayedStaging.resolve(makeObservation('staging', v1, 3_000));

    const stage3 = await stage3Promise;
    const stage3Snapshot = structuredClone(stage3);

    expect(stage3).toEqual({
      environments: [
        {
          environment: 'production',
          scope: stage3Production.scope,
          artifactDigest: v2.digest,
          assessment: {
            provenance: 'verified',
            releaseEvidence: [
              { name: 'approval', status: 'present' },
              { name: 'smoke', status: 'present' },
            ],
            health: { status: 'healthy', evidenceLevel: 'runtime_verified' },
          },
        },
        {
          environment: 'staging',
          scope: stage3Staging.scope,
          artifactDigest: v2.digest,
          assessment: {
            provenance: 'verified',
            releaseEvidence: [
              { name: 'approval', status: 'present' },
              { name: 'smoke', status: 'missing' },
            ],
            health: { status: 'unknown', evidenceLevel: null },
          },
        },
      ],
      missingEvidence: [{ environment: 'staging', name: 'smoke' }],
      unknown: [{ environment: 'staging', area: 'health' }],
    });
    expect(stage1).toEqual(stage1Snapshot);
    expect(stage2).toEqual(stage2Snapshot);

    // Stage 4: rollback to the original digest under a different head SHA with
    // shuffled reader completion order.
    now = 4_000;
    const stage4Staging = makeTarget('staging', rollback);
    const stage4Production = makeTarget('production', rollback);
    const rollbackStaging = deferred<unknown>();
    const rollbackProduction = deferred<unknown>();

    const stage4Promise = collectShipReadyEnvironmentHealth({
      targets: [stage4Staging, stage4Production],
      healthReaders: {
        staging: () => rollbackStaging.promise,
        production: () => rollbackProduction.promise,
      },
      now: clock,
      maxObservationAgeMs,
    });

    // Resolve production before staging; staging returns an observation carrying
    // the original headSha with the same digest.
    rollbackProduction.resolve(makeObservation('production', rollback, 4_000));
    await Promise.resolve();
    now = 4_050;
    rollbackStaging.resolve(makeObservation('staging', v1, 4_050));

    const stage4 = await stage4Promise;

    expect(stage4).toEqual({
      environments: [
        {
          environment: 'production',
          scope: stage4Production.scope,
          artifactDigest: v1.digest,
          assessment: {
            provenance: 'verified',
            releaseEvidence: [
              { name: 'approval', status: 'present' },
              { name: 'smoke', status: 'present' },
            ],
            health: { status: 'healthy', evidenceLevel: 'runtime_verified' },
          },
        },
        {
          environment: 'staging',
          scope: stage4Staging.scope,
          artifactDigest: v1.digest,
          assessment: {
            provenance: 'verified',
            releaseEvidence: [
              { name: 'approval', status: 'present' },
              { name: 'smoke', status: 'present' },
            ],
            health: { status: 'unknown', evidenceLevel: null },
          },
        },
      ],
      missingEvidence: [],
      unknown: [{ environment: 'staging', area: 'health' }],
    });

    // Earlier results remain unchanged after subsequent rosters complete.
    expect(stage1).toEqual(stage1Snapshot);
    expect(stage2).toEqual(stage2Snapshot);
    expect(stage3).toEqual(stage3Snapshot);
  });

  it('keeps health and provenance distinct under shuffled completion order on rollback', async () => {
    const runReplay = async (
      order: readonly ('staging' | 'production')[],
      resolveOrder: readonly ('staging' | 'production')[],
    ) => {
      let now = 5_000;
      const targetsByEnv = {
        staging: makeTarget('staging', rollback, {
          provenance: null,
          complete: false,
          evidenceNames: ['approval'],
        }),
        production: makeTarget('production', rollback, {
          provenance: 'verified',
          complete: true,
          evidenceNames: ['approval', 'smoke'],
        }),
      };
      const readersByEnv = {
        staging: deferred<unknown>(),
        production: deferred<unknown>(),
      };

      const promise = collectShipReadyEnvironmentHealth({
        targets: order.map((env) => targetsByEnv[env]),
        healthReaders: {
          staging: () => readersByEnv.staging.promise,
          production: () => readersByEnv.production.promise,
        },
        now: () => now,
        maxObservationAgeMs: 500,
      });

      for (const env of resolveOrder) {
        now += 100;
        if (env === 'staging') {
          readersByEnv.staging.resolve(makeObservation('staging', rollback, 5_000, 'healthy'));
        } else {
          readersByEnv.production.resolve(
            makeObservation('production', rollback, 4_499, 'healthy'),
          );
        }
        await Promise.resolve();
      }

      return promise;
    };

    const forward = await runReplay(['staging', 'production'], ['staging', 'production']);
    const shuffled = await runReplay(['production', 'staging'], ['production', 'staging']);

    expect(shuffled).toEqual(forward);
    expect(forward).toEqual({
      environments: [
        {
          environment: 'production',
          scope: makeScope('production', rollback.headSha),
          artifactDigest: v1.digest,
          assessment: {
            provenance: 'verified',
            releaseEvidence: [
              { name: 'approval', status: 'present' },
              { name: 'smoke', status: 'present' },
            ],
            health: { status: 'unknown', evidenceLevel: null },
          },
        },
        {
          environment: 'staging',
          scope: makeScope('staging', rollback.headSha),
          artifactDigest: v1.digest,
          assessment: {
            provenance: 'unknown',
            releaseEvidence: [
              { name: 'approval', status: 'present' },
              { name: 'smoke', status: 'unknown' },
            ],
            health: { status: 'healthy', evidenceLevel: 'runtime_verified' },
          },
        },
      ],
      missingEvidence: [],
      unknown: [
        { environment: 'production', area: 'health' },
        { environment: 'staging', area: 'provenance' },
        { environment: 'staging', area: 'releaseEvidence', name: 'smoke' },
      ],
    });
  });
});

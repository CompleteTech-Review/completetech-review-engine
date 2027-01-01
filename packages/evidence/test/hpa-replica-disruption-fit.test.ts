import { describe, expect, it } from 'vitest';
import {
  compareHpaReplicaDisruptionFit,
  HPA_REPLICA_DISRUPTION_FIT_VERSION,
  type HpaReplicaDisruptionHpa,
  type HpaReplicaDisruptionPdb,
  type HpaReplicaDisruptionSnapshot,
} from '../src/hpa-replica-disruption-fit.js';

const target = (name: string, kind = 'Deployment', apiVersion = 'apps/v1') => ({
  apiVersion,
  kind,
  name,
});

const hpa = (
  name: string,
  minReplicas: unknown = 3,
  overrides: Partial<HpaReplicaDisruptionHpa> = {},
): HpaReplicaDisruptionHpa => ({
  namespace: 'prod',
  name: `${name}-hpa`,
  target: target(name),
  minReplicas,
  file: `deploy/${name}-hpa.yaml`,
  line: 10,
  ...overrides,
});

const pdb = (
  name: string,
  minAvailable: unknown = 2,
  overrides: Partial<HpaReplicaDisruptionPdb> = {},
): HpaReplicaDisruptionPdb => ({
  namespace: 'prod',
  name: `${name}-pdb`,
  target: target(name),
  exclusiveMatch: true,
  minAvailable,
  file: `deploy/${name}-pdb.yaml`,
  line: 7,
  ...overrides,
});

const snapshot = (
  hpas: readonly HpaReplicaDisruptionHpa[],
  pdbs: readonly HpaReplicaDisruptionPdb[],
  complete = true,
): HpaReplicaDisruptionSnapshot => ({ complete, hpas, pdbs });

describe('compareHpaReplicaDisruptionFit', () => {
  it('reports lowered replica bounds and distinguishes equality from shortfall', () => {
    const atMinimum = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3)], [pdb('api', 2)]),
      head: snapshot([hpa('api', 2)], [pdb('api', 2)]),
    });
    expect(atMinimum.validatorVersion).toBe(HPA_REPLICA_DISRUPTION_FIT_VERSION);
    expect(atMinimum.evidenceLevel).toBe('model_inferred');
    expect(atMinimum.status).toBe('newly-no-headroom');
    expect(atMinimum.diagnostics).toEqual([]);
    expect(atMinimum.findings).toEqual([
      {
        namespace: 'prod',
        target: target('api'),
        kind: 'at-minimum',
        before: { minReplicas: 3, minAvailable: 2, headroom: 1 },
        after: { minReplicas: 2, minAvailable: 2, headroom: 0 },
        hpa: { name: 'api-hpa', file: 'deploy/api-hpa.yaml', line: 10 },
        pdb: { name: 'api-pdb', file: 'deploy/api-pdb.yaml', line: 7 },
        evidenceLevel: 'model_inferred',
      },
    ]);

    const shortfall = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3)], [pdb('api', 2)]),
      head: snapshot([hpa('api', 1)], [pdb('api', 2)]),
    });
    expect(shortfall.status).toBe('newly-no-headroom');
    expect(shortfall.findings).toEqual([
      expect.objectContaining({
        kind: 'below-minimum',
        before: { minReplicas: 3, minAvailable: 2, headroom: 1 },
        after: { minReplicas: 1, minAvailable: 2, headroom: -1 },
        hpa: { name: 'api-hpa', file: 'deploy/api-hpa.yaml', line: 10 },
        pdb: { name: 'api-pdb', file: 'deploy/api-pdb.yaml', line: 7 },
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('reports increased availability requirements even when replica bounds stay the same', () => {
    const equality = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('worker', 3)], [pdb('worker', 2)]),
      head: snapshot([hpa('worker', 3)], [pdb('worker', 3)]),
    });
    expect(equality.status).toBe('newly-no-headroom');
    expect(equality.findings).toEqual([
      expect.objectContaining({
        kind: 'at-minimum',
        before: { minReplicas: 3, minAvailable: 2, headroom: 1 },
        after: { minReplicas: 3, minAvailable: 3, headroom: 0 },
      }),
    ]);

    const shortfall = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('worker', 3)], [pdb('worker', 2)]),
      head: snapshot([hpa('worker', 3)], [pdb('worker', 4)]),
    });
    expect(shortfall.status).toBe('newly-no-headroom');
    expect(shortfall.findings).toEqual([
      expect.objectContaining({
        kind: 'below-minimum',
        before: { minReplicas: 3, minAvailable: 2, headroom: 1 },
        after: { minReplicas: 3, minAvailable: 4, headroom: -1 },
      }),
    ]);
  });

  it('suppresses unchanged conflicts and non-matching namespaces or targets', () => {
    const unchanged = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 2)], [pdb('api', 2)]),
      head: snapshot([hpa('api', 2)], [pdb('api', 2)]),
    });
    expect(unchanged.status).toBe('within-headroom');
    expect(unchanged.findings).toEqual([]);
    expect(unchanged.diagnostics).toEqual([]);

    const namespaceMismatch = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3, { namespace: 'prod' })], [pdb('api', 2, { namespace: 'dev' })]),
      head: snapshot([hpa('api', 2, { namespace: 'prod' })], [pdb('api', 2, { namespace: 'dev' })]),
    });
    expect(namespaceMismatch.status).toBe('within-headroom');
    expect(namespaceMismatch.findings).toEqual([]);
    expect(namespaceMismatch.diagnostics).toEqual([]);

    const targetMismatch = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3)], [pdb('worker', 2)]),
      head: snapshot([hpa('api', 1)], [pdb('worker', 2)]),
    });
    expect(targetMismatch.status).toBe('within-headroom');
    expect(targetMismatch.findings).toEqual([]);
    expect(targetMismatch.diagnostics).toEqual([]);
  });

  it('returns inconclusive for ambiguous selectors, unconfirmed exclusive matches, and incomplete snapshots', () => {
    const unconfirmed = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3)], [pdb('api', 2, { exclusiveMatch: false })]),
      head: snapshot([hpa('api', 2)], [pdb('api', 2, { exclusiveMatch: false })]),
    });
    expect(unconfirmed.status).toBe('inconclusive');
    expect(unconfirmed.findings).toEqual([]);
    expect(unconfirmed.diagnostics).toContainEqual(
      expect.objectContaining({ reason: 'unconfirmed-exclusive-match', namespace: 'prod' }),
    );

    const duplicatePdb = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3)], [pdb('api', 2)]),
      head: snapshot(
        [hpa('api', 2)],
        [pdb('api', 2), pdb('api', 1, { name: 'api-pdb-2', file: 'deploy/api-pdb-2.yaml' })],
      ),
    });
    expect(duplicatePdb.status).toBe('inconclusive');
    expect(duplicatePdb.diagnostics).toContainEqual(
      expect.objectContaining({ reason: 'duplicate-pdb-target', namespace: 'prod' }),
    );

    const duplicateHpa = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3)], [pdb('api', 2)]),
      head: snapshot(
        [hpa('api', 2), hpa('api', 4, { name: 'api-hpa-2', file: 'deploy/api-hpa-2.yaml' })],
        [pdb('api', 2)],
      ),
    });
    expect(duplicateHpa.status).toBe('inconclusive');
    expect(duplicateHpa.diagnostics).toContainEqual(
      expect.objectContaining({ reason: 'duplicate-hpa-target', namespace: 'prod' }),
    );

    const incomplete = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3)], [pdb('api', 2)], false),
      head: snapshot([hpa('api', 2)], [pdb('api', 2)]),
    });
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.diagnostics).toEqual([{ reason: 'incomplete-snapshot' }]);
  });

  it('returns inconclusive for missing defaults, percentage values, and unsupported maxUnavailable', () => {
    const missingMinReplicas = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3, { minReplicas: undefined })], [pdb('api', 2)]),
      head: snapshot([hpa('api', 2)], [pdb('api', 2)]),
    });
    expect(missingMinReplicas.status).toBe('inconclusive');
    expect(missingMinReplicas.diagnostics).toContainEqual(
      expect.objectContaining({ reason: 'missing-min-replicas', namespace: 'prod' }),
    );

    const missingMinAvailable = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3)], [pdb('api', 2)]),
      head: snapshot([hpa('api', 2)], [pdb('api', 2, { minAvailable: undefined })]),
    });
    expect(missingMinAvailable.status).toBe('inconclusive');
    expect(missingMinAvailable.diagnostics).toContainEqual(
      expect.objectContaining({ reason: 'missing-min-available', namespace: 'prod' }),
    );

    const percentage = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3)], [pdb('api', '50%')]),
      head: snapshot([hpa('api', 2)], [pdb('api', '50%')]),
    });
    expect(percentage.status).toBe('inconclusive');
    expect(percentage.diagnostics).toContainEqual(
      expect.objectContaining({ reason: 'percentage-min-available', namespace: 'prod' }),
    );

    const maxUnavailable = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('api', 3)], [pdb('api', 2)]),
      head: snapshot(
        [hpa('api', 2)],
        [pdb('api', 2, { minAvailable: undefined, maxUnavailable: 1 })],
      ),
    });
    expect(maxUnavailable.status).toBe('inconclusive');
    expect(maxUnavailable.diagnostics).toContainEqual(
      expect.objectContaining({ reason: 'unsupported-max-unavailable', namespace: 'prod' }),
    );
  });

  it('produces deterministic ordering independent of input order', () => {
    const forward = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('b', 3), hpa('a', 3)], [pdb('b', 2), pdb('a', 2)]),
      head: snapshot([hpa('b', 2), hpa('a', 1)], [pdb('b', 2), pdb('a', 2)]),
    });
    const reverse = compareHpaReplicaDisruptionFit({
      base: snapshot([hpa('a', 3), hpa('b', 3)], [pdb('a', 2), pdb('b', 2)]),
      head: snapshot([hpa('a', 1), hpa('b', 2)], [pdb('a', 2), pdb('b', 2)]),
    });
    expect(forward).toEqual(reverse);
    expect(forward.findings.map((finding) => finding.target.name)).toEqual(['a', 'b']);
  });

  it('rejects malformed or unbounded inputs', () => {
    expect(() =>
      compareHpaReplicaDisruptionFit({
        base: snapshot(
          Array.from({ length: 101 }, (_, index) => hpa(`svc-${index}`)),
          [],
        ),
        head: snapshot([], []),
      }),
    ).toThrow(/invalid HPA replica disruption fit input/);
  });
});

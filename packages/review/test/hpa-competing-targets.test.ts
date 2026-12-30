import { describe, expect, it } from 'vitest';
import { findHpaCompetingTargets } from '../src/hpa-competing-targets.js';

const headSha = 'a'.repeat(40);
const clusterScope = 'prod-us-east-1';
const target = { apiVersion: 'apps/v1', kind: 'Deployment', name: 'checkout' };
const hpa = (name: string, namespace = 'payments', ref = target) => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  metadata: { name, namespace },
  spec: { scaleTargetRef: ref },
});
const input = (changes: unknown[], complete = true) => ({
  headSha,
  clusterScope,
  changes,
  inventory: { headSha, clusterScope, complete },
});

describe('HPA competing target inventory', () => {
  it('groups two distinct controllers targeting one Deployment with sorted names and locations', () => {
    const result = findHpaCompetingTargets(
      input([
        { file: 'z/hpa.yaml', line: 12, manifest: hpa('checkout-b') },
        { file: 'a/hpa.yaml', line: 4, manifest: hpa('checkout-a') },
      ]),
    );

    expect(result).toMatchObject({ status: 'competing-targets', evidenceLevel: 'model_inferred' });
    expect(result.conflicts).toEqual([
      {
        target: { namespace: 'payments', ...target },
        hpas: [
          {
            name: 'checkout-a',
            namespace: 'payments',
            locations: [{ file: 'a/hpa.yaml', line: 4 }],
          },
          {
            name: 'checkout-b',
            namespace: 'payments',
            locations: [{ file: 'z/hpa.yaml', line: 12 }],
          },
        ],
      },
    ]);
  });

  it('does not combine matching target names across namespaces or different kinds', () => {
    const result = findHpaCompetingTargets(
      input([
        { file: 'payments.yaml', manifest: hpa('payments-hpa') },
        { file: 'billing.yaml', manifest: hpa('billing-hpa', 'billing') },
        {
          file: 'stateful.yaml',
          manifest: hpa('stateful-hpa', 'payments', { ...target, kind: 'StatefulSet' }),
        },
      ]),
    );
    expect(result.status).toBe('clean');
    expect(result.conflicts).toEqual([]);
  });

  it('deduplicates repeated observations of one HPA while retaining distinct locations', () => {
    const repeated = hpa('checkout-a');
    const result = findHpaCompetingTargets(
      input([
        { file: 'z/one.yaml', line: 8, manifest: repeated },
        { file: 'a/one.yaml', line: 3, manifest: repeated },
        { file: 'other.yaml', manifest: hpa('checkout-b') },
      ]),
    );
    expect(result.conflicts[0]?.hpas).toEqual([
      {
        name: 'checkout-a',
        namespace: 'payments',
        locations: [
          { file: 'a/one.yaml', line: 3 },
          { file: 'z/one.yaml', line: 8 },
        ],
      },
      { name: 'checkout-b', namespace: 'payments', locations: [{ file: 'other.yaml' }] },
    ]);
  });

  it('marks contradictory target declarations for one HPA instead of counting it as two controllers', () => {
    const result = findHpaCompetingTargets(
      input([
        { file: 'one.yaml', manifest: hpa('checkout-a') },
        { file: 'two.yaml', manifest: hpa('checkout-a', 'payments', { ...target, name: 'other' }) },
        { file: 'three.yaml', manifest: hpa('checkout-b') },
      ]),
    );
    expect(result.status).toBe('contradictory-observations');
    expect(result.conflicts).toEqual([]);
    expect(result.contradictoryHpas).toEqual([
      {
        name: 'checkout-a',
        namespace: 'payments',
        locations: [{ file: 'one.yaml' }, { file: 'two.yaml' }],
      },
    ]);
  });

  it('reports stale heads and cluster scopes as errors', () => {
    expect(() =>
      findHpaCompetingTargets({
        ...input([]),
        inventory: { headSha: 'b'.repeat(40), clusterScope, complete: true },
      }),
    ).toThrow(/headSha/i);
    expect(() =>
      findHpaCompetingTargets({
        ...input([]),
        inventory: { headSha, clusterScope: 'staging', complete: true },
      }),
    ).toThrow(/clusterScope/i);
  });

  it('marks missing namespace, missing HPA identity, invalid target, and incomplete inventory as unknown coverage', () => {
    const result = findHpaCompetingTargets(
      input(
        [
          {
            file: 'no-namespace.yaml',
            manifest: { ...hpa('missing-ns'), metadata: { name: 'missing-ns' } },
          },
          { file: 'no-name.yaml', manifest: { ...hpa(''), metadata: { namespace: 'payments' } } },
          {
            file: 'bad-ref.yaml',
            manifest: hpa('bad-ref', 'payments', { apiVersion: 'apps/v1', kind: '', name: 'x' }),
          },
        ],
        false,
      ),
    );
    expect(result.status).toBe('coverage-unknown');
    expect(result.conflicts).toEqual([]);
    expect(result.incompleteHpas.map(({ name, namespace }) => ({ name, namespace }))).toEqual([
      { name: 'missing-ns', namespace: '(missing namespace)' },
      { name: '(unnamed HPA)', namespace: 'payments' },
      { name: 'bad-ref', namespace: 'payments' },
    ]);
  });

  it('ignores non-HPA manifests and other HPA API versions', () => {
    const result = findHpaCompetingTargets(
      input([
        { file: 'svc.yaml', manifest: { apiVersion: 'v1', kind: 'Service' } },
        { file: 'old.yaml', manifest: { ...hpa('old'), apiVersion: 'autoscaling/v1' } },
      ]),
    );
    expect(result.status).toBe('clean');
    expect(result.conflicts).toEqual([]);
  });
});

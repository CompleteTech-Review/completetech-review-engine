import { describe, expect, it } from 'vitest';
import {
  compareHelmDisruptionBudgetFit,
  type HelmDisruptionBudgetDocument,
  type HelmDisruptionBudgetRender,
  type HelmDisruptionBudgetSelector,
} from '../src/helm-disruption-budget-fit.js';

const pdbDoc = (
  documentIndex: number,
  name: string,
  namespace: string,
  selector: HelmDisruptionBudgetSelector | undefined,
  spec: {
    readonly minAvailable?: unknown;
    readonly maxUnavailable?: unknown;
  },
): HelmDisruptionBudgetDocument => ({
  documentIndex,
  kind: 'PodDisruptionBudget',
  pdb: {
    name,
    namespace,
    ...(selector === undefined ? {} : { selector }),
    ...spec,
  },
});

const workloadDoc = (
  documentIndex: number,
  kind: 'Deployment' | 'StatefulSet',
  name: string,
  namespace: string,
  labels: Readonly<Record<string, string>>,
  replicas?: unknown,
  dynamicReplicas?: boolean,
): HelmDisruptionBudgetDocument => ({
  documentIndex,
  kind,
  workload: {
    kind,
    name,
    namespace,
    podTemplateLabels: labels,
    ...(replicas === undefined ? {} : { replicas }),
    ...(dynamicReplicas === undefined ? {} : { dynamicReplicas }),
  },
});

const render = (
  templates: HelmDisruptionBudgetRender['templates'],
  completeness: HelmDisruptionBudgetRender['completeness'] = 'complete',
): HelmDisruptionBudgetRender => ({
  completeness,
  templates,
});

describe('compareHelmDisruptionBudgetFit', () => {
  it('detects a newly blocked voluntary eviction after scaling down with integer minAvailable', () => {
    const before = render([
      {
        path: 'templates/pdb.yaml',
        documents: [
          pdbDoc(0, 'api-pdb', 'payments', { matchLabels: { app: 'api' } }, { minAvailable: 2 }),
        ],
      },
      {
        path: 'templates/deployment.yaml',
        documents: [workloadDoc(0, 'Deployment', 'api', 'payments', { app: 'api' }, 3)],
      },
    ]);
    const after = render([
      {
        path: 'templates/pdb-moved.yaml',
        documents: [
          pdbDoc(2, 'api-pdb', 'payments', { matchLabels: { app: 'api' } }, { minAvailable: 2 }),
        ],
      },
      {
        path: 'templates/deployment-moved.yaml',
        documents: [workloadDoc(1, 'Deployment', 'api', 'payments', { app: 'api' }, 2)],
      },
    ]);

    const result = compareHelmDisruptionBudgetFit({ before, after });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'pdb-blocks-voluntary-eviction',
      change: 'modified',
      pdb: { name: 'api-pdb', namespace: 'payments' },
      beforePdbLocation: { templatePath: 'templates/pdb.yaml', documentIndex: 0 },
      afterPdbLocation: { templatePath: 'templates/pdb-moved.yaml', documentIndex: 2 },
      beforeWorkload: { kind: 'Deployment', name: 'api', namespace: 'payments' },
      afterWorkload: { kind: 'Deployment', name: 'api', namespace: 'payments' },
      beforeWorkloadLocation: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
      afterWorkloadLocation: { templatePath: 'templates/deployment-moved.yaml', documentIndex: 1 },
      before: {
        replicas: 3,
        rule: { field: 'minAvailable', value: 2 },
        resolvedCount: 2,
        allowedDisruptions: 1,
        blocksEviction: false,
      },
      after: {
        replicas: 2,
        rule: { field: 'minAvailable', value: 2 },
        resolvedCount: 2,
        allowedDisruptions: 0,
        blocksEviction: true,
      },
      evidenceLevel: 'static_tool',
    });
  });

  it('rounds percentage minAvailable and maxUnavailable upward across boundaries', () => {
    const pair = (
      beforeReplicas: number,
      afterReplicas: number,
      spec: { minAvailable?: unknown; maxUnavailable?: unknown },
    ) =>
      compareHelmDisruptionBudgetFit({
        before: render([
          {
            path: 'templates/app.yaml',
            documents: [
              pdbDoc(0, 'web-pdb', 'prod', { matchLabels: { app: 'web' } }, spec),
              workloadDoc(1, 'StatefulSet', 'web', 'prod', { app: 'web' }, beforeReplicas),
            ],
          },
        ]),
        after: render([
          {
            path: 'templates/app.yaml',
            documents: [
              pdbDoc(0, 'web-pdb', 'prod', { matchLabels: { app: 'web' } }, spec),
              workloadDoc(1, 'StatefulSet', 'web', 'prod', { app: 'web' }, afterReplicas),
            ],
          },
        ]),
      });

    // minAvailable: 50% -> replicas 2 => ceil(1.0)=1 (allowed 1); replicas 1 => ceil(0.5)=1 (allowed 0)
    const min50 = pair(2, 1, { minAvailable: '50%' });
    expect(min50.status).toBe('complete');
    expect(min50.findings).toHaveLength(1);
    expect(min50.findings[0]?.before?.resolvedCount).toBe(1);
    expect(min50.findings[0]?.before?.allowedDisruptions).toBe(1);
    expect(min50.findings[0]?.after.resolvedCount).toBe(1);
    expect(min50.findings[0]?.after.allowedDisruptions).toBe(0);

    // minAvailable: 51% -> replicas 3 => ceil(1.53)=2 (allowed 1); replicas 2 => ceil(1.02)=2 (allowed 0)
    const min51 = pair(3, 2, { minAvailable: '51%' });
    expect(min51.status).toBe('complete');
    expect(min51.findings).toHaveLength(1);
    expect(min51.findings[0]?.after.resolvedCount).toBe(2);
    expect(min51.findings[0]?.after.allowedDisruptions).toBe(0);

    // minAvailable: 34% -> replicas 3 => ceil(1.02)=2 (allowed 1); not blocked
    const min34 = pair(4, 3, { minAvailable: '34%' });
    expect(min34.status).toBe('complete');
    expect(min34.findings).toEqual([]);

    // maxUnavailable: 1% -> replicas 1 => ceil(0.01)=1 (allowed 1); NOT blocked
    const max1Pct = pair(2, 1, { maxUnavailable: '1%' });
    expect(max1Pct.status).toBe('complete');
    expect(max1Pct.findings).toEqual([]);

    // maxUnavailable: 0% -> already blocked in both base and head; NOT newly blocking
    const max0Pct = pair(3, 2, { maxUnavailable: '0%' });
    expect(max0Pct.status).toBe('complete');
    expect(max0Pct.findings).toEqual([]);
  });

  it('detects maxUnavailable reduced to 0 and newly added blocking PDBs', () => {
    const reducedMax = compareHelmDisruptionBudgetFit({
      before: render([
        {
          path: 'templates/all.yaml',
          documents: [
            pdbDoc(0, 'db-pdb', 'data', { matchLabels: { role: 'db' } }, { maxUnavailable: 1 }),
            workloadDoc(1, 'StatefulSet', 'db', 'data', { role: 'db' }, 3),
          ],
        },
      ]),
      after: render([
        {
          path: 'templates/all.yaml',
          documents: [
            pdbDoc(0, 'db-pdb', 'data', { matchLabels: { role: 'db' } }, { maxUnavailable: 0 }),
            workloadDoc(1, 'StatefulSet', 'db', 'data', { role: 'db' }, 3),
          ],
        },
      ]),
    });

    expect(reducedMax.status).toBe('complete');
    expect(reducedMax.findings).toHaveLength(1);
    expect(reducedMax.findings[0]?.after.rule).toEqual({ field: 'maxUnavailable', value: 0 });
    expect(reducedMax.findings[0]?.after.allowedDisruptions).toBe(0);

    const addedPdb = compareHelmDisruptionBudgetFit({
      before: render([
        {
          path: 'templates/deploy.yaml',
          documents: [workloadDoc(0, 'Deployment', 'worker', 'jobs', { app: 'worker' }, 2)],
        },
      ]),
      after: render([
        {
          path: 'templates/deploy.yaml',
          documents: [workloadDoc(0, 'Deployment', 'worker', 'jobs', { app: 'worker' }, 2)],
        },
        {
          path: 'templates/pdb.yaml',
          documents: [
            pdbDoc(
              0,
              'worker-pdb',
              'jobs',
              { matchLabels: { app: 'worker' } },
              { minAvailable: '100%' },
            ),
          ],
        },
      ]),
    });

    expect(addedPdb.status).toBe('complete');
    expect(addedPdb.findings).toHaveLength(1);
    expect(addedPdb.findings[0]).toMatchObject({
      code: 'pdb-blocks-voluntary-eviction',
      change: 'added',
      pdb: { name: 'worker-pdb', namespace: 'jobs' },
      afterPdbLocation: { templatePath: 'templates/pdb.yaml', documentIndex: 0 },
      afterWorkloadLocation: { templatePath: 'templates/deploy.yaml', documentIndex: 0 },
      evidenceLevel: 'static_tool',
    });
  });

  it('does not flag already-blocking PDBs or scale-ups', () => {
    const result = compareHelmDisruptionBudgetFit({
      before: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'a-pdb', 'ns', { matchLabels: { app: 'a' } }, { minAvailable: 2 }),
            workloadDoc(1, 'Deployment', 'a', 'ns', { app: 'a' }, 2),
          ],
        },
      ]),
      after: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'a-pdb', 'ns', { matchLabels: { app: 'a' } }, { minAvailable: 2 }),
            workloadDoc(1, 'Deployment', 'a', 'ns', { app: 'a' }, 3),
          ],
        },
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive when labels are renamed and the workload no longer matches or is in another namespace', () => {
    const renamed = compareHelmDisruptionBudgetFit({
      before: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'api-pdb', 'prod', { matchLabels: { app: 'api' } }, { minAvailable: 1 }),
            workloadDoc(1, 'Deployment', 'api', 'prod', { app: 'api' }, 2),
          ],
        },
      ]),
      after: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'api-pdb', 'prod', { matchLabels: { app: 'api' } }, { minAvailable: 1 }),
            workloadDoc(1, 'Deployment', 'api', 'prod', { app: 'api-v2' }, 1),
          ],
        },
      ]),
    });

    expect(renamed.status).toBe('inconclusive');
    expect(renamed.findings).toEqual([]);
    expect(renamed.diagnostics).toEqual([
      expect.objectContaining({
        code: 'no-matching-workload',
        side: 'after',
        pdb: { name: 'api-pdb', namespace: 'prod' },
        location: { templatePath: 'templates/app.yaml', documentIndex: 0 },
      }),
    ]);

    const otherNamespace = compareHelmDisruptionBudgetFit({
      before: render([]),
      after: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'api-pdb', 'prod', { matchLabels: { app: 'api' } }, { minAvailable: 1 }),
            workloadDoc(1, 'Deployment', 'api', 'staging', { app: 'api' }, 1),
          ],
        },
      ]),
    });

    expect(otherNamespace.status).toBe('inconclusive');
    expect(otherNamespace.findings).toEqual([]);
    expect(otherNamespace.diagnostics[0]?.code).toBe('no-matching-workload');
  });

  it('tracks label renames that retarget a PDB to a different workload', () => {
    const result = compareHelmDisruptionBudgetFit({
      before: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'api-pdb', 'prod', { matchLabels: { tier: 'edge' } }, { minAvailable: 2 }),
            workloadDoc(1, 'Deployment', 'api-a', 'prod', { tier: 'edge' }, 3),
            workloadDoc(2, 'Deployment', 'api-b', 'prod', { tier: 'core' }, 2),
          ],
        },
      ]),
      after: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'api-pdb', 'prod', { matchLabels: { tier: 'edge' } }, { minAvailable: 2 }),
            workloadDoc(1, 'Deployment', 'api-a', 'prod', { tier: 'core' }, 3),
            workloadDoc(2, 'Deployment', 'api-b', 'prod', { tier: 'edge' }, 2),
          ],
        },
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.beforeWorkload?.name).toBe('api-a');
    expect(result.findings[0]?.afterWorkload.name).toBe('api-b');
    expect(result.findings[0]?.beforeWorkloadLocation?.documentIndex).toBe(1);
    expect(result.findings[0]?.afterWorkloadLocation.documentIndex).toBe(2);
  });

  it('returns inconclusive when multiple workloads match the selector', () => {
    const result = compareHelmDisruptionBudgetFit({
      before: render([]),
      after: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'shared-pdb', 'prod', { matchLabels: { team: 'core' } }, { minAvailable: 1 }),
            workloadDoc(1, 'Deployment', 'svc-a', 'prod', { team: 'core' }, 1),
            workloadDoc(2, 'StatefulSet', 'svc-b', 'prod', { team: 'core' }, 1),
          ],
        },
      ]),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'multiple-matching-workloads',
        side: 'after',
        pdb: { name: 'shared-pdb', namespace: 'prod' },
        matches: [
          {
            workload: { kind: 'Deployment', name: 'svc-a', namespace: 'prod' },
            location: { templatePath: 'templates/app.yaml', documentIndex: 1 },
          },
          {
            workload: { kind: 'StatefulSet', name: 'svc-b', namespace: 'prod' },
            location: { templatePath: 'templates/app.yaml', documentIndex: 2 },
          },
        ],
      }),
    ]);
  });

  it('returns inconclusive for incomplete or failed renders', () => {
    const result = compareHelmDisruptionBudgetFit({
      before: render([], 'incomplete'),
      after: render([], 'failed'),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'render-unavailable', side: 'before', completeness: 'incomplete' },
      { code: 'render-unavailable', side: 'after', completeness: 'failed' },
    ]);
  });

  it('returns inconclusive for conflicting, missing, or invalid disruption fields', () => {
    const check = (spec: { minAvailable?: unknown; maxUnavailable?: unknown }) =>
      compareHelmDisruptionBudgetFit({
        before: render([]),
        after: render([
          {
            path: 'templates/app.yaml',
            documents: [
              pdbDoc(0, 'pdb', 'prod', { matchLabels: { app: 'a' } }, spec),
              workloadDoc(1, 'Deployment', 'a', 'prod', { app: 'a' }, 2),
            ],
          },
        ]),
      });

    expect(check({ minAvailable: 1, maxUnavailable: 1 }).diagnostics[0]?.code).toBe(
      'conflicting-disruption-fields',
    );
    expect(check({}).diagnostics[0]?.code).toBe('missing-disruption-field');
    expect(check({ minAvailable: -1 }).diagnostics[0]?.code).toBe('invalid-disruption-value');
    expect(check({ minAvailable: 1.5 }).diagnostics[0]?.code).toBe('invalid-disruption-value');
    expect(check({ minAvailable: '101%' }).diagnostics[0]?.code).toBe('invalid-disruption-value');
    expect(check({ maxUnavailable: '50.5%' }).diagnostics[0]?.code).toBe(
      'invalid-disruption-value',
    );
    expect(check({ maxUnavailable: 'auto' }).diagnostics[0]?.code).toBe('invalid-disruption-value');
    expect(check({ minAvailable: null }).diagnostics[0]?.code).toBe('invalid-disruption-value');
  });

  it('returns inconclusive for unsupported selectors and dynamic or non-positive replica counts', () => {
    const exprResult = compareHelmDisruptionBudgetFit({
      before: render([]),
      after: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(
              0,
              'pdb',
              'prod',
              {
                matchLabels: { app: 'a' },
                matchExpressions: [{ key: 'env', operator: 'In', values: ['prod'] }],
              },
              { minAvailable: 1 },
            ),
            workloadDoc(1, 'Deployment', 'a', 'prod', { app: 'a' }, 1),
          ],
        },
      ]),
    });
    expect(exprResult.status).toBe('inconclusive');
    expect(exprResult.diagnostics[0]?.code).toBe('unsupported-selector');

    const emptySelector = compareHelmDisruptionBudgetFit({
      before: render([]),
      after: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'pdb', 'prod', { matchLabels: {} }, { minAvailable: 1 }),
            workloadDoc(1, 'Deployment', 'a', 'prod', { app: 'a' }, 1),
          ],
        },
      ]),
    });
    expect(emptySelector.status).toBe('inconclusive');
    expect(emptySelector.diagnostics[0]?.code).toBe('unsupported-selector');

    const dynamicReplicas = compareHelmDisruptionBudgetFit({
      before: render([]),
      after: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'pdb', 'prod', { matchLabels: { app: 'a' } }, { minAvailable: 1 }),
            workloadDoc(1, 'Deployment', 'a', 'prod', { app: 'a' }, 2, true),
          ],
        },
      ]),
    });
    expect(dynamicReplicas.status).toBe('inconclusive');
    expect(dynamicReplicas.diagnostics[0]?.code).toBe('dynamic-replica-count');

    const omittedReplicas = compareHelmDisruptionBudgetFit({
      before: render([]),
      after: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'pdb', 'prod', { matchLabels: { app: 'a' } }, { minAvailable: 1 }),
            workloadDoc(1, 'Deployment', 'a', 'prod', { app: 'a' }),
          ],
        },
      ]),
    });
    expect(omittedReplicas.status).toBe('inconclusive');
    expect(omittedReplicas.diagnostics[0]?.code).toBe('dynamic-replica-count');

    const zeroReplicas = compareHelmDisruptionBudgetFit({
      before: render([]),
      after: render([
        {
          path: 'templates/app.yaml',
          documents: [
            pdbDoc(0, 'pdb', 'prod', { matchLabels: { app: 'a' } }, { minAvailable: 1 }),
            workloadDoc(1, 'Deployment', 'a', 'prod', { app: 'a' }, 0),
          ],
        },
      ]),
    });
    expect(zeroReplicas.status).toBe('inconclusive');
    expect(zeroReplicas.diagnostics[0]?.code).toBe('invalid-or-non-positive-replicas');
  });

  it('rejects malformed normalized input and duplicate document locations', () => {
    expect(() =>
      compareHelmDisruptionBudgetFit({
        before: render([
          {
            path: '../escape.yaml',
            documents: [],
          },
        ]),
        after: render([]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmDisruptionBudgetFit({
        before: render([
          {
            path: 'templates/dup.yaml',
            documents: [
              pdbDoc(0, 'a', 'prod', { matchLabels: { app: 'a' } }, { minAvailable: 1 }),
              pdbDoc(0, 'b', 'prod', { matchLabels: { app: 'b' } }, { minAvailable: 1 }),
            ],
          },
        ]),
        after: render([]),
      }),
    ).toThrow('invalid normalized input');
  });
});

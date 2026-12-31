import { describe, expect, it } from 'vitest';
import { validateHelmResourceFieldReferences } from '../src/helm-resource-field-references.js';

const chart = { name: 'shop', version: '2.1.0' };
const deployment = (name: string, containers: unknown[], initContainers?: unknown[]) => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  metadata: { name },
  spec: { template: { spec: { containers, ...(initContainers ? { initContainers } : {}) } } },
});
const field = (name: string, containerName?: string) => ({
  name,
  valueFrom: {
    resourceFieldRef: {
      resource: 'limits.cpu',
      ...(containerName === undefined ? {} : { containerName }),
    },
  },
});
const validate = (
  documents: unknown[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  validateHelmResourceFieldReferences({
    chart,
    renderRevision: 'render-42',
    completeness,
    templates: [{ path: 'templates/workloads.yaml', documents }],
  });

describe('Helm resource field reference validation', () => {
  it('accepts implicit declaring-container references in ordinary and init containers', () => {
    const result = validate([
      deployment(
        'api',
        [{ name: 'app', env: [field('CPU_LIMIT')] }],
        [{ name: 'setup', env: [field('MEMORY_LIMIT')] }],
      ),
    ]);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('resolves explicit names within the same pod and reports missing names with document identity', () => {
    const result = validate([
      deployment('first', [
        { name: 'app', env: [field('TARGET_CPU', 'sidecar'), field('MISSING', 'ghost')] },
        { name: 'sidecar' },
      ]),
      deployment('second', [{ name: 'app', env: [field('MISSING_HERE', 'sidecar')] }]),
    ]);
    expect(result.findings).toEqual([
      {
        code: 'missing-container',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/workloads.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'first' },
        container: { group: 'containers', index: 0, name: 'app' },
        envName: 'MISSING',
        referencedContainerName: 'ghost',
      },
      {
        code: 'missing-container',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/workloads.yaml',
        documentIndex: 1,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'second' },
        container: { group: 'containers', index: 0, name: 'app' },
        envName: 'MISSING_HERE',
        referencedContainerName: 'sidecar',
      },
    ]);
  });

  it('reports ambiguous duplicate container identities including cross-group duplicates', () => {
    const result = validate([
      deployment('api', [{ name: 'worker', env: [field('CPU', 'worker')] }], [{ name: 'worker' }]),
    ]);
    expect(result.findings).toMatchObject([
      {
        code: 'ambiguous-container',
        documentIndex: 0,
        envName: 'CPU',
        resource: { name: 'api' },
        referencedContainerName: 'worker',
      },
    ]);
  });

  it('traverses CronJob pod templates and ignores unrelated secret references', () => {
    const result = validate([
      {
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        metadata: { name: 'nightly', namespace: 'ops' },
        spec: {
          jobTemplate: {
            spec: {
              template: {
                spec: {
                  containers: [
                    {
                      name: 'job',
                      env: [
                        field('MISSING', 'absent'),
                        {
                          name: 'TOKEN',
                          valueFrom: { secretKeyRef: { name: 'credentials', key: 'token' } },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          },
        },
      },
    ]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'missing-container',
      documentIndex: 0,
      envName: 'MISSING',
      resource: { kind: 'CronJob', name: 'nightly', namespace: 'ops' },
    });
  });

  it('keeps incomplete and failed inventories separate from findings', () => {
    expect(
      validate(
        [deployment('api', [{ name: 'app', env: [field('CPU', 'missing')] }])],
        'incomplete',
      ),
    ).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'render-incomplete', evidenceLevel: 'static_tool' }],
    });
    expect(
      validate([deployment('api', [{ name: 'app', env: [field('CPU', 'missing')] }])], 'failed'),
    ).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'render-failed', evidenceLevel: 'static_tool' }],
    });
  });

  it('suppresses definite misses when a pod container inventory is malformed', () => {
    const result = validate([
      deployment('api', [{ name: 'app', env: [field('CPU', 'missing')] }, { env: [] }]),
    ]);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.some((item) => item.code === 'malformed-pod-spec')).toBe(true);
  });
});

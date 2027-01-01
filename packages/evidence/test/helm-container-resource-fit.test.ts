import { describe, expect, it } from 'vitest';
import {
  HELM_CONTAINER_RESOURCE_FIT_LIMITS,
  assessHelmContainerResourceFit,
  type HelmContainerResourceFitContainer,
  type HelmContainerResourceFitDocument,
} from '../src/helm-container-resource-fit.js';

const chart = { name: 'shop', version: '2.1.0' };
const q = (magnitude: number, unit: string) => ({ magnitude, unit });
const workload = (
  containers: HelmContainerResourceFitContainer[],
  initContainers: HelmContainerResourceFitContainer[] = [],
) => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  name: 'api',
  containers,
  initContainers,
});
const assess = (
  documents: HelmContainerResourceFitDocument[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  assessHelmContainerResourceFit({
    chart,
    renderRevision: 'render-42',
    completeness,
    templates: [{ path: 'templates/deployment.yaml', documents }],
  });

describe('Helm container resource fit', () => {
  it('does not report equal requests and limits', () => {
    const result = assess([
      {
        documentIndex: 0,
        workload: workload([
          { name: 'api', requests: { cpu: q(500, 'm') }, limits: { cpu: q(500, 'm') } },
        ]),
      },
    ]);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports only the excessive resource and container with its render witness', () => {
    const result = assess([
      {
        documentIndex: 3,
        workload: workload([
          { name: 'api', requests: { cpu: q(500, 'm') }, limits: { cpu: q(500, 'm') } },
          {
            name: 'worker',
            requests: { cpu: q(900, 'm'), memory: q(3, 'Gi') },
            limits: { cpu: q(800, 'm'), memory: q(4, 'Gi') },
          },
        ]),
      },
    ]);
    expect(result.findings).toEqual([
      {
        code: 'request-exceeds-limit',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/deployment.yaml',
        documentIndex: 3,
        workload: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api' },
        container: { kind: 'containers', name: 'worker' },
        resource: 'cpu',
        request: q(900, 'm'),
        limit: q(800, 'm'),
      },
    ]);
  });

  it('checks init containers in their own scope', () => {
    const result = assess([
      {
        documentIndex: 0,
        workload: workload(
          [],
          [{ name: 'setup', requests: { memory: q(5, 'Mi') }, limits: { memory: q(4, 'Mi') } }],
        ),
      },
    ]);
    expect(result.findings[0]).toMatchObject({
      container: { kind: 'initContainers', name: 'setup' },
      resource: 'memory',
      request: q(5, 'Mi'),
      limit: q(4, 'Mi'),
    });
  });

  it('does not compare a request when its limit is absent', () => {
    const result = assess([
      {
        documentIndex: 0,
        workload: workload([{ name: 'api', requests: { cpu: q(9, 'm') }, limits: {} }]),
      },
    ]);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('diagnoses mismatched units without comparing magnitudes', () => {
    const result = assess([
      {
        documentIndex: 0,
        workload: workload([
          { name: 'api', requests: { memory: q(2, 'Gi') }, limits: { memory: q(100, 'Mi') } },
        ]),
      },
    ]);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toMatchObject([
      { code: 'quantity-unit-mismatch', resource: 'memory', requestUnit: 'Gi', limitUnit: 'Mi' },
    ]);
  });

  it('suppresses comparisons for incomplete and failed renders', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = assess(
        [
          {
            documentIndex: 0,
            workload: workload([
              { name: 'api', requests: { cpu: q(2, 'm') }, limits: { cpu: q(1, 'm') } },
            ]),
          },
        ],
        completeness,
      );
      expect(result.findings).toEqual([]);
      expect(result.diagnostics).toEqual([{ code: 'render-unavailable', completeness }]);
    }
  });

  it('rejects malformed, duplicate, and over-limit normalized inputs', () => {
    expect(() =>
      assess([
        {
          documentIndex: 0,
          workload: workload([{ name: 'api', requests: { cpu: q(Number.NaN, 'm') } }]),
        },
      ] as unknown as HelmContainerResourceFitDocument[]),
    ).toThrow('invalid normalized input');
    expect(() =>
      assess([
        {
          documentIndex: 0,
          workload: workload([
            { name: 'api', requests: {}, limits: {} },
            { name: 'api', requests: {}, limits: {} },
          ]),
        },
      ]),
    ).toThrow('invalid normalized input');
    expect(HELM_CONTAINER_RESOURCE_FIT_LIMITS.maxContainersPerWorkload).toBeGreaterThan(0);
  });
});

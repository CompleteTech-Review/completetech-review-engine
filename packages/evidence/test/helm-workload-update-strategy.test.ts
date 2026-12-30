import { describe, expect, it } from 'vitest';
import { inspectHelmWorkloadUpdateStrategies } from '../src/helm-workload-update-strategy.js';

const document = (
  kind: string,
  name: string,
  namespace: string | undefined,
  strategy: unknown,
  documentIndex = 0,
  apiVersion = 'apps/v1',
) => ({
  documentIndex,
  workload: { apiVersion, kind, name, ...(namespace === undefined ? {} : { namespace }), strategy },
});

const input = (
  documents: ReturnType<typeof document>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => ({
  chart: { name: 'shop', version: '2.1.0' },
  renderRevision: 'render-42',
  completeness,
  templates: [{ path: 'templates/workloads.yaml', documents }],
});

describe('Helm workload update strategy evidence', () => {
  it('accepts explicit rolling strategies and conservatively omits defaults and unknown API versions', () => {
    const result = inspectHelmWorkloadUpdateStrategies(
      input([
        document('Deployment', 'api', 'blue', {
          type: 'RollingUpdate',
          rollingUpdate: { maxSurge: 1 },
        }),
        document(
          'StatefulSet',
          'db',
          'blue',
          { type: 'RollingUpdate', rollingUpdate: { partition: 1 } },
          1,
        ),
        document('Deployment', 'defaulted', 'blue', {}, 2),
        document(
          'Deployment',
          'unknown-api',
          'blue',
          { type: 'Recreate', rollingUpdate: {} },
          3,
          'example.io/v1',
        ),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('reports stale rolling settings left by Deployment and StatefulSet strategy transitions', () => {
    const result = inspectHelmWorkloadUpdateStrategies(
      input([
        document('Deployment', 'api', 'blue', {
          type: 'Recreate',
          rollingUpdate: { maxUnavailable: 1 },
        }),
        document(
          'StatefulSet',
          'db',
          'blue',
          { type: 'OnDelete', rollingUpdate: { partition: 2 } },
          1,
        ),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'incompatible-update-strategy-settings',
        chart: { name: 'shop', version: '2.1.0' },
        workload: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api', namespace: 'blue' },
        source: { templatePath: 'templates/workloads.yaml', documentIndex: 0 },
        strategyType: 'Recreate',
        setting: 'rollingUpdate',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'incompatible-update-strategy-settings',
        chart: { name: 'shop', version: '2.1.0' },
        workload: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'blue' },
        source: { templatePath: 'templates/workloads.yaml', documentIndex: 1 },
        strategyType: 'OnDelete',
        setting: 'rollingUpdate',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps same-name workloads in different namespaces distinct and ignores unsupported kinds', () => {
    const result = inspectHelmWorkloadUpdateStrategies(
      input([
        document('Deployment', 'api', 'blue', { type: 'Recreate', rollingUpdate: {} }),
        document('Deployment', 'api', 'green', { type: 'Recreate', rollingUpdate: {} }, 1),
        document('Job', 'api', 'blue', { type: 'Recreate', rollingUpdate: {} }, 2),
      ]),
    );
    expect(result.findings.map((finding) => finding.workload.namespace)).toEqual(['blue', 'green']);
  });

  it('does not make findings from incomplete or failed renders', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = inspectHelmWorkloadUpdateStrategies(
        input(
          [document('Deployment', 'api', 'blue', { type: 'Recreate', rollingUpdate: {} })],
          completeness,
        ),
      );
      expect(result.findings).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', completeness, evidenceLevel: 'static_tool' },
      ]);
    }
  });

  it('rejects malformed and duplicate source coordinates', () => {
    expect(() =>
      inspectHelmWorkloadUpdateStrategies(
        input([
          document('Deployment', 'api', 'blue', { type: 'Recreate', rollingUpdate: {} }),
          document('StatefulSet', 'db', 'blue', { type: 'OnDelete', rollingUpdate: {} }),
        ]),
      ),
    ).toThrow();
    expect(() =>
      inspectHelmWorkloadUpdateStrategies(
        input([
          {
            ...document('Deployment', 'api', 'blue', { type: 'Recreate', rollingUpdate: {} }),
            workload: {
              apiVersion: 'apps/v1',
              kind: 'Deployment',
              name: 'api',
              namespace: 'blue',
              strategy: null,
            },
          },
        ]),
      ),
    ).toThrow();
  });
});

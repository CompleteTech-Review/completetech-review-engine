import { describe, expect, it } from 'vitest';
import {
  findHelmServicePortRetargets,
  type HelmServicePortRetargetDocument,
  type HelmServicePortRetargetRevision,
} from '../src/helm-service-port-retarget.js';

const serviceDoc = (options?: {
  name?: string;
  namespace?: string;
  documentIndex?: number;
  selector?: Readonly<Record<string, string>>;
  ports?: readonly {
    readonly name?: string;
    readonly protocol?: 'TCP' | 'UDP' | 'SCTP';
    readonly targetPort: string | number;
  }[];
}): HelmServicePortRetargetDocument => ({
  documentIndex: options?.documentIndex ?? 0,
  apiVersion: 'v1',
  kind: 'Service',
  name: options?.name ?? 'api',
  ...(options?.namespace !== undefined ? { namespace: options.namespace } : {}),
  selector: options?.selector ?? { app: 'api' },
  ports: options?.ports ?? [{ name: 'http', protocol: 'TCP', targetPort: 'http' }],
});

const workloadDoc = (options?: {
  kind?: 'Deployment' | 'StatefulSet' | 'DaemonSet' | 'ReplicaSet';
  name?: string;
  namespace?: string;
  documentIndex?: number;
  podLabels?: Readonly<Record<string, string>>;
  containers?: readonly {
    readonly name: string;
    readonly ports: readonly {
      readonly name?: string;
      readonly containerPort: number;
      readonly protocol?: 'TCP' | 'UDP' | 'SCTP';
    }[];
  }[];
}): HelmServicePortRetargetDocument => ({
  documentIndex: options?.documentIndex ?? 1,
  apiVersion: 'apps/v1',
  kind: options?.kind ?? 'Deployment',
  name: options?.name ?? 'api',
  ...(options?.namespace !== undefined ? { namespace: options.namespace } : {}),
  podLabels: options?.podLabels ?? { app: 'api' },
  ...(options?.containers !== undefined
    ? { containers: options.containers }
    : {
        containers: [
          {
            name: 'server',
            ports: [{ name: 'http', containerPort: 8080, protocol: 'TCP' }],
          },
        ],
      }),
});

const revision = (
  documents: readonly HelmServicePortRetargetDocument[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  path = 'templates/api.yaml',
): HelmServicePortRetargetRevision => ({
  completeness,
  templates: [{ path, documents }],
});

describe('Helm Service port retargeting', () => {
  it('detects an actual declared container port change for the same named Service port', () => {
    const result = findHelmServicePortRetargets({
      before: revision([serviceDoc(), workloadDoc()], 'complete', 'templates/before.yaml'),
      after: revision(
        [
          serviceDoc(),
          workloadDoc({
            containers: [
              {
                name: 'server',
                ports: [{ name: 'http', containerPort: 9090, protocol: 'TCP' }],
              },
            ],
          }),
        ],
        'complete',
        'templates/after.yaml',
      ),
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.findings).toEqual([
      {
        code: 'service-port-retargeted',
        service: { apiVersion: 'v1', kind: 'Service', name: 'api' },
        portName: 'http',
        protocol: 'TCP',
        beforeTargetPort: 'http',
        afterTargetPort: 'http',
        beforeContainerPort: 8080,
        afterContainerPort: 9090,
        beforeSource: { templatePath: 'templates/before.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/after.yaml', documentIndex: 0 },
        selectedWorkloads: [
          {
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            name: 'api',
            beforeSource: { templatePath: 'templates/before.yaml', documentIndex: 1 },
            afterSource: { templatePath: 'templates/after.yaml', documentIndex: 1 },
          },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unproven).toEqual([]);
  });

  it('reports a numeric targetPort change when both ports are declared on the selected pod', () => {
    const containers = [
      {
        name: 'server',
        ports: [
          { name: 'http', containerPort: 8080, protocol: 'TCP' as const },
          { name: 'admin', containerPort: 8443, protocol: 'TCP' as const },
        ],
      },
    ];
    const result = findHelmServicePortRetargets({
      before: revision([
        serviceDoc({ ports: [{ name: 'http', targetPort: 8080 }] }),
        workloadDoc({ containers }),
      ]),
      after: revision([
        serviceDoc({ ports: [{ name: 'http', targetPort: 8443 }] }),
        workloadDoc({ containers }),
      ]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      beforeTargetPort: 8080,
      afterTargetPort: 8443,
      beforeContainerPort: 8080,
      afterContainerPort: 8443,
      protocol: 'TCP',
    });
  });

  it('does not report an equivalent name-to-number or number-to-name targetPort change', () => {
    const nameToNumber = findHelmServicePortRetargets({
      before: revision([
        serviceDoc({ ports: [{ name: 'http', targetPort: 'http' }] }),
        workloadDoc(),
      ]),
      after: revision([serviceDoc({ ports: [{ name: 'http', targetPort: 8080 }] }), workloadDoc()]),
    });
    expect(nameToNumber.status).toBe('complete');
    expect(nameToNumber.findings).toEqual([]);
    expect(nameToNumber.unproven).toEqual([]);

    const numberToName = findHelmServicePortRetargets({
      before: revision([
        serviceDoc({ ports: [{ name: 'http', targetPort: 8080 }] }),
        workloadDoc(),
      ]),
      after: revision([
        serviceDoc({ ports: [{ name: 'http', targetPort: 'http' }] }),
        workloadDoc(),
      ]),
    });
    expect(numberToName.status).toBe('complete');
    expect(numberToName.findings).toEqual([]);
    expect(numberToName.unproven).toEqual([]);
  });

  it('matches Services and workloads strictly within the same namespace across multiple namespaces', () => {
    const before = revision([
      serviceDoc({ namespace: 'blue', documentIndex: 0 }),
      workloadDoc({ namespace: 'blue', documentIndex: 1 }),
      serviceDoc({ namespace: 'green', documentIndex: 2 }),
      workloadDoc({ namespace: 'green', documentIndex: 3 }),
      // Omitted namespace remains distinct from explicit namespaces
      serviceDoc({ documentIndex: 4 }),
      workloadDoc({ documentIndex: 5 }),
    ]);
    const after = revision([
      serviceDoc({ namespace: 'blue', documentIndex: 0 }),
      workloadDoc({
        namespace: 'blue',
        documentIndex: 1,
        containers: [{ name: 'server', ports: [{ name: 'http', containerPort: 8080 }] }],
      }),
      serviceDoc({ namespace: 'green', documentIndex: 2 }),
      workloadDoc({
        namespace: 'green',
        documentIndex: 3,
        containers: [{ name: 'server', ports: [{ name: 'http', containerPort: 9091 }] }],
      }),
      serviceDoc({ documentIndex: 4 }),
      workloadDoc({
        documentIndex: 5,
        containers: [{ name: 'server', ports: [{ name: 'http', containerPort: 8080 }] }],
      }),
    ]);

    const result = findHelmServicePortRetargets({ before, after });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      service: { apiVersion: 'v1', kind: 'Service', name: 'api', namespace: 'green' },
      beforeContainerPort: 8080,
      afterContainerPort: 9091,
    });
  });

  it('keeps mixed rollouts where selected pods resolve to different ports separate from proven retargeting', () => {
    const before = revision([
      serviceDoc({ selector: { app: 'api' }, documentIndex: 0 }),
      workloadDoc({
        name: 'api-stable',
        documentIndex: 1,
        podLabels: { app: 'api', track: 'stable' },
        containers: [{ name: 'server', ports: [{ name: 'http', containerPort: 8080 }] }],
      }),
      workloadDoc({
        name: 'api-canary',
        documentIndex: 2,
        podLabels: { app: 'api', track: 'canary' },
        containers: [{ name: 'server', ports: [{ name: 'http', containerPort: 8080 }] }],
      }),
    ]);
    const after = revision([
      serviceDoc({ selector: { app: 'api' }, documentIndex: 0 }),
      workloadDoc({
        name: 'api-stable',
        documentIndex: 1,
        podLabels: { app: 'api', track: 'stable' },
        containers: [{ name: 'server', ports: [{ name: 'http', containerPort: 8080 }] }],
      }),
      workloadDoc({
        name: 'api-canary',
        documentIndex: 2,
        podLabels: { app: 'api', track: 'canary' },
        containers: [{ name: 'server', ports: [{ name: 'http', containerPort: 9090 }] }],
      }),
    ]);

    const result = findHelmServicePortRetargets({ before, after });
    expect(result.findings).toEqual([]);
    expect(result.unproven).toEqual([
      expect.objectContaining({
        code: 'mixed-target-ports',
        side: 'after',
        portName: 'http',
        protocol: 'TCP',
      }),
    ]);
  });

  it('keeps selector churn separate from proven retargeting', () => {
    const result = findHelmServicePortRetargets({
      before: revision([
        serviceDoc({ selector: { app: 'api', tier: 'web' } }),
        workloadDoc({ podLabels: { app: 'api', tier: 'web' } }),
      ]),
      after: revision([
        serviceDoc({ selector: { app: 'api', tier: 'edge' } }),
        workloadDoc({
          podLabels: { app: 'api', tier: 'edge' },
          containers: [{ name: 'server', ports: [{ name: 'http', containerPort: 9090 }] }],
        }),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.unproven).toEqual([
      expect.objectContaining({
        code: 'selector-churn',
        portName: 'http',
        protocol: 'TCP',
      }),
    ]);
  });

  it('keeps missing containers separate from proven retargeting', () => {
    const result = findHelmServicePortRetargets({
      before: revision([serviceDoc(), workloadDoc()]),
      after: revision([serviceDoc(), workloadDoc({ containers: [] })]),
    });

    expect(result.findings).toEqual([]);
    expect(result.unproven).toEqual([
      expect.objectContaining({
        code: 'missing-containers',
        side: 'after',
        portName: 'http',
      }),
    ]);
  });

  it('keeps conflicting named ports within a selected pod separate from proven retargeting', () => {
    const result = findHelmServicePortRetargets({
      before: revision([serviceDoc(), workloadDoc()]),
      after: revision([
        serviceDoc(),
        workloadDoc({
          containers: [
            { name: 'server', ports: [{ name: 'http', containerPort: 8080, protocol: 'TCP' }] },
            { name: 'proxy', ports: [{ name: 'http', containerPort: 9090, protocol: 'TCP' }] },
          ],
        }),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.unproven).toEqual([
      expect.objectContaining({
        code: 'conflicting-named-ports',
        side: 'after',
        portName: 'http',
      }),
    ]);
  });

  it('keeps unmatched revisions and protocol mismatches separate from proven retargeting', () => {
    const result = findHelmServicePortRetargets({
      before: revision([
        serviceDoc({ ports: [{ name: 'http', protocol: 'TCP', targetPort: 'http' }] }),
        workloadDoc(),
      ]),
      after: revision([
        serviceDoc({ ports: [{ name: 'http', protocol: 'UDP', targetPort: 'http' }] }),
        workloadDoc({
          containers: [
            { name: 'server', ports: [{ name: 'http', containerPort: 9090, protocol: 'UDP' }] },
          ],
        }),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.unproven).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'unmatched-revision', side: 'before', protocol: 'TCP' }),
        expect.objectContaining({ code: 'unmatched-revision', side: 'after', protocol: 'UDP' }),
      ]),
    );
  });

  it('marks incomplete or failed renders inconclusive without emitting findings', () => {
    const before = revision([serviceDoc(), workloadDoc()], 'complete');
    const after = revision(
      [
        serviceDoc(),
        workloadDoc({
          containers: [{ name: 'server', ports: [{ name: 'http', containerPort: 9090 }] }],
        }),
      ],
      'incomplete',
    );
    const result = findHelmServicePortRetargets({ before, after });
    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'render-unavailable',
        beforeCompleteness: 'complete',
        afterCompleteness: 'incomplete',
      },
    ]);
  });

  it('keeps numeric targetPorts that are not declared in selected pods separate from proven retargeting', () => {
    const result = findHelmServicePortRetargets({
      before: revision([
        serviceDoc({ ports: [{ name: 'http', targetPort: 8080 }] }),
        workloadDoc(),
      ]),
      after: revision([serviceDoc({ ports: [{ name: 'http', targetPort: 9999 }] }), workloadDoc()]),
    });

    expect(result.findings).toEqual([]);
    expect(result.unproven).toEqual([
      expect.objectContaining({ code: 'missing-target-port', side: 'after', portName: 'http' }),
    ]);
  });

  it('rejects malformed, duplicate, or out-of-range inputs', () => {
    expect(() =>
      findHelmServicePortRetargets({
        before: revision([serviceDoc({ documentIndex: 0 }), serviceDoc({ documentIndex: 0 })]),
        after: revision([]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      findHelmServicePortRetargets({
        before: revision([
          serviceDoc({
            ports: [{ name: 'http', targetPort: 70000 }],
          }),
        ]),
        after: revision([]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      findHelmServicePortRetargets({
        before: revision([serviceDoc()], 'complete', '../escape.yaml'),
        after: revision([]),
      }),
    ).toThrow('invalid normalized input');
  });
});

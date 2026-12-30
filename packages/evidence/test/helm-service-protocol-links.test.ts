import { describe, expect, it } from 'vitest';
import { inspectHelmServiceProtocolLinks } from '../src/helm-service-protocol-links.js';

const service = (
  options: {
    name?: string;
    namespace?: string;
    omitNamespace?: boolean;
    selector?: Record<string, string>;
    ports?: readonly {
      port: number;
      targetPort?: number | string;
      protocol?: 'TCP' | 'UDP' | 'SCTP';
    }[];
    documentIndex?: number;
  } = {},
) => ({
  path: 'templates/services.yaml',
  resource: {
    documentIndex: options.documentIndex ?? 0,
    apiVersion: 'v1',
    kind: 'Service',
    name: options.name ?? 'api',
    ...(options.omitNamespace ? {} : { namespace: options.namespace ?? 'blue' }),
  },
  selector: options.selector ?? { app: 'api' },
  ports: options.ports ?? [{ port: 80, targetPort: 'web' }],
});

const workload = (options: {
  name: string;
  namespace?: string;
  omitNamespace?: boolean;
  labels?: Record<string, string>;
  ports?: readonly {
    name?: string;
    containerPort: number;
    protocol?: 'TCP' | 'UDP' | 'SCTP';
  }[];
  documentIndex?: number;
}) => ({
  path: 'templates/workloads.yaml',
  resource: {
    documentIndex: options.documentIndex ?? 0,
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    name: options.name,
    ...(options.omitNamespace ? {} : { namespace: options.namespace ?? 'blue' }),
  },
  templateLabels: options.labels ?? { app: 'api' },
  containers: [{ name: 'server', ports: options.ports ?? [{ name: 'web', containerPort: 8080 }] }],
});

const inspect = (overrides: Record<string, unknown> = {}) =>
  inspectHelmServiceProtocolLinks({
    completeness: 'complete',
    effectiveNamespace: 'blue',
    services: [service()],
    workloads: [workload({ name: 'api' })],
    ...overrides,
  });

describe('Helm Service target port protocols', () => {
  it('catches a TCP Service target accidentally linked to a UDP container port', () => {
    const result = inspect({
      services: [service({ ports: [{ port: 53, targetPort: 'dns', protocol: 'TCP' }] })],
      workloads: [
        workload({ name: 'dns', ports: [{ name: 'dns', containerPort: 5353, protocol: 'UDP' }] }),
      ],
    });
    expect(result.observations).toEqual([
      expect.objectContaining({
        status: 'protocol-mismatch',
        serviceProtocol: 'TCP',
        targetProtocol: 'UDP',
      }),
    ]);
  });

  it('accepts a corrected matching UDP Service and container declaration', () => {
    const result = inspect({
      services: [service({ ports: [{ port: 53, targetPort: 'dns', protocol: 'UDP' }] })],
      workloads: [
        workload({ name: 'dns', ports: [{ name: 'dns', containerPort: 5353, protocol: 'UDP' }] }),
      ],
    });
    expect(result.observations[0]).toMatchObject({
      status: 'resolved',
      targetPort: 5353,
      targetProtocol: 'UDP',
    });
  });

  it('resolves a named target independently for every selected workload', () => {
    const result = inspect({
      workloads: [
        workload({ name: 'one', ports: [{ name: 'web', containerPort: 8080 }] }),
        workload({ name: 'two', ports: [{ name: 'web', containerPort: 9090 }] }),
      ],
    });
    expect(result.observations.map((item) => item.targetPort)).toEqual([8080, 9090]);
  });

  it('uses normalized selectors, exact namespaces and pod labels', () => {
    const result = inspect({
      services: [service({ selector: { tier: 'backend' } })],
      workloads: [
        workload({ name: 'selected', labels: { tier: 'backend' } }),
        workload({ name: 'label-miss', labels: { tier: 'frontend' } }),
        workload({ name: 'namespace-miss', namespace: 'green', labels: { tier: 'backend' } }),
      ],
    });
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]?.workload?.name).toBe('selected');
  });

  it('distinguishes a protocol-only miss from a target that is absent', () => {
    const result = inspect({
      services: [service({ ports: [{ port: 80, targetPort: 8080 }] })],
      workloads: [workload({ name: 'api', ports: [{ containerPort: 8080, protocol: 'UDP' }] })],
    });
    expect(result.observations[0]?.status).toBe('protocol-mismatch');
    const absent = inspect({
      services: [service({ ports: [{ port: 80, targetPort: 8081 }] })],
      workloads: [workload({ name: 'api', ports: [{ containerPort: 8080 }] })],
    });
    expect(absent.observations[0]?.status).toBe('no-target');
  });

  it('defaults omitted protocols to TCP', () => {
    const result = inspect({
      services: [service({ ports: [{ port: 80, targetPort: 8080 }] })],
      workloads: [workload({ name: 'api', ports: [{ containerPort: 8080 }] })],
    });
    expect(result.observations[0]).toMatchObject({
      status: 'resolved',
      serviceProtocol: 'TCP',
      targetProtocol: 'TCP',
    });
  });

  it('keeps incomplete render and externally managed endpoint targets unresolved', () => {
    const partial = inspect({ completeness: 'incomplete' });
    expect(partial.observations[0]?.status).toBe('unresolved');
    const external = inspect({ services: [service({ selector: {} })], workloads: [] });
    expect(external.observations[0]?.status).toBe('unresolved');
  });

  it('does not change results when services, workloads, or declarations are reordered', () => {
    const services = [
      service({ name: 'a', documentIndex: 0 }),
      service({ name: 'b', documentIndex: 1, ports: [{ port: 81, targetPort: 'web' }] }),
    ];
    const workloads = [
      workload({
        name: 'one',
        ports: [
          { name: 'web', containerPort: 8080 },
          { name: 'admin', containerPort: 9090 },
        ],
      }),
      workload({ name: 'two', ports: [{ name: 'web', containerPort: 8081 }] }),
    ];
    const normalize = (items: ReturnType<typeof inspect>['observations']) =>
      items
        .map(({ service: itemService, workload: itemWorkload, ...item }) => [
          itemService.name,
          itemWorkload?.name,
          item.status,
          item.targetPort,
        ])
        .sort();
    expect(normalize(inspect({ services, workloads }).observations)).toEqual(
      normalize(
        inspect({ services: [...services].reverse(), workloads: [...workloads].reverse() })
          .observations,
      ),
    );
  });

  it('leaves unrelated workloads outside the selector scope and applies the effective namespace', () => {
    const result = inspect({
      services: [service({ omitNamespace: true, selector: { app: 'api' } })],
      workloads: [
        workload({ name: 'api', omitNamespace: true }),
        workload({ name: 'other', namespace: 'green', labels: { app: 'api' } }),
        workload({ name: 'unrelated', labels: { app: 'worker' } }),
      ],
    });
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]?.workload).toMatchObject({ name: 'api', namespace: 'blue' });
  });

  it('marks multiple matching target declarations ambiguous', () => {
    const result = inspect({
      services: [service({ ports: [{ port: 80, targetPort: 'web' }] })],
      workloads: [
        workload({
          name: 'api',
          ports: [
            { name: 'web', containerPort: 8080 },
            { name: 'web', containerPort: 8081 },
          ],
        }),
      ],
    });
    expect(result.observations[0]?.status).toBe('ambiguous-target');
  });
});

import { describe, expect, it } from 'vitest';
import { compareHelmProbeHandlerPorts } from '../src/helm-probe-handler-ports.js';

const container = (
  name: string,
  ports: readonly { name?: string; containerPort: number }[] | undefined,
  probes: Record<string, unknown> = {},
) => ({ name, ...(ports === undefined ? {} : { ports }), ...probes });
const doc = (
  name: string,
  containers: readonly ReturnType<typeof container>[],
  documentIndex = 0,
) => ({
  documentIndex,
  workload: { kind: 'Deployment', name, namespace: 'demo', containers },
});
const render = (
  documents: ReturnType<typeof doc>[],
  path = 'templates/deploy.yaml',
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => ({ completeness, templates: [{ path, documents }] });
const run = (before: ReturnType<typeof render>, after: ReturnType<typeof render>) =>
  compareHelmProbeHandlerPorts({ before, after });

describe('retained Helm named probe handler ports', () => {
  it('detects HTTP and TCP retargeting for readiness and liveness', () => {
    const result = run(
      render([
        doc('api', [
          container('main', [{ name: 'web', containerPort: 8080 }], {
            readinessProbe: { httpGet: { port: 'web' } },
            livenessProbe: { tcpSocket: { port: 'web' } },
          }),
        ]),
      ]),
      render([
        doc('api', [
          container('main', [{ name: 'web', containerPort: 9090 }], {
            readinessProbe: { httpGet: { port: 'web' } },
            livenessProbe: { tcpSocket: { port: 'web' } },
          }),
        ]),
      ]),
    );
    expect(result.findings).toHaveLength(2);
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'probe-port-retargeted',
          probeKind: 'readiness',
          protocol: 'http',
          beforePort: 8080,
          afterPort: 9090,
        }),
        expect.objectContaining({
          code: 'probe-port-retargeted',
          probeKind: 'liveness',
          protocol: 'tcp',
          beforePort: 8080,
          afterPort: 9090,
        }),
      ]),
    );
  });

  it('scopes reused names to containers and matches probes across moved templates', () => {
    const before = render([
      doc('api', [
        container('main', [{ name: 'web', containerPort: 8080 }], {
          readinessProbe: { httpGet: { port: 'web' } },
        }),
        container('sidecar', [{ name: 'web', containerPort: 7000 }], {
          readinessProbe: { httpGet: { port: 'web' } },
        }),
      ]),
    ]);
    const after = render(
      [
        doc('api', [
          container('sidecar', [{ name: 'web', containerPort: 7001 }], {
            readinessProbe: { httpGet: { port: 'web' } },
          }),
          container('main', [{ name: 'web', containerPort: 8080 }], {
            readinessProbe: { httpGet: { port: 'web' } },
          }),
        ]),
      ],
      'templates/renamed.yaml',
    );
    expect(run(before, after).findings).toMatchObject([
      {
        container: 'sidecar',
        beforePort: 7000,
        afterPort: 7001,
        before: { templatePath: 'templates/deploy.yaml' },
        after: { templatePath: 'templates/renamed.yaml' },
      },
    ]);
  });

  it('is stable across template and document reorderings', () => {
    const a = render([
      doc('one', [
        container('c', [{ name: 'p', containerPort: 80 }], {
          readinessProbe: { httpGet: { port: 'p' } },
        }),
      ]),
      doc(
        'two',
        [
          container('c', [{ name: 'p', containerPort: 81 }], {
            readinessProbe: { httpGet: { port: 'p' } },
          }),
        ],
        1,
      ),
    ]);
    const b = render(
      [
        doc(
          'two',
          [
            container('c', [{ name: 'p', containerPort: 82 }], {
              readinessProbe: { httpGet: { port: 'p' } },
            }),
          ],
          1,
        ),
        doc('one', [
          container('c', [{ name: 'p', containerPort: 80 }], {
            readinessProbe: { httpGet: { port: 'p' } },
          }),
        ]),
      ],
      'templates/other.yaml',
    );
    expect(run(a, b).findings).toMatchObject([
      { workload: { name: 'two' }, beforePort: 81, afterPort: 82 },
    ]);
  });

  it('keeps missing and ambiguous declarations separate from retargeting', () => {
    const before = render([
      doc('api', [
        container('missing', undefined, { readinessProbe: { httpGet: { port: 'web' } } }),
        container(
          'duplicate',
          [
            { name: 'web', containerPort: 80 },
            { name: 'web', containerPort: 81 },
          ],
          { livenessProbe: { tcpSocket: { port: 'web' } } },
        ),
      ]),
    ]);
    const after = render([
      doc('api', [
        container('missing', [{ name: 'web', containerPort: 90 }], {
          readinessProbe: { httpGet: { port: 'web' } },
        }),
        container('duplicate', [{ name: 'web', containerPort: 90 }], {
          livenessProbe: { tcpSocket: { port: 'web' } },
        }),
      ]),
    ]);
    expect(run(before, after).findings).toEqual(
      expect.arrayContaining(
        [
          {
            code: 'probe-port-unresolved',
            container: 'missing',
            beforeStatus: 'missing',
            afterStatus: 'resolved',
          },
          {
            code: 'probe-port-unresolved',
            container: 'duplicate',
            beforeStatus: 'ambiguous',
            afterStatus: 'resolved',
          },
        ].map((finding) => expect.objectContaining(finding)),
      ),
    );
  });

  it('does not pair duplicate probe identities', () => {
    const before = render([
      doc('api', [
        container('main', [{ name: 'web', containerPort: 80 }], {
          readinessProbe: { httpGet: { port: 'web' } },
        }),
      ]),
    ]);
    const after = render([
      doc('api', [
        container('main', [{ name: 'web', containerPort: 90 }], {
          readinessProbe: { httpGet: { port: 'web' } },
        }),
      ]),
      doc(
        'api',
        [
          container('main', [{ name: 'web', containerPort: 91 }], {
            readinessProbe: { httpGet: { port: 'web' } },
          }),
        ],
        1,
      ),
    ]);
    expect(run(before, after).findings).toEqual([]);
  });

  it('ignores numeric references, changed handlers and changed named references', () => {
    const before = render([
      doc('api', [
        container(
          'main',
          [
            { name: 'web', containerPort: 80 },
            { name: 'admin', containerPort: 81 },
          ],
          {
            readinessProbe: { httpGet: { port: 'web' } },
            livenessProbe: { tcpSocket: { port: 80 } },
            startupProbe: { httpGet: { port: 'web' } },
          },
        ),
      ]),
    ]);
    const after = render([
      doc('api', [
        container(
          'main',
          [
            { name: 'web', containerPort: 90 },
            { name: 'admin', containerPort: 91 },
          ],
          {
            readinessProbe: { httpGet: { port: 'admin' } },
            livenessProbe: { tcpSocket: { port: 90 } },
            startupProbe: { tcpSocket: { port: 'web' } },
          },
        ),
      ]),
    ]);
    expect(run(before, after).findings).toEqual([]);
  });

  it('withholds conclusions when either render is unavailable', () => {
    const complete = render([
      doc('api', [
        container('main', [{ name: 'web', containerPort: 80 }], {
          readinessProbe: { httpGet: { port: 'web' } },
        }),
      ]),
    ]);
    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = run(complete, render([], 'templates/deploy.yaml', completeness));
      expect(result.findings).toEqual([]);
      expect(result.diagnostics).toContainEqual({
        code: 'render-unavailable',
        side: 'after',
        completeness,
      });
    }
  });
});

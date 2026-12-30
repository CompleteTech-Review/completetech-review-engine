import { describe, expect, it } from 'vitest';
import { projectHelmNamedProbePorts } from '../src/helm-named-probe-ports.js';

const container = (
  name: string,
  ports: readonly { name?: string; containerPort: number }[] | undefined,
  probes: Record<string, unknown> = {},
) => ({
  name,
  ...(ports === undefined ? {} : { ports }),
  ...probes,
});
const doc = (containers: readonly ReturnType<typeof container>[], documentIndex = 0) => ({
  documentIndex,
  workload: { kind: 'Pod', name: 'api', namespace: 'demo', containers },
});
const run = (
  documents: readonly ReturnType<typeof doc>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmNamedProbePorts({
    completeness,
    templates: [{ path: 'templates/pod.yaml', documents }],
  });

describe('Helm named probe port evidence', () => {
  it('resolves readiness, liveness and startup HTTP/TCP probe names against their own container', () => {
    const result = run([
      doc([
        container('api', [{ name: 'web', containerPort: 8080 }], {
          readinessProbe: { httpGet: { port: 'web' } },
          livenessProbe: { tcpSocket: { port: 'web' } },
          startupProbe: { httpGet: { port: 'web' } },
        }),
      ]),
    ]);
    expect(result.findings).toEqual([]);
    expect(result.observations).toHaveLength(3);
    expect(result.observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ probeKind: 'readiness', status: 'resolved', container: 'api' }),
        expect.objectContaining({ probeKind: 'liveness', status: 'resolved', container: 'api' }),
        expect.objectContaining({ probeKind: 'startup', status: 'resolved', container: 'api' }),
      ]),
    );
  });

  it('does not resolve a sibling container port with the same name', () => {
    const result = run([
      doc([
        container('api', [], { readinessProbe: { httpGet: { port: 'web' } } }),
        container('sidecar', [{ name: 'web', containerPort: 9090 }]),
      ]),
    ]);
    expect(result.findings).toMatchObject([
      {
        status: 'unknown',
        templatePath: 'templates/pod.yaml',
        documentIndex: 0,
        container: 'api',
        probeKind: 'readiness',
        target: 'web',
      },
    ]);
  });

  it('reports missing inventory, ambiguous duplicate names and unknown targets distinctly', () => {
    const result = run([
      doc([
        container('missing', undefined, { readinessProbe: { httpGet: { port: 'web' } } }),
        container(
          'duplicate',
          [
            { name: 'web', containerPort: 80 },
            { name: 'web', containerPort: 81 },
          ],
          {
            livenessProbe: { tcpSocket: { port: 'web' } },
          },
        ),
        container('unknown', [], { startupProbe: { httpGet: { port: 'web' } } }),
      ]),
    ]);
    expect(result.findings.map((finding) => finding.status)).toEqual([
      'missing',
      'ambiguous',
      'unknown',
    ]);
    expect(result.findings.map((finding) => finding.container)).toEqual([
      'missing',
      'duplicate',
      'unknown',
    ]);
    expect(result.findings.every((finding) => finding.evidenceLevel === 'static_tool')).toBe(true);
  });

  it('ignores numeric ports and omitted probes', () => {
    const result = run([
      doc([
        container('api', [], {
          readinessProbe: { httpGet: { port: 8080 } },
          livenessProbe: undefined,
        }),
      ]),
    ]);
    expect(result.findings).toEqual([]);
    expect(result.observations).toEqual([]);
  });

  it('withholds observations and findings for incomplete or failed renders', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      expect(
        run(
          [doc([container('api', [], { readinessProbe: { httpGet: { port: 'web' } } })])],
          completeness,
        ),
      ).toMatchObject({
        observations: [],
        findings: [],
        diagnostics: [{ code: 'render-unavailable', completeness }],
      });
    }
  });
});

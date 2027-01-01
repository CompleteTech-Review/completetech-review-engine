import { describe, expect, it } from 'vitest';
import {
  compareHelmProbePaths,
  type HelmProbePathContainer,
  type HelmProbePathDocument,
  type HelmProbePathRender,
} from '../src/helm-probe-path-retarget.js';

const container = (name: string, probes: Record<string, unknown> = {}): HelmProbePathContainer => ({
  name,
  ...probes,
});

const doc = (
  containers: readonly HelmProbePathContainer[],
  options: {
    readonly documentIndex?: number;
    readonly kind?: string;
    readonly name?: string;
    readonly namespace?: string;
  } = {},
): HelmProbePathDocument => ({
  documentIndex: options.documentIndex ?? 0,
  workload: {
    kind: options.kind ?? 'Deployment',
    name: options.name ?? 'api',
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
    containers,
  },
});

const render = (
  documents: readonly HelmProbePathDocument[],
  options: {
    readonly completeness?: 'complete' | 'incomplete' | 'failed';
    readonly path?: string;
  } = {},
): HelmProbePathRender => ({
  completeness: options.completeness ?? 'complete',
  templates: [
    {
      path: options.path ?? 'templates/deployment.yaml',
      documents,
    },
  ],
});

describe('Helm probe path retarget comparison', () => {
  it('detects retained readiness, liveness and startup HTTP probe path retargets', () => {
    const before = render([
      doc(
        [
          container('api', {
            readinessProbe: { httpGet: { path: '/readyz', port: 8080 } },
            livenessProbe: { httpGet: { path: '/livez', port: 8080 } },
            startupProbe: { httpGet: { path: '/startupz', port: 8080 } },
          }),
        ],
        { namespace: 'prod' },
      ),
    ]);
    const after = render(
      [
        doc(
          [
            container('api', {
              readinessProbe: { httpGet: { path: '/health/ready', port: 8080 } },
              livenessProbe: { httpGet: { path: '/livez', port: 8080 } },
              startupProbe: { httpGet: { path: '/health/start', port: 8080 } },
            }),
          ],
          { documentIndex: 2, namespace: 'prod' },
        ),
      ],
      { path: 'templates/workloads/api.yaml' },
    );

    const result = compareHelmProbePaths({ before, after });

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'probe-path-retargeted',
        workload: { kind: 'Deployment', name: 'api', namespace: 'prod' },
        container: 'api',
        probeKind: 'readiness',
        beforeSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/workloads/api.yaml', documentIndex: 2 },
        beforePath: '/readyz',
        afterPath: '/health/ready',
        beforePathSource: 'explicit',
        afterPathSource: 'explicit',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'probe-path-retargeted',
        workload: { kind: 'Deployment', name: 'api', namespace: 'prod' },
        container: 'api',
        probeKind: 'startup',
        beforeSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/workloads/api.yaml', documentIndex: 2 },
        beforePath: '/startupz',
        afterPath: '/health/start',
        beforePathSource: 'explicit',
        afterPathSource: 'explicit',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.observations.find((item) => item.probeKind === 'liveness')?.comparison).toBe(
      'unchanged',
    );
  });

  it('detects path exchanges between readiness and liveness probes', () => {
    const before = render([
      doc([
        container('api', {
          readinessProbe: { httpGet: { path: '/ready', port: 8080 } },
          livenessProbe: { httpGet: { path: '/live', port: 8080 } },
        }),
      ]),
    ]);
    const after = render([
      doc([
        container('api', {
          readinessProbe: { httpGet: { path: '/live', port: 8080 } },
          livenessProbe: { httpGet: { path: '/ready', port: 8080 } },
        }),
      ]),
    ]);

    const result = compareHelmProbePaths({ before, after });

    expect(result.findings).toEqual([
      expect.objectContaining({
        probeKind: 'liveness',
        beforePath: '/live',
        afterPath: '/ready',
      }),
      expect.objectContaining({
        probeKind: 'readiness',
        beforePath: '/ready',
        afterPath: '/live',
      }),
    ]);
  });

  it('matches containers by name regardless of container order', () => {
    const before = render([
      doc([
        container('api', { readinessProbe: { httpGet: { path: '/api/ready' } } }),
        container('sidecar', { readinessProbe: { httpGet: { path: '/sidecar/ready' } } }),
      ]),
    ]);
    const after = render([
      doc([
        container('sidecar', { readinessProbe: { httpGet: { path: '/sidecar/ready' } } }),
        container('api', { readinessProbe: { httpGet: { path: '/api/v2/ready' } } }),
      ]),
    ]);

    const result = compareHelmProbePaths({ before, after });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      container: 'api',
      probeKind: 'readiness',
      beforePath: '/api/ready',
      afterPath: '/api/v2/ready',
    });
  });

  it('isolates identically named workloads and containers across namespaces', () => {
    const before = render([
      doc([container('api', { readinessProbe: { httpGet: { path: '/ready' } } })], {
        documentIndex: 0,
        namespace: 'ns-a',
      }),
      doc([container('api', { readinessProbe: { httpGet: { path: '/ready' } } })], {
        documentIndex: 1,
        namespace: 'ns-b',
      }),
      doc([container('api', { readinessProbe: { httpGet: { path: '/ready' } } })], {
        documentIndex: 2,
      }),
    ]);
    const after = render([
      doc([container('api', { readinessProbe: { httpGet: { path: '/ready' } } })], {
        documentIndex: 0,
        namespace: 'ns-a',
      }),
      doc([container('api', { readinessProbe: { httpGet: { path: '/healthz' } } })], {
        documentIndex: 1,
        namespace: 'ns-b',
      }),
      doc([container('api', { readinessProbe: { httpGet: { path: '/default-ns' } } })], {
        documentIndex: 2,
      }),
    ]);

    const result = compareHelmProbePaths({ before, after });

    expect(result.findings).toHaveLength(2);
    expect(result.findings).toEqual([
      expect.objectContaining({
        workload: { kind: 'Deployment', name: 'api' },
        beforePath: '/ready',
        afterPath: '/default-ns',
      }),
      expect.objectContaining({
        workload: { kind: 'Deployment', name: 'api', namespace: 'ns-b' },
        beforePath: '/ready',
        afterPath: '/healthz',
      }),
    ]);
  });

  it('treats confirmed omission as default slash and detects omission-to-path changes', () => {
    const before = render([
      doc([
        container('omitted-to-slash', { readinessProbe: { httpGet: { port: 8080 } } }),
        container('slash-to-omitted', {
          readinessProbe: { httpGet: { path: '/', port: 8080 } },
        }),
        container('omitted-to-path', { readinessProbe: { httpGet: { port: 8080 } } }),
        container('path-to-omitted', {
          readinessProbe: { httpGet: { path: '/healthz', port: 8080 } },
        }),
      ]),
    ]);
    const after = render([
      doc([
        container('omitted-to-slash', {
          readinessProbe: { httpGet: { path: '/', port: 8080 } },
        }),
        container('slash-to-omitted', { readinessProbe: { httpGet: { port: 8080 } } }),
        container('omitted-to-path', {
          readinessProbe: { httpGet: { path: '/readyz', port: 8080 } },
        }),
        container('path-to-omitted', { readinessProbe: { httpGet: { port: 8080 } } }),
      ]),
    ]);

    const result = compareHelmProbePaths({ before, after });

    expect(result.findings).toEqual([
      expect.objectContaining({
        container: 'omitted-to-path',
        beforePath: '/',
        afterPath: '/readyz',
        beforePathSource: 'omitted-default',
        afterPathSource: 'explicit',
      }),
      expect.objectContaining({
        container: 'path-to-omitted',
        beforePath: '/healthz',
        afterPath: '/',
        beforePathSource: 'explicit',
        afterPathSource: 'omitted-default',
      }),
    ]);
    expect(
      result.observations.find((item) => item.container === 'omitted-to-slash')?.comparison,
    ).toBe('unchanged');
    expect(
      result.observations.find((item) => item.container === 'slash-to-omitted')?.comparison,
    ).toBe('unchanged');
  });

  it('preserves meaningful trailing slashes', () => {
    const before = render([
      doc([
        container('trailing-added', { readinessProbe: { httpGet: { path: '/health' } } }),
        container('trailing-kept', { readinessProbe: { httpGet: { path: '/health/' } } }),
      ]),
    ]);
    const after = render([
      doc([
        container('trailing-added', { readinessProbe: { httpGet: { path: '/health/' } } }),
        container('trailing-kept', { readinessProbe: { httpGet: { path: '/health/' } } }),
      ]),
    ]);

    const result = compareHelmProbePaths({ before, after });

    expect(result.findings).toEqual([
      expect.objectContaining({
        container: 'trailing-added',
        beforePath: '/health',
        afterPath: '/health/',
      }),
    ]);
    expect(result.observations.find((item) => item.container === 'trailing-kept')?.comparison).toBe(
      'unchanged',
    );
  });

  it('excludes non-HTTP handlers and handler changes without producing retarget findings', () => {
    const before = render([
      doc([
        container('http-to-tcp', { readinessProbe: { httpGet: { path: '/ready' } } }),
        container('exec-to-http', { livenessProbe: { exec: { command: ['true'] } } }),
        container('grpc-to-grpc', { startupProbe: { grpc: { port: 9090 } } }),
      ]),
    ]);
    const after = render([
      doc([
        container('http-to-tcp', { readinessProbe: { tcpSocket: { port: 8080 } } }),
        container('exec-to-http', { livenessProbe: { httpGet: { path: '/live' } } }),
        container('grpc-to-grpc', { startupProbe: { grpc: { port: 9091 } } }),
      ]),
    ]);

    const result = compareHelmProbePaths({ before, after });

    expect(result.findings).toEqual([]);
    expect(
      result.observations.map((item) => [item.container, item.probeKind, item.comparison]),
    ).toEqual([
      ['exec-to-http', 'liveness', 'handler-changed'],
      ['grpc-to-grpc', 'startup', 'non-http'],
      ['http-to-tcp', 'readiness', 'handler-changed'],
    ]);
  });

  it('excludes unresolved templates and unsupported URL forms without emitting query data', () => {
    const before = render([
      doc([
        container('template', {
          readinessProbe: { httpGet: { path: '{{ .Values.probe.path }}' } },
        }),
        container('env-template', {
          readinessProbe: { httpGet: { path: '/health/${ENV_NAME}' } },
        }),
        container('query', {
          readinessProbe: { httpGet: { path: '/healthz?token=super-secret-value' } },
        }),
        container('fragment', { readinessProbe: { httpGet: { path: '/healthz#frag' } } }),
        container('scheme', {
          readinessProbe: { httpGet: { path: 'https://example.com/healthz' } },
        }),
        container('relative', { readinessProbe: { httpGet: { path: 'healthz' } } }),
        container('dot-segment', { readinessProbe: { httpGet: { path: '/a/../healthz' } } }),
        container('double-slash', { readinessProbe: { httpGet: { path: '/a//b' } } }),
        container('empty', { readinessProbe: { httpGet: { path: '' } } }),
        container('percent', { readinessProbe: { httpGet: { path: '/health%2Fz' } } }),
        container('too-long', {
          readinessProbe: { httpGet: { path: `/${'a'.repeat(2050)}` } },
        }),
      ]),
    ]);
    const after = render([
      doc([
        container('template', { readinessProbe: { httpGet: { path: '/readyz' } } }),
        container('env-template', { readinessProbe: { httpGet: { path: '/readyz' } } }),
        container('query', {
          readinessProbe: { httpGet: { path: '/healthz?token=other-secret' } },
        }),
        container('fragment', { readinessProbe: { httpGet: { path: '/readyz' } } }),
        container('scheme', { readinessProbe: { httpGet: { path: '/readyz' } } }),
        container('relative', { readinessProbe: { httpGet: { path: '/readyz' } } }),
        container('dot-segment', { readinessProbe: { httpGet: { path: '/readyz' } } }),
        container('double-slash', { readinessProbe: { httpGet: { path: '/readyz' } } }),
        container('empty', { readinessProbe: { httpGet: { path: '/readyz' } } }),
        container('percent', { readinessProbe: { httpGet: { path: '/readyz' } } }),
        container('too-long', { readinessProbe: { httpGet: { path: '/readyz' } } }),
      ]),
    ]);

    const result = compareHelmProbePaths({ before, after });
    const serialized = JSON.stringify(result);

    expect(result.findings).toEqual([]);
    expect(serialized).not.toContain('super-secret-value');
    expect(serialized).not.toContain('other-secret');
    expect(serialized).not.toContain('token=');
    expect(serialized).not.toContain('?token');
    expect(serialized).not.toContain('.Values.probe.path');
    expect(serialized).not.toContain('ENV_NAME');
    expect(result.observations.find((item) => item.container === 'template')?.comparison).toBe(
      'unresolved-template',
    );
    expect(result.observations.find((item) => item.container === 'env-template')?.comparison).toBe(
      'unresolved-template',
    );
    for (const name of [
      'query',
      'fragment',
      'scheme',
      'relative',
      'dot-segment',
      'double-slash',
      'empty',
      'percent',
      'too-long',
    ]) {
      expect(result.observations.find((item) => item.container === name)?.comparison).toBe(
        'unsupported-url',
      );
    }
  });

  it('reports probe-added and probe-removed without emitting retarget findings', () => {
    const before = render([
      doc([
        container('api', {
          readinessProbe: { httpGet: { path: '/ready' } },
        }),
      ]),
    ]);
    const after = render([
      doc([
        container('api', {
          livenessProbe: { httpGet: { path: '/live' } },
        }),
      ]),
    ]);

    const result = compareHelmProbePaths({ before, after });

    expect(result.findings).toEqual([]);
    expect(result.observations.map((item) => [item.probeKind, item.comparison])).toEqual([
      ['liveness', 'probe-added'],
      ['readiness', 'probe-removed'],
    ]);
  });

  it('withholds observations and findings for incomplete or failed renders', () => {
    const sample = render([
      doc([container('api', { readinessProbe: { httpGet: { path: '/ready' } } })]),
    ]);
    for (const [beforeCompleteness, afterCompleteness] of [
      ['incomplete', 'complete'],
      ['complete', 'incomplete'],
      ['failed', 'complete'],
      ['complete', 'failed'],
      ['incomplete', 'failed'],
    ] as const) {
      const result = compareHelmProbePaths({
        before: { ...sample, completeness: beforeCompleteness },
        after: { ...sample, completeness: afterCompleteness },
      });
      expect(result).toEqual({
        observations: [],
        findings: [],
        diagnostics: [
          {
            code: 'render-unavailable',
            beforeCompleteness,
            afterCompleteness,
            evidenceLevel: 'static_tool',
          },
        ],
        evidenceCeiling: 'static_tool',
      });
    }
  });

  it('produces deterministic output regardless of document or container order', () => {
    const docA = doc(
      [
        container('z-sidecar', { readinessProbe: { httpGet: { path: '/a' } } }),
        container('a-main', { startupProbe: { httpGet: { path: '/a' } } }),
      ],
      { documentIndex: 0, namespace: 'ns-b' },
    );
    const docB = doc([container('api', { livenessProbe: { httpGet: { path: '/a' } } })], {
      documentIndex: 1,
      namespace: 'ns-a',
    });
    const docAAfter = doc(
      [
        container('a-main', { startupProbe: { httpGet: { path: '/b' } } }),
        container('z-sidecar', { readinessProbe: { httpGet: { path: '/b' } } }),
      ],
      { documentIndex: 0, namespace: 'ns-b' },
    );
    const docBAfter = doc([container('api', { livenessProbe: { httpGet: { path: '/b' } } })], {
      documentIndex: 1,
      namespace: 'ns-a',
    });

    const first = compareHelmProbePaths({
      before: render([docA, docB]),
      after: render([docAAfter, docBAfter]),
    });
    const second = compareHelmProbePaths({
      before: render([docB, docA]),
      after: render([docBAfter, docAAfter]),
    });

    expect(first).toEqual(second);
  });

  it('rejects malformed normalized input envelopes and duplicate identities', () => {
    expect(() =>
      compareHelmProbePaths({
        before: { completeness: 'unknown' as 'complete', templates: [] },
        after: render([]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmProbePaths({
        before: render([], { path: '../escape.yaml' }),
        after: render([]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmProbePaths({
        before: render([doc([container('api'), container('api')])]),
        after: render([]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmProbePaths({
        before: render([
          doc([container('api')], { documentIndex: 0 }),
          doc([container('api')], { documentIndex: 0 }),
        ]),
        after: render([]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmProbePaths({
        before: render([
          doc([container('api')], { documentIndex: 0 }),
          doc([container('api')], { documentIndex: 1 }),
        ]),
        after: render([]),
      }),
    ).toThrow('invalid normalized input');
  });

  it('marks mixed or non-object probes as malformed without throwing', () => {
    const before = render([
      doc([
        container('mixed', {
          readinessProbe: { httpGet: { path: '/a' }, tcpSocket: { port: 8080 } },
        }),
        container('not-object', { livenessProbe: 'bad' }),
        container('bad-httpget', { startupProbe: { httpGet: 123 } }),
      ]),
    ]);
    const after = render([
      doc([
        container('mixed', { readinessProbe: { httpGet: { path: '/b' } } }),
        container('not-object', { livenessProbe: { httpGet: { path: '/b' } } }),
        container('bad-httpget', { startupProbe: { httpGet: { path: '/b' } } }),
      ]),
    ]);

    const result = compareHelmProbePaths({ before, after });

    expect(result.findings).toEqual([]);
    expect(result.observations.map((item) => item.comparison)).toEqual([
      'malformed',
      'malformed',
      'malformed',
    ]);
  });
});

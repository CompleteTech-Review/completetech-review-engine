import { describe, expect, it } from 'vitest';
import {
  compareHelmProbeGraceOverrides,
  type HelmProbeGraceContainer,
  type HelmProbeGraceDocument,
  type HelmProbeGraceRender,
} from '../src/helm-probe-grace-override.js';

const container = (
  name: string,
  probes: {
    livenessProbe?: unknown;
    startupProbe?: unknown;
    readinessProbe?: unknown;
  } = {},
): HelmProbeGraceContainer => ({
  name,
  ...probes,
});

const doc = (
  containers: readonly HelmProbeGraceContainer[],
  options: {
    documentIndex?: number;
    kind?: string;
    name?: string;
    namespace?: string;
    terminationGracePeriodSeconds?: unknown;
  } = {},
): HelmProbeGraceDocument => ({
  documentIndex: options.documentIndex ?? 0,
  workload: {
    kind: options.kind ?? 'Deployment',
    name: options.name ?? 'api',
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
    ...(options.terminationGracePeriodSeconds === undefined
      ? {}
      : { terminationGracePeriodSeconds: options.terminationGracePeriodSeconds }),
    containers,
  },
});

const render = (
  documents: readonly HelmProbeGraceDocument[],
  options: {
    path?: string;
    completeness?: HelmProbeGraceRender['completeness'];
  } = {},
): HelmProbeGraceRender => ({
  completeness: options.completeness ?? 'complete',
  templates: [{ path: options.path ?? 'templates/deployment.yaml', documents }],
});

describe('Helm probe termination grace period override comparison', () => {
  it('resolves explicit probe override before pod value and reports reduction on override removal', () => {
    const result = compareHelmProbeGraceOverrides({
      before: render([
        doc(
          [
            container('app', {
              livenessProbe: { terminationGracePeriodSeconds: 60 },
              startupProbe: { terminationGracePeriodSeconds: 45 },
            }),
          ],
          { namespace: 'prod', terminationGracePeriodSeconds: 30 },
        ),
      ]),
      after: render([
        doc([container('app', { livenessProbe: {}, startupProbe: {} })], {
          namespace: 'prod',
          terminationGracePeriodSeconds: 30,
        }),
      ]),
    });

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'probe-termination-grace-reduced',
        workload: { kind: 'Deployment', name: 'api', namespace: 'prod' },
        container: 'app',
        probeKind: 'livenessProbe',
        beforeSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        beforeEffectiveSeconds: '60',
        afterEffectiveSeconds: '30',
        effectiveDeltaSeconds: '-30',
        beforeValueSource: 'probe',
        afterValueSource: 'pod',
        responsibleField: 'probe.terminationGracePeriodSeconds',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'probe-termination-grace-reduced',
        workload: { kind: 'Deployment', name: 'api', namespace: 'prod' },
        container: 'app',
        probeKind: 'startupProbe',
        beforeSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        beforeEffectiveSeconds: '45',
        afterEffectiveSeconds: '30',
        effectiveDeltaSeconds: '-15',
        beforeValueSource: 'probe',
        afterValueSource: 'pod',
        responsibleField: 'probe.terminationGracePeriodSeconds',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats a pod decrease masked by an explicit probe override as unchanged', () => {
    const result = compareHelmProbeGraceOverrides({
      before: render([
        doc(
          [
            container('app', {
              livenessProbe: { terminationGracePeriodSeconds: 40 },
            }),
          ],
          { terminationGracePeriodSeconds: 60 },
        ),
      ]),
      after: render([
        doc(
          [
            container('app', {
              livenessProbe: { terminationGracePeriodSeconds: 40 },
            }),
          ],
          { terminationGracePeriodSeconds: 10 },
        ),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.observations).toHaveLength(2);
    const liveness = result.observations.find((o) => o.probeKind === 'livenessProbe');
    expect(liveness).toMatchObject({
      comparison: 'unchanged',
      effectiveDeltaSeconds: '0',
      before: {
        status: 'resolved',
        effectiveSeconds: '40',
        source: 'probe',
        podSeconds: 60,
        probeSeconds: 40,
      },
      after: {
        status: 'resolved',
        effectiveSeconds: '40',
        source: 'probe',
        podSeconds: 10,
        probeSeconds: 40,
      },
      evidenceLevel: 'static_tool',
    });
  });

  it('reports pod field as responsible when pod grace period decreases without probe override', () => {
    const result = compareHelmProbeGraceOverrides({
      before: render([
        doc([container('app', { livenessProbe: {} })], { terminationGracePeriodSeconds: 60 }),
      ]),
      after: render([
        doc([container('app', { livenessProbe: {} })], { terminationGracePeriodSeconds: 30 }),
      ]),
    });

    expect(result.findings).toEqual([
      {
        code: 'probe-termination-grace-reduced',
        workload: { kind: 'Deployment', name: 'api' },
        container: 'app',
        probeKind: 'livenessProbe',
        beforeSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        beforeEffectiveSeconds: '60',
        afterEffectiveSeconds: '30',
        effectiveDeltaSeconds: '-30',
        beforeValueSource: 'pod',
        afterValueSource: 'pod',
        responsibleField: 'pod.terminationGracePeriodSeconds',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports both fields when an override is removed and the pod value also decreases', () => {
    const result = compareHelmProbeGraceOverrides({
      before: render([
        doc([container('app', { livenessProbe: { terminationGracePeriodSeconds: 60 } })], {
          terminationGracePeriodSeconds: 45,
        }),
      ]),
      after: render([
        doc([container('app', { livenessProbe: {} })], { terminationGracePeriodSeconds: 20 }),
      ]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      beforeEffectiveSeconds: '60',
      afterEffectiveSeconds: '20',
      effectiveDeltaSeconds: '-40',
      beforeValueSource: 'probe',
      afterValueSource: 'pod',
      responsibleField: 'both',
    });
  });

  it('allows zero duration without imposing a minimum', () => {
    const result = compareHelmProbeGraceOverrides({
      before: render([
        doc([container('app', { livenessProbe: { terminationGracePeriodSeconds: 1 } })], {
          terminationGracePeriodSeconds: 30,
        }),
      ]),
      after: render([
        doc([container('app', { livenessProbe: { terminationGracePeriodSeconds: 0 } })], {
          terminationGracePeriodSeconds: 30,
        }),
      ]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      beforeEffectiveSeconds: '1',
      afterEffectiveSeconds: '0',
      effectiveDeltaSeconds: '-1',
      responsibleField: 'probe.terminationGracePeriodSeconds',
    });
  });

  it('treats equal effective durations from different sources as unchanged', () => {
    const result = compareHelmProbeGraceOverrides({
      before: render([
        doc([container('app', { livenessProbe: {} })], { terminationGracePeriodSeconds: 30 }),
      ]),
      after: render([
        doc([container('app', { livenessProbe: { terminationGracePeriodSeconds: 30 } })], {
          terminationGracePeriodSeconds: 90,
        }),
      ]),
    });

    expect(result.findings).toEqual([]);
    const liveness = result.observations.find((o) => o.probeKind === 'livenessProbe');
    expect(liveness).toMatchObject({
      comparison: 'unchanged',
      effectiveDeltaSeconds: '0',
      before: { source: 'pod', effectiveSeconds: '30' },
      after: { source: 'probe', effectiveSeconds: '30' },
    });
  });

  it('ignores container order changes and matches retained containers across renders', () => {
    const result = compareHelmProbeGraceOverrides({
      before: render([
        doc(
          [
            container('sidecar', { livenessProbe: { terminationGracePeriodSeconds: 20 } }),
            container('app', { startupProbe: { terminationGracePeriodSeconds: 50 } }),
            container('removed', { livenessProbe: { terminationGracePeriodSeconds: 100 } }),
          ],
          { terminationGracePeriodSeconds: 30 },
        ),
      ]),
      after: render([
        doc(
          [
            container('added', { livenessProbe: { terminationGracePeriodSeconds: 5 } }),
            container('app', { startupProbe: { terminationGracePeriodSeconds: 25 } }),
            container('sidecar', { livenessProbe: { terminationGracePeriodSeconds: 20 } }),
          ],
          { terminationGracePeriodSeconds: 30 },
        ),
      ]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      container: 'app',
      probeKind: 'startupProbe',
      beforeEffectiveSeconds: '50',
      afterEffectiveSeconds: '25',
      effectiveDeltaSeconds: '-25',
    });
    expect(result.observations.map((o) => `${o.container}:${o.probeKind}`)).toEqual([
      'app:livenessProbe',
      'app:startupProbe',
      'sidecar:livenessProbe',
      'sidecar:startupProbe',
    ]);
  });

  it('isolates identically named workloads across multiple namespaces and omitted namespace', () => {
    const result = compareHelmProbeGraceOverrides({
      before: render(
        [
          doc([container('app', { livenessProbe: {} })], {
            documentIndex: 0,
            namespace: 'alpha',
            terminationGracePeriodSeconds: 60,
          }),
          doc([container('app', { livenessProbe: {} })], {
            documentIndex: 1,
            namespace: 'beta',
            terminationGracePeriodSeconds: 60,
          }),
          doc([container('app', { livenessProbe: {} })], {
            documentIndex: 2,
            terminationGracePeriodSeconds: 60,
          }),
        ],
        { path: 'templates/multi.yaml' },
      ),
      after: render(
        [
          doc([container('app', { livenessProbe: {} })], {
            documentIndex: 2,
            namespace: 'alpha',
            terminationGracePeriodSeconds: 30,
          }),
          doc([container('app', { livenessProbe: {} })], {
            documentIndex: 0,
            namespace: 'beta',
            terminationGracePeriodSeconds: 60,
          }),
          doc([container('app', { livenessProbe: {} })], {
            documentIndex: 1,
            terminationGracePeriodSeconds: 40,
          }),
        ],
        { path: 'templates/multi-after.yaml' },
      ),
    });

    expect(result.findings).toEqual([
      {
        code: 'probe-termination-grace-reduced',
        workload: { kind: 'Deployment', name: 'api' },
        container: 'app',
        probeKind: 'livenessProbe',
        beforeSource: { templatePath: 'templates/multi.yaml', documentIndex: 2 },
        afterSource: { templatePath: 'templates/multi-after.yaml', documentIndex: 1 },
        beforeEffectiveSeconds: '60',
        afterEffectiveSeconds: '40',
        effectiveDeltaSeconds: '-20',
        beforeValueSource: 'pod',
        afterValueSource: 'pod',
        responsibleField: 'pod.terminationGracePeriodSeconds',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'probe-termination-grace-reduced',
        workload: { kind: 'Deployment', name: 'api', namespace: 'alpha' },
        container: 'app',
        probeKind: 'livenessProbe',
        beforeSource: { templatePath: 'templates/multi.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/multi-after.yaml', documentIndex: 2 },
        beforeEffectiveSeconds: '60',
        afterEffectiveSeconds: '30',
        effectiveDeltaSeconds: '-30',
        beforeValueSource: 'pod',
        afterValueSource: 'pod',
        responsibleField: 'pod.terminationGracePeriodSeconds',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps missing pod defaults unresolved unless supplied by the caller', () => {
    const input = {
      before: render([doc([container('app', { livenessProbe: {} })])]),
      after: render([
        doc([container('app', { livenessProbe: { terminationGracePeriodSeconds: 10 } })]),
      ]),
    };

    const unresolved = compareHelmProbeGraceOverrides(input);
    expect(unresolved.findings).toEqual([]);
    const unresolvedObs = unresolved.observations.find((o) => o.probeKind === 'livenessProbe');
    expect(unresolvedObs).toMatchObject({
      comparison: 'unresolved-default',
      before: {
        status: 'unresolved-default',
        missingDefaults: ['terminationGracePeriodSeconds'],
      },
      after: {
        status: 'resolved',
        source: 'probe',
        effectiveSeconds: '10',
      },
    });

    const resolved = compareHelmProbeGraceOverrides({
      ...input,
      defaultTerminationGracePeriodSeconds: 30,
    });
    expect(resolved.findings).toEqual([
      {
        code: 'probe-termination-grace-reduced',
        workload: { kind: 'Deployment', name: 'api' },
        container: 'app',
        probeKind: 'livenessProbe',
        beforeSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        beforeEffectiveSeconds: '30',
        afterEffectiveSeconds: '10',
        effectiveDeltaSeconds: '-20',
        beforeValueSource: 'default',
        afterValueSource: 'probe',
        responsibleField: 'probe.terminationGracePeriodSeconds',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('excludes readinessProbe changes from observations and findings', () => {
    const result = compareHelmProbeGraceOverrides({
      before: render([
        doc(
          [
            container('app', {
              readinessProbe: { terminationGracePeriodSeconds: 60 },
            }),
          ],
          { terminationGracePeriodSeconds: 30 },
        ),
      ]),
      after: render([
        doc(
          [
            container('app', {
              readinessProbe: { terminationGracePeriodSeconds: 1 },
            }),
          ],
          { terminationGracePeriodSeconds: 30 },
        ),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.observations.every((o) => o.comparison === 'absent')).toBe(true);
    expect(result.observations.map((o) => o.probeKind)).toEqual(['livenessProbe', 'startupProbe']);
  });

  it('handles probe-added and probe-removed without emitting reduction findings', () => {
    const result = compareHelmProbeGraceOverrides({
      before: render([
        doc([container('app', { livenessProbe: { terminationGracePeriodSeconds: 60 } })], {
          terminationGracePeriodSeconds: 30,
        }),
      ]),
      after: render([
        doc([container('app', { startupProbe: { terminationGracePeriodSeconds: 10 } })], {
          terminationGracePeriodSeconds: 30,
        }),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.observations.map((o) => [o.probeKind, o.comparison])).toEqual([
      ['livenessProbe', 'probe-removed'],
      ['startupProbe', 'probe-added'],
    ]);
  });

  it('reports malformed probe and pod grace period fields without emitting findings', () => {
    const result = compareHelmProbeGraceOverrides({
      before: render([
        doc([container('app', { livenessProbe: { terminationGracePeriodSeconds: -1 } })], {
          terminationGracePeriodSeconds: 30,
        }),
        doc([container('worker', { startupProbe: {} })], {
          documentIndex: 1,
          name: 'jobs',
          terminationGracePeriodSeconds: '30s',
        }),
      ]),
      after: render([
        doc([container('app', { livenessProbe: { terminationGracePeriodSeconds: 10 } })], {
          terminationGracePeriodSeconds: 30,
        }),
        doc([container('worker', { startupProbe: {} })], {
          documentIndex: 1,
          name: 'jobs',
          terminationGracePeriodSeconds: 10,
        }),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(
      result.observations.find((o) => o.workload.name === 'api' && o.probeKind === 'livenessProbe'),
    ).toMatchObject({
      comparison: 'malformed',
      before: {
        status: 'malformed',
        malformedFields: ['probe.terminationGracePeriodSeconds'],
      },
    });
    expect(
      result.observations.find((o) => o.workload.name === 'jobs' && o.probeKind === 'startupProbe'),
    ).toMatchObject({
      comparison: 'malformed',
      before: {
        status: 'malformed',
        malformedFields: ['pod.terminationGracePeriodSeconds'],
      },
    });
  });

  it('returns render-unavailable diagnostic for incomplete or failed renders', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = compareHelmProbeGraceOverrides({
        before: render(
          [
            doc([container('app', { livenessProbe: { terminationGracePeriodSeconds: 60 } })], {
              terminationGracePeriodSeconds: 60,
            }),
          ],
          { completeness },
        ),
        after: render([
          doc([container('app', { livenessProbe: { terminationGracePeriodSeconds: 5 } })], {
            terminationGracePeriodSeconds: 5,
          }),
        ]),
      });

      expect(result).toEqual({
        observations: [],
        findings: [],
        diagnostics: [
          {
            code: 'render-unavailable',
            beforeCompleteness: completeness,
            afterCompleteness: 'complete',
            evidenceLevel: 'static_tool',
          },
        ],
        evidenceCeiling: 'static_tool',
      });
    }
  });

  it('rejects duplicate identities, invalid paths, and invalid caller defaults', () => {
    expect(() =>
      compareHelmProbeGraceOverrides({
        before: render([doc([container('app')]), doc([container('app')], { documentIndex: 1 })]),
        after: render([doc([container('app')])]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmProbeGraceOverrides({
        before: render([doc([container('app')])], { path: '../escape.yaml' }),
        after: render([doc([container('app')])]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmProbeGraceOverrides({
        before: render([doc([container('app')])]),
        after: render([doc([container('app')])]),
        defaultTerminationGracePeriodSeconds: -5,
      }),
    ).toThrow('invalid normalized input');
  });
});

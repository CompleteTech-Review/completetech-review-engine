import { describe, expect, it } from 'vitest';
import { projectHelmProbeSuccessThresholds } from '../src/helm-probe-success-threshold.js';
import type {
  HelmProbeTimingContainer,
  HelmProbeTimingDocument,
  HelmProbeTimingRender,
} from '../src/helm-probe-timing-budget.js';

const path = 'templates/api.yaml';
const workload = { kind: 'Deployment', name: 'api' };
const document = (
  containers: readonly HelmProbeTimingContainer[],
  documentIndex = 4,
  namespace?: string,
): HelmProbeTimingDocument => ({
  documentIndex,
  workload: { ...workload, ...(namespace === undefined ? {} : { namespace }), containers },
});

const render = (...containers: HelmProbeTimingContainer[]): HelmProbeTimingRender => ({
  completeness: 'complete',
  templates: [{ path, documents: [document(containers)] }],
});

describe('Helm probe success thresholds', () => {
  it('reports the two exact-one violations independently and accepts multiple readiness successes', () => {
    const result = projectHelmProbeSuccessThresholds(
      render({
        name: 'app',
        startupProbe: { successThreshold: 3, failureThreshold: 1 },
        livenessProbe: { successThreshold: 2 },
        readinessProbe: { successThreshold: 5, periodSeconds: 20 },
      }),
    );
    const location = {
      templatePath: path,
      documentIndex: 4,
      workload,
      container: 'app',
      evidenceLevel: 'static_tool',
    };
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.observations).toEqual([
      { ...location, probeKind: 'startup', status: 'violation', successThreshold: 3 },
      { ...location, probeKind: 'liveness', status: 'violation', successThreshold: 2 },
      { ...location, probeKind: 'readiness', status: 'valid', successThreshold: 5 },
    ]);
    expect(result.findings).toEqual([
      {
        ...location,
        probeKind: 'startup',
        code: 'invalid-probe-success-threshold',
        successThreshold: 3,
        required: 1,
      },
      {
        ...location,
        probeKind: 'liveness',
        code: 'invalid-probe-success-threshold',
        successThreshold: 2,
        required: 1,
      },
    ]);
  });

  it('defaults only omitted fields on present probes and keeps explicit one distinct', () => {
    const result = projectHelmProbeSuccessThresholds(
      render(
        { name: 'none' },
        {
          name: 'defaults',
          startupProbe: {},
          livenessProbe: { failureThreshold: 5 },
          readinessProbe: {},
        },
        {
          name: 'explicit',
          startupProbe: { successThreshold: 1 },
          livenessProbe: { successThreshold: 1 },
        },
      ),
    );
    expect(result.findings).toEqual([]);
    expect(
      result.observations.map((o) => [o.container, o.probeKind, o.status, o.successThreshold]),
    ).toEqual([
      ['defaults', 'startup', 'defaulted', 1],
      ['defaults', 'liveness', 'defaulted', 1],
      ['defaults', 'readiness', 'defaulted', 1],
      ['explicit', 'startup', 'valid', 1],
      ['explicit', 'liveness', 'valid', 1],
    ]);
  });

  it.each([0, -1, Number.MAX_SAFE_INTEGER])(
    'reports the known violating integer %s without coercion',
    (successThreshold) => {
      const result = projectHelmProbeSuccessThresholds(
        render({ name: 'app', startupProbe: { successThreshold } }),
      );
      expect(result.findings).toMatchObject([{ probeKind: 'startup', successThreshold }]);
    },
  );

  it.each(
    [null, true, '2', 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, ['2'], { value: 2 }].map(
      (value) => ({ value }),
    ),
  )('withholds findings for malformed thresholds (case %$)', ({ value: successThreshold }) => {
    const result = projectHelmProbeSuccessThresholds(
      render({
        name: 'app',
        livenessProbe: { successThreshold },
        readinessProbe: { successThreshold: 0 },
      }),
    );
    expect(result.findings).toEqual([]);
    expect(result.observations).toMatchObject([
      { probeKind: 'liveness', status: 'malformed' },
      { probeKind: 'readiness', status: 'malformed' },
    ]);
    for (const observation of result.observations)
      expect(observation).not.toHaveProperty('successThreshold');
  });

  it('keeps unresolved values and malformed probes separate from independent findings without copying raw input', () => {
    const result = projectHelmProbeSuccessThresholds(
      render(
        { name: 'a', startupProbe: null, livenessProbe: [], readinessProbe: 'raw' },
        {
          name: 'b',
          startupProbe: { successThreshold: '{{ .Values.raw }}' },
          livenessProbe: { successThreshold: undefined },
        },
        { name: 'c', startupProbe: { successThreshold: 4, exec: { command: ['raw'] } } },
      ),
    );
    expect(result.observations.map((o) => o.status)).toEqual([
      'malformed',
      'malformed',
      'malformed',
      'unresolved',
      'unresolved',
      'violation',
    ]);
    expect(result.findings).toMatchObject([
      { container: 'c', probeKind: 'startup', successThreshold: 4 },
    ]);
    expect(JSON.stringify(result)).not.toContain('raw');
  });

  it('does not evaluate threshold accessors or accept non-record probe objects as defaults', () => {
    const result = projectHelmProbeSuccessThresholds(
      render({
        name: 'app',
        startupProbe: {
          get successThreshold() {
            throw new Error('unexpected access');
          },
        },
        livenessProbe: new Date(0),
      }),
    );
    expect(result.observations).toMatchObject([
      { probeKind: 'startup', status: 'unresolved' },
      { probeKind: 'liveness', status: 'malformed' },
    ]);
    expect(result.findings).toEqual([]);
  });

  it('isolates containers and namespaces and is stable under template, document and container reordering', () => {
    const containers = [
      { name: 'sidecar', livenessProbe: { successThreshold: 3 } },
      { name: 'app', startupProbe: { successThreshold: 1 } },
    ];
    const alpha = document([{ name: 'app', startupProbe: { successThreshold: 2 } }], 5, 'alpha');
    const other = { path: 'templates/other.yaml', documents: [document(containers)] };
    const first = projectHelmProbeSuccessThresholds({
      completeness: 'complete',
      templates: [other, { path, documents: [alpha, document(containers, 2, 'beta')] }],
    });
    expect(first.findings).toMatchObject([
      {
        templatePath: path,
        documentIndex: 2,
        workload: { ...workload, namespace: 'beta' },
        container: 'sidecar',
        probeKind: 'liveness',
      },
      {
        templatePath: path,
        documentIndex: 5,
        workload: { ...workload, namespace: 'alpha' },
        container: 'app',
        probeKind: 'startup',
      },
      {
        templatePath: other.path,
        documentIndex: 4,
        workload,
        container: 'sidecar',
        probeKind: 'liveness',
      },
    ]);
    expect(first).toEqual(
      projectHelmProbeSuccessThresholds({
        completeness: 'complete',
        templates: [
          { path, documents: [document(containers.toReversed(), 2, 'beta'), alpha] },
          other,
        ],
      }),
    );
  });

  it.each(['failed', 'incomplete'] as const)(
    'withholds all conclusions on a %s render',
    (completeness) => {
      expect(
        projectHelmProbeSuccessThresholds({
          ...render({ name: 'app', livenessProbe: { successThreshold: 2 } }),
          completeness,
        }),
      ).toEqual({
        observations: [],
        findings: [],
        evidenceCeiling: 'static_tool',
        diagnostics: [{ code: 'render-unavailable', completeness, evidenceLevel: 'static_tool' }],
      });
    },
  );

  it('rejects ambiguous identities, invalid coordinates and oversized envelopes', () => {
    const app = { name: 'app' };
    const many = Array.from({ length: 10_000 }, (_, i) => ({ name: 'c' + i }));
    const invalid: HelmProbeTimingRender[] = [
      render(app, app),
      render({ name: 'a'.repeat(257) }),
      { completeness: 'complete', templates: Array(10_001).fill({ path, documents: [] }) },
      ...[
        { path: '../api.yaml', documents: [] },
        { path: 'a'.repeat(513), documents: [] },
        { path, documents: [document([], -1)] },
        { path, documents: [document([], 1.5)] },
        { path, documents: [document([], 0, 'bad namespace')] },
        { path, documents: [document([]), document([])] },
        { path, documents: [document([app]), document([app], 5)] },
        { path, documents: Array.from({ length: 10_001 }, (_, i) => document([], i)) },
        { path, documents: [document(many), document([app], 5)] },
      ].map((template) => ({ completeness: 'complete' as const, templates: [template] })),
    ];
    for (const input of invalid) {
      expect(() => projectHelmProbeSuccessThresholds(input)).toThrow('invalid normalized input');
    }
  });
});

import { describe, expect, it } from 'vitest';
import {
  HELM_POD_STARTUP_HANDLER_FIT_LIMIT,
  compareHelmPodStartupHandlerFit,
  type HelmPodStartupObservationInput,
  type HelmPodStartupRenderInput,
} from '../src/helm-pod-startup-handler-fit.js';

const CHART = { name: 'demo', version: '1.0.0' } as const;

type DocSpec = {
  readonly path: string;
  readonly documentIndex: number;
  readonly apiVersion?: string;
  readonly kind?: string;
  readonly name: string;
  readonly namespace?: string;
};

function makeRender(
  renderRevision: string,
  docs: readonly DocSpec[],
  observations: readonly HelmPodStartupObservationInput[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
): HelmPodStartupRenderInput {
  const byPath = new Map<string, DocSpec[]>();
  for (const doc of docs) {
    const list = byPath.get(doc.path) ?? [];
    list.push(doc);
    byPath.set(doc.path, list);
  }
  const templates = [...byPath.entries()].map(([path, items]) => ({
    path,
    documents: items.map((item) => ({
      documentIndex: item.documentIndex,
      apiVersion: item.apiVersion ?? 'apps/v1',
      kind: item.kind ?? 'Deployment',
      name: item.name,
      ...(item.namespace === undefined ? {} : { namespace: item.namespace }),
    })),
  }));
  return {
    inventory: {
      chart: CHART,
      renderRevision,
      completeness,
      templates,
      validation: {
        chart: CHART,
        renderRevision,
        report: [],
      },
    },
    observations,
  };
}

describe('compareHelmPodStartupHandlerFit', () => {
  it('reports a definite shortfall when an earlier first probe moves final completion before min startup', () => {
    const doc: DocSpec = {
      path: 'templates/api.yaml',
      documentIndex: 0,
      name: 'api',
      namespace: 'prod',
    };
    const before = makeRender(
      'r1',
      [doc],
      [
        {
          templatePath: doc.path,
          documentIndex: 0,
          container: 'app',
          startupProbe: {
            initialDelaySeconds: 20,
            periodSeconds: 5,
            failureThreshold: 4,
            timeoutSeconds: 2,
          },
          minStartupDurationSeconds: 35,
        },
      ],
    );
    // after: D=5, P=5, F=4, T=2 -> first=5, start=20, completion=22 < 35 (shortfall 13)
    const after = makeRender(
      'r2',
      [doc],
      [
        {
          templatePath: doc.path,
          documentIndex: 0,
          container: 'app',
          startupProbe: {
            initialDelaySeconds: 5,
            periodSeconds: 5,
            failureThreshold: 4,
            timeoutSeconds: 2,
          },
          minStartupDurationSeconds: 35,
        },
      ],
    );

    const result = compareHelmPodStartupHandlerFit({ before, after });
    expect(result.status).toBe('complete');
    expect(result.scheduleModel).toBe('explicit-periodic-timeout-bounded');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      workload: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api', namespace: 'prod' },
      container: 'app',
      comparison: 'new-shortfall',
      modelOnly: true,
      evidenceLevel: 'static_tool',
      before: {
        status: 'boundary-start',
        firstProbeStartSeconds: '20',
        finalFailureStartSeconds: '35',
        finalFailureCompletionSeconds: '37',
        minStartupDurationSeconds: '35',
      },
      after: {
        status: 'shortfall',
        firstProbeStartSeconds: '5',
        finalFailureStartSeconds: '20',
        finalFailureCompletionSeconds: '22',
        minStartupDurationSeconds: '35',
        shortfallSeconds: '13',
      },
    });
    expect(result.findings).toEqual([
      {
        code: 'startup-probe-window-shortfall',
        workload: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api', namespace: 'prod' },
        container: 'app',
        beforeSource: { templatePath: 'templates/api.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/api.yaml', documentIndex: 0 },
        beforeStatus: 'boundary-start',
        beforeFinalFailureStartSeconds: '35',
        beforeFinalFailureCompletionSeconds: '37',
        afterFirstProbeStartSeconds: '5',
        afterFinalFailureStartSeconds: '20',
        afterFinalFailureCompletionSeconds: '22',
        minStartupDurationSeconds: '35',
        shortfallSeconds: '13',
        scheduleModel: 'explicit-periodic-timeout-bounded',
        modelOnly: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('detects failureThreshold reductions and reports resolved shortfalls when threshold increases', () => {
    const doc: DocSpec = { path: 'templates/app.yaml', documentIndex: 0, name: 'app' };
    // Reduced: D=0, P=10, T=2; F: 5 (start=40, end=42) -> 3 (start=20, end=22) against M=30
    const reduced = compareHelmPodStartupHandlerFit({
      before: makeRender(
        'r1',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'web',
            startupProbe: {
              initialDelaySeconds: 0,
              periodSeconds: 10,
              failureThreshold: 5,
              timeoutSeconds: 2,
            },
            minStartupDurationSeconds: 30,
          },
        ],
      ),
      after: makeRender(
        'r2',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'web',
            startupProbe: {
              initialDelaySeconds: 0,
              periodSeconds: 10,
              failureThreshold: 3,
              timeoutSeconds: 2,
            },
            minStartupDurationSeconds: 30,
          },
        ],
      ),
    });
    expect(reduced.findings).toHaveLength(1);
    expect(reduced.findings[0]?.shortfallSeconds).toBe('8');
    expect(reduced.observations[0]?.comparison).toBe('new-shortfall');

    // Resolved: F: 3 (end=22) -> 5 (start=40, end=42) against M=30
    const resolved = compareHelmPodStartupHandlerFit({
      before: makeRender(
        'r1',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'web',
            startupProbe: {
              initialDelaySeconds: 0,
              periodSeconds: 10,
              failureThreshold: 3,
              timeoutSeconds: 2,
            },
            minStartupDurationSeconds: 30,
          },
        ],
      ),
      after: makeRender(
        'r2',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'web',
            startupProbe: {
              initialDelaySeconds: 0,
              periodSeconds: 10,
              failureThreshold: 5,
              timeoutSeconds: 2,
            },
            minStartupDurationSeconds: 30,
          },
        ],
      ),
    });
    expect(resolved.findings).toEqual([]);
    expect(resolved.observations[0]?.comparison).toBe('resolved-shortfall');
  });

  it('distinguishes failure start from timeout completion at exact boundaries', () => {
    const doc: DocSpec = { path: 'templates/b.yaml', documentIndex: 0, name: 'svc' };
    // D=10, P=10, F=3, T=5 -> first=10, finalFailureStart=30, finalFailureCompletion=35
    const probe = {
      initialDelaySeconds: 10,
      periodSeconds: 10,
      failureThreshold: 3,
      timeoutSeconds: 5,
    };

    const runWithMin = (afterMin: number) =>
      compareHelmPodStartupHandlerFit({
        before: makeRender(
          'r1',
          [doc],
          [
            {
              templatePath: doc.path,
              documentIndex: 0,
              container: 'main',
              startupProbe: probe,
              minStartupDurationSeconds: 25,
            },
          ],
        ),
        after: makeRender(
          'r2',
          [doc],
          [
            {
              templatePath: doc.path,
              documentIndex: 0,
              container: 'main',
              startupProbe: probe,
              minStartupDurationSeconds: afterMin,
            },
          ],
        ),
      });

    // Exact start boundary: M === 30 === finalFailureStart (completion 35 > 30)
    const atStart = runWithMin(30);
    expect(atStart.observations[0]?.after.status).toBe('boundary-start');
    expect(atStart.observations[0]?.comparison).toBe('fits');
    expect(atStart.findings).toEqual([]);

    // Overlap: finalFailureStart (30) < M (32) < finalFailureCompletion (35)
    const overlap = runWithMin(32);
    expect(overlap.observations[0]?.after.status).toBe('overlap');
    expect(overlap.observations[0]?.comparison).toBe('inconclusive');
    expect(overlap.findings).toEqual([]);

    // Exact completion boundary: M === 35 === finalFailureCompletion
    const atCompletion = runWithMin(35);
    expect(atCompletion.observations[0]?.after.status).toBe('boundary-completion');
    expect(atCompletion.observations[0]?.comparison).toBe('fits');
    expect(atCompletion.findings).toEqual([]);

    // One second past completion: M === 36 > finalFailureCompletion (35) -> definite shortfall of 1s
    const pastCompletion = runWithMin(36);
    expect(pastCompletion.observations[0]?.after.status).toBe('shortfall');
    expect(pastCompletion.observations[0]?.after.shortfallSeconds).toBe('1');
    expect(pastCompletion.findings).toHaveLength(1);
    expect(pastCompletion.findings[0]?.shortfallSeconds).toBe('1');
  });

  it('evaluates two containers in the same workload with different startup requirements', () => {
    const doc: DocSpec = { path: 'templates/multi.yaml', documentIndex: 0, name: 'multi' };
    const sharedProbe = {
      initialDelaySeconds: 5,
      periodSeconds: 5,
      failureThreshold: 4,
      timeoutSeconds: 2,
    }; // first=5, start=20, completion=22
    const result = compareHelmPodStartupHandlerFit({
      before: makeRender(
        'r1',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'app',
            startupProbe: { ...sharedProbe, failureThreshold: 10 }, // start=50, completion=52
            minStartupDurationSeconds: 40,
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'sidecar',
            startupProbe: sharedProbe,
            minStartupDurationSeconds: 10,
          },
        ],
      ),
      after: makeRender(
        'r2',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'sidecar',
            startupProbe: sharedProbe,
            minStartupDurationSeconds: 10,
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'app',
            startupProbe: sharedProbe,
            minStartupDurationSeconds: 40,
          },
        ],
      ),
    });

    expect(result.observations.map((o) => [o.container, o.comparison])).toEqual([
      ['app', 'new-shortfall'],
      ['sidecar', 'fits'],
    ]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.container).toBe('app');
    expect(result.findings[0]?.shortfallSeconds).toBe('18');
  });

  it('matches containers by stable workload identity across moved templates and isolates namespaces', () => {
    const before = makeRender(
      'r1',
      [
        { path: 'templates/old.yaml', documentIndex: 0, name: 'api', namespace: 'ns-a' },
        { path: 'templates/old.yaml', documentIndex: 1, name: 'api', namespace: 'ns-b' },
      ],
      [
        {
          templatePath: 'templates/old.yaml',
          documentIndex: 0,
          container: 'app',
          startupProbe: {
            initialDelaySeconds: 10,
            periodSeconds: 10,
            failureThreshold: 5,
            timeoutSeconds: 1,
          },
          minStartupDurationSeconds: 30,
        },
        {
          templatePath: 'templates/old.yaml',
          documentIndex: 1,
          container: 'app',
          startupProbe: {
            initialDelaySeconds: 10,
            periodSeconds: 10,
            failureThreshold: 5,
            timeoutSeconds: 1,
          },
          minStartupDurationSeconds: 30,
        },
      ],
    );
    const after = makeRender(
      'r2',
      [
        { path: 'templates/new.yaml', documentIndex: 2, name: 'api', namespace: 'ns-a' },
        { path: 'templates/new.yaml', documentIndex: 3, name: 'api', namespace: 'ns-b' },
      ],
      [
        {
          templatePath: 'templates/new.yaml',
          documentIndex: 2,
          container: 'app',
          startupProbe: {
            initialDelaySeconds: 0,
            periodSeconds: 5,
            failureThreshold: 2,
            timeoutSeconds: 1,
          }, // completion = 6 < 30
          minStartupDurationSeconds: 30,
        },
        {
          templatePath: 'templates/new.yaml',
          documentIndex: 3,
          container: 'app',
          startupProbe: {
            initialDelaySeconds: 10,
            periodSeconds: 10,
            failureThreshold: 5,
            timeoutSeconds: 1,
          }, // start=50 > 30
          minStartupDurationSeconds: 30,
        },
      ],
    );

    const result = compareHelmPodStartupHandlerFit({ before, after });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.workload.namespace).toBe('ns-a');
    expect(result.findings[0]?.beforeSource).toEqual({
      templatePath: 'templates/old.yaml',
      documentIndex: 0,
    });
    expect(result.findings[0]?.afterSource).toEqual({
      templatePath: 'templates/new.yaml',
      documentIndex: 2,
    });
  });

  it('handles absent probes without reporting shortfalls', () => {
    const doc: DocSpec = { path: 'templates/absent.yaml', documentIndex: 0, name: 'worker' };
    const result = compareHelmPodStartupHandlerFit({
      before: makeRender(
        'r1',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'stays-absent',
            minStartupDurationSeconds: 30,
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'removed',
            startupProbe: {
              initialDelaySeconds: 0,
              periodSeconds: 10,
              failureThreshold: 5,
              timeoutSeconds: 1,
            },
            minStartupDurationSeconds: 30,
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'added',
            minStartupDurationSeconds: 30,
          },
        ],
      ),
      after: makeRender(
        'r2',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'stays-absent',
            minStartupDurationSeconds: 30,
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'removed',
            minStartupDurationSeconds: 30,
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'added',
            startupProbe: {
              initialDelaySeconds: 0,
              periodSeconds: 5,
              failureThreshold: 2,
              timeoutSeconds: 1,
            },
            minStartupDurationSeconds: 30,
          },
        ],
      ),
    });

    expect(result.findings).toEqual([]);
    expect(result.observations.map((o) => [o.container, o.comparison])).toEqual([
      ['added', 'probe-added'],
      ['removed', 'probe-removed'],
      ['stays-absent', 'absent'],
    ]);
  });

  it('never assumes Kubernetes probe defaults and reports inconclusive for missing or malformed fields', () => {
    const doc: DocSpec = { path: 'templates/defaults.yaml', documentIndex: 0, name: 'api' };
    const result = compareHelmPodStartupHandlerFit({
      before: makeRender(
        'r1',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'missing-timeout',
            startupProbe: { initialDelaySeconds: 0, periodSeconds: 5, failureThreshold: 2 },
            minStartupDurationSeconds: 30,
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'missing-min',
            startupProbe: {
              initialDelaySeconds: 0,
              periodSeconds: 5,
              failureThreshold: 2,
              timeoutSeconds: 1,
            },
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'malformed',
            startupProbe: {
              initialDelaySeconds: -1,
              periodSeconds: 0,
              failureThreshold: 2,
              timeoutSeconds: 1,
            },
            minStartupDurationSeconds: 30,
          },
        ],
      ),
      after: makeRender(
        'r2',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'missing-timeout',
            startupProbe: { initialDelaySeconds: 0, periodSeconds: 5, failureThreshold: 2 },
            minStartupDurationSeconds: 30,
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'missing-min',
            startupProbe: {
              initialDelaySeconds: 0,
              periodSeconds: 5,
              failureThreshold: 2,
              timeoutSeconds: 1,
            },
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'malformed',
            startupProbe: {
              initialDelaySeconds: -1,
              periodSeconds: 0,
              failureThreshold: 2,
              timeoutSeconds: 1,
            },
            minStartupDurationSeconds: 30,
          },
        ],
      ),
    });

    expect(result.findings).toEqual([]);
    const byName = new Map(result.observations.map((o) => [o.container, o]));
    expect(byName.get('missing-timeout')?.after.status).toBe('unresolved-default');
    expect(byName.get('missing-timeout')?.after.missingDefaults).toEqual(['timeoutSeconds']);
    expect(byName.get('missing-min')?.after.status).toBe('missing-requirement');
    expect(byName.get('malformed')?.after.status).toBe('malformed');
    expect(byName.get('malformed')?.after.malformedFields).toEqual([
      'initialDelaySeconds',
      'periodSeconds',
    ]);
  });

  it('returns inconclusive with render-unavailable diagnostics for incomplete or failed renders', () => {
    const doc: DocSpec = { path: 'templates/a.yaml', documentIndex: 0, name: 'api' };
    const result = compareHelmPodStartupHandlerFit({
      before: makeRender('r1', [doc], [], 'incomplete'),
      after: makeRender('r2', [doc], [], 'failed'),
    });

    expect(result).toEqual({
      status: 'inconclusive',
      scheduleModel: 'explicit-periodic-timeout-bounded',
      observations: [],
      findings: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          side: 'before',
          completeness: 'incomplete',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'render-unavailable',
          side: 'after',
          completeness: 'failed',
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });
  });

  it('does not re-report pre-existing shortfalls and computes exact BigInt timing', () => {
    const doc: DocSpec = { path: 'templates/big.yaml', documentIndex: 0, name: 'big' };
    const huge = Number.MAX_SAFE_INTEGER;
    const probe = {
      initialDelaySeconds: 0,
      periodSeconds: huge,
      failureThreshold: 3,
      timeoutSeconds: 1,
    };
    const res = compareHelmPodStartupHandlerFit({
      before: makeRender(
        'r1',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'big',
            startupProbe: probe,
            minStartupDurationSeconds: 10,
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'pre-short',
            startupProbe: {
              initialDelaySeconds: 0,
              periodSeconds: 5,
              failureThreshold: 2,
              timeoutSeconds: 1,
            },
            minStartupDurationSeconds: 20,
          },
        ],
      ),
      after: makeRender(
        'r2',
        [doc],
        [
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'big',
            startupProbe: probe,
            minStartupDurationSeconds: 10,
          },
          {
            templatePath: doc.path,
            documentIndex: 0,
            container: 'pre-short',
            startupProbe: {
              initialDelaySeconds: 0,
              periodSeconds: 5,
              failureThreshold: 2,
              timeoutSeconds: 1,
            },
            minStartupDurationSeconds: 20,
          },
        ],
      ),
    });

    expect(res.findings).toEqual([]);
    const byName = new Map(res.observations.map((o) => [o.container, o]));
    // 0 + (3 - 1) * MAX_SAFE_INTEGER = 18014398509481982
    expect(byName.get('big')?.after.finalFailureStartSeconds).toBe((2n * BigInt(huge)).toString());
    expect(byName.get('big')?.after.finalFailureCompletionSeconds).toBe(
      (2n * BigInt(huge) + 1n).toString(),
    );
    expect(byName.get('pre-short')?.comparison).toBe('shortfall-persists');
  });

  it('emits ambiguous-workload diagnostics and suppresses comparison for duplicated workload identities', () => {
    const obs: HelmPodStartupObservationInput = {
      templatePath: 'templates/a.yaml',
      documentIndex: 0,
      container: 'app',
      startupProbe: {
        initialDelaySeconds: 0,
        periodSeconds: 5,
        failureThreshold: 2,
        timeoutSeconds: 1,
      },
      minStartupDurationSeconds: 30,
    };
    const result = compareHelmPodStartupHandlerFit({
      before: makeRender(
        'r1',
        [
          { path: 'templates/a.yaml', documentIndex: 0, name: 'dup', namespace: 'prod' },
          { path: 'templates/b.yaml', documentIndex: 0, name: 'dup', namespace: 'prod' },
        ],
        [obs, { ...obs, templatePath: 'templates/b.yaml' }],
      ),
      after: makeRender(
        'r2',
        [{ path: 'templates/a.yaml', documentIndex: 0, name: 'dup', namespace: 'prod' }],
        [obs],
      ),
    });

    expect(result.findings).toEqual([]);
    expect(result.observations).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-workload',
        side: 'before',
        workload: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'dup', namespace: 'prod' },
        locations: [
          { templatePath: 'templates/a.yaml', documentIndex: 0 },
          { templatePath: 'templates/b.yaml', documentIndex: 0 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects unbound observations, duplicates, invalid paths, and oversized observation lists', () => {
    const doc: DocSpec = { path: 'templates/a.yaml', documentIndex: 0, name: 'api' };
    expect(() =>
      compareHelmPodStartupHandlerFit({
        before: makeRender('r1', [doc], []),
        after: makeRender(
          'r2',
          [doc],
          [{ templatePath: 'templates/missing.yaml', documentIndex: 0, container: 'app' }],
        ),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmPodStartupHandlerFit({
        before: makeRender(
          'r1',
          [doc],
          [
            { templatePath: doc.path, documentIndex: 0, container: 'app' },
            { templatePath: doc.path, documentIndex: 0, container: 'app' },
          ],
        ),
        after: makeRender('r2', [doc], []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmPodStartupHandlerFit({
        before: makeRender('r1', [doc], []),
        after: makeRender(
          'r2',
          [doc],
          Array.from({ length: HELM_POD_STARTUP_HANDLER_FIT_LIMIT + 1 }, (_, i) => ({
            templatePath: doc.path,
            documentIndex: 0,
            container: `c${i}`,
          })),
        ),
      }),
    ).toThrow('invalid normalized input');
  });
});

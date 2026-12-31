import { describe, expect, it } from 'vitest';
import {
  compareHelmProbeTimingBudgets,
  type HelmProbeTimingContainer,
  type HelmProbeTimingDocument,
  type HelmProbeTimingRender,
} from '../src/helm-probe-timing-budget.js';

const container = (
  name: string,
  probes: {
    startupProbe?: unknown;
    readinessProbe?: unknown;
    livenessProbe?: unknown;
  } = {},
): HelmProbeTimingContainer => ({
  name,
  ...probes,
});

const doc = (
  containers: readonly HelmProbeTimingContainer[],
  options: {
    documentIndex?: number;
    kind?: string;
    name?: string;
    namespace?: string;
  } = {},
): HelmProbeTimingDocument => ({
  documentIndex: options.documentIndex ?? 0,
  workload: {
    kind: options.kind ?? 'Deployment',
    name: options.name ?? 'api',
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
    containers,
  },
});

const render = (
  documents: readonly HelmProbeTimingDocument[],
  options: {
    path?: string;
    completeness?: HelmProbeTimingRender['completeness'];
  } = {},
): HelmProbeTimingRender => ({
  completeness: options.completeness ?? 'complete',
  templates: [{ path: options.path ?? 'templates/deployment.yaml', documents }],
});

describe('Helm startup probe timing budget comparison', () => {
  it('reports a reduction when only failureThreshold decreases', () => {
    const result = compareHelmProbeTimingBudgets({
      before: render([
        doc([container('app', { startupProbe: { failureThreshold: 6, periodSeconds: 10 } })]),
      ]),
      after: render([
        doc([container('app', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } })]),
      ]),
    });

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'startup-probe-allowance-reduced',
        workload: { kind: 'Deployment', name: 'api' },
        container: 'app',
        beforeSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        beforeAllowanceSeconds: '60',
        afterAllowanceSeconds: '30',
        allowanceDeltaSeconds: '-30',
        nominalAllowanceOnly: true,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.observations[0]).toMatchObject({
      comparison: 'reduced',
      allowanceDeltaSeconds: '-30',
      nominalAllowanceOnly: true,
      evidenceLevel: 'static_tool',
    });
  });

  it('reports a reduction when only periodSeconds decreases', () => {
    const result = compareHelmProbeTimingBudgets({
      before: render([
        doc([container('app', { startupProbe: { failureThreshold: 6, periodSeconds: 10 } })]),
      ]),
      after: render([
        doc([container('app', { startupProbe: { failureThreshold: 6, periodSeconds: 5 } })]),
      ]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      beforeAllowanceSeconds: '60',
      afterAllowanceSeconds: '30',
      allowanceDeltaSeconds: '-30',
      nominalAllowanceOnly: true,
    });
  });

  it('treats equivalent failureThreshold * periodSeconds products as unchanged', () => {
    const result = compareHelmProbeTimingBudgets({
      before: render([
        doc([container('app', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } })]),
      ]),
      after: render([
        doc([container('app', { startupProbe: { failureThreshold: 6, periodSeconds: 5 } })]),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.observations[0]).toMatchObject({
      comparison: 'unchanged',
      allowanceDeltaSeconds: '0',
      before: { allowanceSeconds: '30' },
      after: { allowanceSeconds: '30' },
    });
  });

  it('keeps initialDelaySeconds separate from the startup probe allowance', () => {
    const result = compareHelmProbeTimingBudgets({
      before: render([
        doc([
          container('app', {
            startupProbe: { initialDelaySeconds: 30, failureThreshold: 3, periodSeconds: 10 },
          }),
        ]),
      ]),
      after: render([
        doc([
          container('app', {
            startupProbe: { initialDelaySeconds: 0, failureThreshold: 3, periodSeconds: 10 },
          }),
        ]),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.observations[0]).toMatchObject({
      comparison: 'unchanged',
      allowanceDeltaSeconds: '0',
      before: { initialDelaySeconds: 30, allowanceSeconds: '30' },
      after: { initialDelaySeconds: 0, allowanceSeconds: '30' },
    });
  });

  it('ignores changes limited to readinessProbe or livenessProbe', () => {
    const result = compareHelmProbeTimingBudgets({
      before: render([
        doc([
          container('app', {
            startupProbe: { failureThreshold: 5, periodSeconds: 10 },
            readinessProbe: { failureThreshold: 6, periodSeconds: 10 },
            livenessProbe: { failureThreshold: 6, periodSeconds: 10 },
          }),
        ]),
      ]),
      after: render([
        doc([
          container('app', {
            startupProbe: { failureThreshold: 5, periodSeconds: 10 },
            readinessProbe: { failureThreshold: 1, periodSeconds: 1 },
            livenessProbe: { failureThreshold: 1, periodSeconds: 1 },
          }),
        ]),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.observations[0]).toMatchObject({
      comparison: 'unchanged',
      allowanceDeltaSeconds: '0',
    });
  });

  it('distinguishes absent probes, unresolved defaults and malformed timings', () => {
    const result = compareHelmProbeTimingBudgets({
      before: render([
        doc([
          container('absent'),
          container('missing-default', {
            startupProbe: { periodSeconds: 10, initialDelaySeconds: 5 },
          }),
          container('malformed-zero', { startupProbe: { failureThreshold: 0, periodSeconds: 10 } }),
          container('malformed-type', {
            startupProbe: { failureThreshold: '3', periodSeconds: 10 },
          }),
          container('malformed-delay', {
            startupProbe: { failureThreshold: 3, periodSeconds: 10, initialDelaySeconds: -1 },
          }),
          container('malformed-probe', { startupProbe: 'not-an-object' }),
        ]),
      ]),
      after: render([
        doc([
          container('absent'),
          container('missing-default', { startupProbe: { failureThreshold: 3 } }),
          container('malformed-zero', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } }),
          container('malformed-type', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } }),
          container('malformed-delay', {
            startupProbe: { failureThreshold: 3, periodSeconds: 10, initialDelaySeconds: 0 },
          }),
          container('malformed-probe', {
            startupProbe: { failureThreshold: 3, periodSeconds: 10 },
          }),
        ]),
      ]),
    });

    expect(result.findings).toEqual([]);
    const byContainer = new Map(result.observations.map((obs) => [obs.container, obs]));

    expect(byContainer.get('absent')).toMatchObject({
      comparison: 'absent',
      before: { status: 'absent' },
      after: { status: 'absent' },
    });
    expect(byContainer.get('missing-default')).toMatchObject({
      comparison: 'unresolved-default',
      before: {
        status: 'unresolved-default',
        missingDefaults: ['failureThreshold'],
        initialDelaySeconds: 5,
      },
      after: {
        status: 'unresolved-default',
        missingDefaults: ['periodSeconds'],
      },
    });
    expect(byContainer.get('malformed-zero')).toMatchObject({
      comparison: 'malformed',
      before: { status: 'malformed', malformedFields: ['failureThreshold'] },
      after: { status: 'resolved', allowanceSeconds: '30' },
    });
    expect(byContainer.get('malformed-type')).toMatchObject({
      comparison: 'malformed',
      before: { status: 'malformed', malformedFields: ['failureThreshold'] },
    });
    expect(byContainer.get('malformed-delay')).toMatchObject({
      comparison: 'malformed',
      before: { status: 'malformed', malformedFields: ['initialDelaySeconds'] },
    });
    expect(byContainer.get('malformed-probe')).toMatchObject({
      comparison: 'malformed',
      before: { status: 'malformed', malformedFields: ['probe'] },
    });
  });

  it('tracks probe additions, removals and allowance increases without reduction findings', () => {
    const result = compareHelmProbeTimingBudgets({
      before: render([
        doc([
          container('added'),
          container('removed', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } }),
          container('increased', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } }),
        ]),
      ]),
      after: render([
        doc([
          container('added', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } }),
          container('removed'),
          container('increased', { startupProbe: { failureThreshold: 4, periodSeconds: 10 } }),
        ]),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.observations.map((obs) => [obs.container, obs.comparison])).toEqual([
      ['added', 'probe-added'],
      ['increased', 'increased'],
      ['removed', 'probe-removed'],
    ]);
  });

  it('attributes findings per container when multiple containers share a workload', () => {
    const result = compareHelmProbeTimingBudgets({
      before: render([
        doc([
          container('api', { startupProbe: { failureThreshold: 6, periodSeconds: 10 } }),
          container('sidecar', { startupProbe: { failureThreshold: 4, periodSeconds: 5 } }),
        ]),
      ]),
      after: render([
        doc([
          container('api', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } }),
          container('sidecar', { startupProbe: { failureThreshold: 4, periodSeconds: 5 } }),
        ]),
      ]),
    });

    expect(result.observations).toHaveLength(2);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      workload: { kind: 'Deployment', name: 'api' },
      container: 'api',
      beforeAllowanceSeconds: '60',
      afterAllowanceSeconds: '30',
    });
  });

  it('isolates identically named workloads across namespaces', () => {
    const result = compareHelmProbeTimingBudgets({
      before: render([
        doc([container('app', { startupProbe: { failureThreshold: 6, periodSeconds: 10 } })], {
          documentIndex: 0,
          namespace: 'alpha',
        }),
        doc([container('app', { startupProbe: { failureThreshold: 6, periodSeconds: 10 } })], {
          documentIndex: 1,
          namespace: 'beta',
        }),
        doc([container('app', { startupProbe: { failureThreshold: 6, periodSeconds: 10 } })], {
          documentIndex: 2,
        }),
      ]),
      after: render([
        doc([container('app', { startupProbe: { failureThreshold: 6, periodSeconds: 10 } })], {
          documentIndex: 0,
          namespace: 'alpha',
        }),
        doc([container('app', { startupProbe: { failureThreshold: 2, periodSeconds: 10 } })], {
          documentIndex: 1,
          namespace: 'beta',
        }),
        doc([container('app', { startupProbe: { failureThreshold: 6, periodSeconds: 10 } })], {
          documentIndex: 2,
        }),
      ]),
    });

    expect(result.observations).toHaveLength(3);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      workload: { kind: 'Deployment', name: 'api', namespace: 'beta' },
      container: 'app',
      beforeAllowanceSeconds: '60',
      afterAllowanceSeconds: '20',
    });
  });

  it('compares large products with exact BigInt arithmetic without numeric rounding', () => {
    const result = compareHelmProbeTimingBudgets({
      before: render([
        doc([
          container('app', {
            startupProbe: { failureThreshold: Number.MAX_SAFE_INTEGER, periodSeconds: 100 },
          }),
        ]),
      ]),
      after: render([
        doc([
          container('app', {
            startupProbe: { failureThreshold: Number.MAX_SAFE_INTEGER - 1, periodSeconds: 100 },
          }),
        ]),
      ]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      beforeAllowanceSeconds: '900719925474099100',
      afterAllowanceSeconds: '900719925474099000',
      allowanceDeltaSeconds: '-100',
    });
  });

  it('produces identical output regardless of template, document or container order', () => {
    const beforeA: HelmProbeTimingRender = {
      completeness: 'complete',
      templates: [
        {
          path: 'templates/a.yaml',
          documents: [
            doc(
              [
                container('z', { startupProbe: { failureThreshold: 6, periodSeconds: 10 } }),
                container('a', { startupProbe: { failureThreshold: 5, periodSeconds: 10 } }),
              ],
              { documentIndex: 0, name: 'svc-a' },
            ),
          ],
        },
        {
          path: 'templates/b.yaml',
          documents: [
            doc([container('main', { startupProbe: { failureThreshold: 4, periodSeconds: 10 } })], {
              documentIndex: 0,
              name: 'svc-b',
              namespace: 'ns1',
            }),
          ],
        },
      ],
    };

    const beforeB: HelmProbeTimingRender = {
      completeness: 'complete',
      templates: [
        {
          path: 'templates/b.yaml',
          documents: [
            doc([container('main', { startupProbe: { failureThreshold: 4, periodSeconds: 10 } })], {
              documentIndex: 0,
              name: 'svc-b',
              namespace: 'ns1',
            }),
          ],
        },
        {
          path: 'templates/a.yaml',
          documents: [
            doc(
              [
                container('a', { startupProbe: { failureThreshold: 5, periodSeconds: 10 } }),
                container('z', { startupProbe: { failureThreshold: 6, periodSeconds: 10 } }),
              ],
              { documentIndex: 0, name: 'svc-a' },
            ),
          ],
        },
      ],
    };

    const after: HelmProbeTimingRender = {
      completeness: 'complete',
      templates: [
        {
          path: 'templates/a.yaml',
          documents: [
            doc(
              [
                container('a', { startupProbe: { failureThreshold: 2, periodSeconds: 10 } }),
                container('z', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } }),
              ],
              { documentIndex: 0, name: 'svc-a' },
            ),
          ],
        },
        {
          path: 'templates/b.yaml',
          documents: [
            doc([container('main', { startupProbe: { failureThreshold: 1, periodSeconds: 10 } })], {
              documentIndex: 0,
              name: 'svc-b',
              namespace: 'ns1',
            }),
          ],
        },
      ],
    };

    expect(compareHelmProbeTimingBudgets({ before: beforeA, after })).toEqual(
      compareHelmProbeTimingBudgets({ before: beforeB, after }),
    );
  });

  it('rejects ambiguous workload container identities and duplicate documents', () => {
    const duplicateDoc = render([
      doc([container('app', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } })], {
        documentIndex: 0,
      }),
      doc([container('app', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } })], {
        documentIndex: 0,
      }),
    ]);
    expect(() =>
      compareHelmProbeTimingBudgets({ before: duplicateDoc, after: render([]) }),
    ).toThrow('invalid normalized input');

    const duplicateContainer = render([
      doc([
        container('app', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } }),
        container('app', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } }),
      ]),
    ]);
    expect(() =>
      compareHelmProbeTimingBudgets({ before: duplicateContainer, after: render([]) }),
    ).toThrow('invalid normalized input');

    const duplicateAcrossDocs: HelmProbeTimingRender = {
      completeness: 'complete',
      templates: [
        {
          path: 'templates/a.yaml',
          documents: [
            doc([container('app', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } })], {
              documentIndex: 0,
              namespace: 'ns1',
            }),
          ],
        },
        {
          path: 'templates/b.yaml',
          documents: [
            doc([container('app', { startupProbe: { failureThreshold: 3, periodSeconds: 10 } })], {
              documentIndex: 0,
              namespace: 'ns1',
            }),
          ],
        },
      ],
    };
    expect(() =>
      compareHelmProbeTimingBudgets({ before: duplicateAcrossDocs, after: render([]) }),
    ).toThrow('invalid normalized input');
  });

  it('enforces template, document, container, identifier and path size limits', () => {
    const tooManyTemplates: HelmProbeTimingRender = {
      completeness: 'complete',
      templates: Array.from({ length: 10001 }, (_, idx) => ({
        path: `templates/t-${idx}.yaml`,
        documents: [],
      })),
    };
    expect(() =>
      compareHelmProbeTimingBudgets({ before: tooManyTemplates, after: render([]) }),
    ).toThrow('invalid normalized input');

    const tooManyDocuments = render(
      Array.from({ length: 10001 }, (_, idx) => doc([], { documentIndex: idx, name: `w-${idx}` })),
    );
    expect(() =>
      compareHelmProbeTimingBudgets({ before: tooManyDocuments, after: render([]) }),
    ).toThrow('invalid normalized input');

    const tooManyContainers = render([
      doc(Array.from({ length: 10001 }, (_, idx) => container(`c-${idx}`))),
    ]);
    expect(() =>
      compareHelmProbeTimingBudgets({ before: tooManyContainers, after: render([]) }),
    ).toThrow('invalid normalized input');

    const longIdentifier = render([doc([container('a'.repeat(257))])]);
    expect(() =>
      compareHelmProbeTimingBudgets({ before: longIdentifier, after: render([]) }),
    ).toThrow('invalid normalized input');

    const longPath = render([], { path: `${'a'.repeat(513)}.yaml` });
    expect(() => compareHelmProbeTimingBudgets({ before: longPath, after: render([]) })).toThrow(
      'invalid normalized input',
    );
  });

  it('withholds observations and findings for incomplete or failed renders', () => {
    const complete = render([
      doc([container('app', { startupProbe: { failureThreshold: 6, periodSeconds: 10 } })]),
    ]);
    for (const completeness of ['incomplete', 'failed'] as const) {
      expect(
        compareHelmProbeTimingBudgets({
          before: complete,
          after: render([], { completeness }),
        }),
      ).toEqual({
        observations: [],
        findings: [],
        diagnostics: [
          {
            code: 'render-unavailable',
            beforeCompleteness: 'complete',
            afterCompleteness: completeness,
            evidenceLevel: 'static_tool',
          },
        ],
        evidenceCeiling: 'static_tool',
      });
    }
  });
});

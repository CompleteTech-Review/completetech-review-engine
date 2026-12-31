import { describe, expect, it } from 'vitest';
import {
  compareHelmRolloutDeadlineFit,
  type HelmRolloutDeadlineDocument,
  type HelmRolloutDeadlineRender,
} from '../src/helm-rollout-deadline-fit.js';

const deployment = (
  options: {
    documentIndex?: number;
    kind?: string;
    name?: string;
    namespace?: string;
    progressDeadlineSeconds?: unknown;
    minReadySeconds?: unknown;
  } = {},
): HelmRolloutDeadlineDocument => ({
  documentIndex: options.documentIndex ?? 0,
  resource: {
    kind: options.kind ?? 'Deployment',
    name: options.name ?? 'api',
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
    ...(Object.hasOwn(options, 'progressDeadlineSeconds')
      ? { progressDeadlineSeconds: options.progressDeadlineSeconds }
      : {}),
    ...(Object.hasOwn(options, 'minReadySeconds')
      ? { minReadySeconds: options.minReadySeconds }
      : {}),
  },
});

const render = (
  documents: readonly HelmRolloutDeadlineDocument[],
  options: {
    path?: string;
    completeness?: HelmRolloutDeadlineRender['completeness'];
  } = {},
): HelmRolloutDeadlineRender => ({
  completeness: options.completeness ?? 'complete',
  templates: [{ path: options.path ?? 'templates/deployment.yaml', documents }],
});

describe('Helm Deployment rollout deadline fit comparison', () => {
  it('flags equality when a previously valid explicit pair becomes equal', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: render([
        deployment({ namespace: 'prod', progressDeadlineSeconds: 120, minReadySeconds: 60 }),
      ]),
      after: render([
        deployment({ namespace: 'prod', progressDeadlineSeconds: 60, minReadySeconds: 60 }),
      ]),
    });

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'rollout-deadline-not-above-min-ready',
        deployment: { kind: 'Deployment', name: 'api', namespace: 'prod' },
        affectedRevision: 'after',
        beforeSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        beforeValues: {
          progressDeadlineSeconds: 120,
          minReadySeconds: 60,
          marginSeconds: '60',
        },
        afterValues: {
          progressDeadlineSeconds: 60,
          minReadySeconds: 60,
          marginSeconds: '0',
        },
        evidenceLevel: 'static_tool',
        staticConfigOnly: true,
      },
    ]);
    expect(result.observations[0]).toMatchObject({
      comparison: 'regressed',
      before: {
        status: 'valid',
        progressDeadlineSeconds: 120,
        minReadySeconds: 60,
        marginSeconds: '60',
      },
      after: {
        status: 'invalid',
        progressDeadlineSeconds: 60,
        minReadySeconds: 60,
        marginSeconds: '0',
      },
      evidenceLevel: 'static_tool',
      staticConfigOnly: true,
    });
  });

  it('accepts a one second margin as valid without emitting findings', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: render([deployment({ progressDeadlineSeconds: 120, minReadySeconds: 60 })]),
      after: render([deployment({ progressDeadlineSeconds: 61, minReadySeconds: 60 })]),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.observations[0]).toMatchObject({
      comparison: 'valid',
      before: { status: 'valid', marginSeconds: '60' },
      after: { status: 'valid', marginSeconds: '1' },
    });
  });

  it('flags regression caused by increasing minReadySeconds above progressDeadlineSeconds', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: render([deployment({ progressDeadlineSeconds: 120, minReadySeconds: 30 })]),
      after: render([deployment({ progressDeadlineSeconds: 120, minReadySeconds: 150 })]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'rollout-deadline-not-above-min-ready',
      affectedRevision: 'after',
      beforeValues: { progressDeadlineSeconds: 120, minReadySeconds: 30, marginSeconds: '90' },
      afterValues: { progressDeadlineSeconds: 120, minReadySeconds: 150, marginSeconds: '-30' },
    });
  });

  it('flags regression caused by reducing progressDeadlineSeconds below minReadySeconds', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: render([deployment({ progressDeadlineSeconds: 180, minReadySeconds: 60 })]),
      after: render([deployment({ progressDeadlineSeconds: 45, minReadySeconds: 60 })]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'rollout-deadline-not-above-min-ready',
      affectedRevision: 'after',
      beforeValues: { progressDeadlineSeconds: 180, minReadySeconds: 60, marginSeconds: '120' },
      afterValues: { progressDeadlineSeconds: 45, minReadySeconds: 60, marginSeconds: '-15' },
    });
  });

  it('reports unchanged invalid pairs without emitting a regression finding', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: render([deployment({ progressDeadlineSeconds: 60, minReadySeconds: 60 })]),
      after: render([deployment({ progressDeadlineSeconds: 60, minReadySeconds: 60 })]),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.observations[0]).toMatchObject({
      comparison: 'unchanged-invalid',
      before: { status: 'invalid', marginSeconds: '0' },
      after: { status: 'invalid', marginSeconds: '0' },
    });
  });

  it('reports repaired pairs without emitting a regression finding', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: render([deployment({ progressDeadlineSeconds: 50, minReadySeconds: 60 })]),
      after: render([deployment({ progressDeadlineSeconds: 61, minReadySeconds: 60 })]),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.observations[0]).toMatchObject({
      comparison: 'repaired',
      before: { status: 'invalid', marginSeconds: '-10' },
      after: { status: 'valid', marginSeconds: '1' },
    });
  });

  it('isolates identically named Deployments across namespaces and omitted namespace', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: render([
        deployment({
          documentIndex: 0,
          namespace: 'alpha',
          progressDeadlineSeconds: 120,
          minReadySeconds: 60,
        }),
        deployment({
          documentIndex: 1,
          namespace: 'beta',
          progressDeadlineSeconds: 120,
          minReadySeconds: 60,
        }),
        deployment({
          documentIndex: 2,
          progressDeadlineSeconds: 120,
          minReadySeconds: 60,
        }),
      ]),
      after: render([
        deployment({
          documentIndex: 0,
          namespace: 'alpha',
          progressDeadlineSeconds: 120,
          minReadySeconds: 60,
        }),
        deployment({
          documentIndex: 1,
          namespace: 'beta',
          progressDeadlineSeconds: 60,
          minReadySeconds: 60,
        }),
        deployment({
          documentIndex: 2,
          progressDeadlineSeconds: 120,
          minReadySeconds: 60,
        }),
      ]),
    });

    expect(result.observations).toHaveLength(3);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      deployment: { kind: 'Deployment', name: 'api', namespace: 'beta' },
      affectedRevision: 'after',
      beforeSource: { templatePath: 'templates/deployment.yaml', documentIndex: 1 },
      afterSource: { templatePath: 'templates/deployment.yaml', documentIndex: 1 },
    });
  });

  it('retains template paths and document indices when a Deployment moves across templates', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: {
        completeness: 'complete',
        templates: [
          {
            path: 'templates/old.yaml',
            documents: [
              deployment({
                documentIndex: 2,
                namespace: 'prod',
                progressDeadlineSeconds: 120,
                minReadySeconds: 60,
              }),
            ],
          },
        ],
      },
      after: {
        completeness: 'complete',
        templates: [
          {
            path: 'templates/new.yaml',
            documents: [
              deployment({
                documentIndex: 5,
                namespace: 'prod',
                progressDeadlineSeconds: 60,
                minReadySeconds: 60,
              }),
            ],
          },
        ],
      },
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      beforeSource: { templatePath: 'templates/old.yaml', documentIndex: 2 },
      afterSource: { templatePath: 'templates/new.yaml', documentIndex: 5 },
    });
  });

  it('keeps omitted defaults separate from clean comparisons without assuming Kubernetes defaults', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: render([
        deployment({
          documentIndex: 0,
          name: 'missing-deadline',
          minReadySeconds: 60,
        }),
        deployment({
          documentIndex: 1,
          name: 'missing-min-ready',
          progressDeadlineSeconds: 120,
        }),
        deployment({
          documentIndex: 2,
          name: 'clean',
          progressDeadlineSeconds: 120,
          minReadySeconds: 60,
        }),
      ]),
      after: render([
        deployment({
          documentIndex: 0,
          name: 'missing-deadline',
          progressDeadlineSeconds: 60,
          minReadySeconds: 60,
        }),
        deployment({
          documentIndex: 1,
          name: 'missing-min-ready',
          progressDeadlineSeconds: 60,
          minReadySeconds: 60,
        }),
        deployment({
          documentIndex: 2,
          name: 'clean',
          progressDeadlineSeconds: 120,
          minReadySeconds: 60,
        }),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.observations.map((obs) => [obs.deployment.name, obs.comparison])).toEqual([
      ['clean', 'valid'],
      ['missing-deadline', 'omitted-default'],
      ['missing-min-ready', 'omitted-default'],
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'omitted-default',
        deployment: { kind: 'Deployment', name: 'missing-deadline' },
        beforeOmittedFields: ['progressDeadlineSeconds'],
        afterOmittedFields: [],
        beforeSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'omitted-default',
        deployment: { kind: 'Deployment', name: 'missing-min-ready' },
        beforeOmittedFields: ['minReadySeconds'],
        afterOmittedFields: [],
        beforeSource: { templatePath: 'templates/deployment.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/deployment.yaml', documentIndex: 1 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('separates duplicate identities from clean comparisons and preserves all coordinates', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: {
        completeness: 'complete',
        templates: [
          {
            path: 'templates/a.yaml',
            documents: [
              deployment({
                documentIndex: 0,
                name: 'dup',
                namespace: 'prod',
                progressDeadlineSeconds: 120,
                minReadySeconds: 60,
              }),
              deployment({
                documentIndex: 1,
                name: 'clean',
                namespace: 'prod',
                progressDeadlineSeconds: 120,
                minReadySeconds: 60,
              }),
            ],
          },
          {
            path: 'templates/b.yaml',
            documents: [
              deployment({
                documentIndex: 0,
                name: 'dup',
                namespace: 'prod',
                progressDeadlineSeconds: 120,
                minReadySeconds: 60,
              }),
            ],
          },
        ],
      },
      after: render([
        deployment({
          documentIndex: 0,
          name: 'dup',
          namespace: 'prod',
          progressDeadlineSeconds: 30,
          minReadySeconds: 60,
        }),
        deployment({
          documentIndex: 1,
          name: 'clean',
          namespace: 'prod',
          progressDeadlineSeconds: 60,
          minReadySeconds: 60,
        }),
      ]),
    });

    expect(result.observations.map((obs) => obs.deployment.name)).toEqual(['clean']);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.deployment.name).toBe('clean');
    expect(result.diagnostics).toEqual([
      {
        code: 'duplicate-identity',
        revision: 'before',
        deployment: { kind: 'Deployment', name: 'dup', namespace: 'prod' },
        sources: [
          { templatePath: 'templates/a.yaml', documentIndex: 0 },
          { templatePath: 'templates/b.yaml', documentIndex: 0 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('withholds observations and findings for incomplete or failed renders', () => {
    const complete = render([deployment({ progressDeadlineSeconds: 120, minReadySeconds: 60 })]);
    for (const completeness of ['incomplete', 'failed'] as const) {
      expect(
        compareHelmRolloutDeadlineFit({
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

  it('classifies malformed values without emitting regression findings', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: render([
        deployment({
          documentIndex: 0,
          name: 'bad-deadline',
          progressDeadlineSeconds: 0,
          minReadySeconds: 10,
        }),
        deployment({
          documentIndex: 1,
          name: 'bad-min',
          progressDeadlineSeconds: 120,
          minReadySeconds: -1,
        }),
        deployment({
          documentIndex: 2,
          name: 'bad-type',
          progressDeadlineSeconds: '120',
          minReadySeconds: 60,
        }),
      ]),
      after: render([
        deployment({
          documentIndex: 0,
          name: 'bad-deadline',
          progressDeadlineSeconds: 60,
          minReadySeconds: 60,
        }),
        deployment({
          documentIndex: 1,
          name: 'bad-min',
          progressDeadlineSeconds: 60,
          minReadySeconds: 60,
        }),
        deployment({
          documentIndex: 2,
          name: 'bad-type',
          progressDeadlineSeconds: 60,
          minReadySeconds: 60,
        }),
      ]),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(
      result.observations.map((obs) => [
        obs.deployment.name,
        obs.comparison,
        obs.before.malformedFields,
      ]),
    ).toEqual([
      ['bad-deadline', 'malformed', ['progressDeadlineSeconds']],
      ['bad-min', 'malformed', ['minReadySeconds']],
      ['bad-type', 'malformed', ['progressDeadlineSeconds']],
    ]);
  });

  it('ignores non-Deployment resources and computes large margins with BigInt', () => {
    const result = compareHelmRolloutDeadlineFit({
      before: render([
        deployment({
          documentIndex: 0,
          kind: 'Service',
          name: 'svc',
          progressDeadlineSeconds: 10,
          minReadySeconds: 20,
        }),
        deployment({
          documentIndex: 1,
          name: 'large',
          progressDeadlineSeconds: Number.MAX_SAFE_INTEGER,
          minReadySeconds: 0,
        }),
      ]),
      after: render([
        deployment({
          documentIndex: 0,
          kind: 'Service',
          name: 'svc',
          progressDeadlineSeconds: 5,
          minReadySeconds: 20,
        }),
        deployment({
          documentIndex: 1,
          name: 'large',
          progressDeadlineSeconds: Number.MAX_SAFE_INTEGER,
          minReadySeconds: Number.MAX_SAFE_INTEGER,
        }),
      ]),
    });

    expect(result.observations).toHaveLength(1);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      deployment: { kind: 'Deployment', name: 'large' },
      beforeValues: {
        progressDeadlineSeconds: Number.MAX_SAFE_INTEGER,
        minReadySeconds: 0,
        marginSeconds: String(Number.MAX_SAFE_INTEGER),
      },
      afterValues: {
        progressDeadlineSeconds: Number.MAX_SAFE_INTEGER,
        minReadySeconds: Number.MAX_SAFE_INTEGER,
        marginSeconds: '0',
      },
    });
  });

  it('enforces deterministic ordering regardless of input template or document order', () => {
    const beforeA: HelmRolloutDeadlineRender = {
      completeness: 'complete',
      templates: [
        {
          path: 'templates/a.yaml',
          documents: [
            deployment({
              documentIndex: 0,
              name: 'svc-z',
              namespace: 'ns1',
              progressDeadlineSeconds: 120,
              minReadySeconds: 60,
            }),
          ],
        },
        {
          path: 'templates/b.yaml',
          documents: [
            deployment({
              documentIndex: 0,
              name: 'svc-a',
              progressDeadlineSeconds: 120,
              minReadySeconds: 60,
            }),
          ],
        },
      ],
    };

    const beforeB: HelmRolloutDeadlineRender = {
      completeness: 'complete',
      templates: [...beforeA.templates].reverse(),
    };

    const after: HelmRolloutDeadlineRender = {
      completeness: 'complete',
      templates: [
        {
          path: 'templates/a.yaml',
          documents: [
            deployment({
              documentIndex: 0,
              name: 'svc-z',
              namespace: 'ns1',
              progressDeadlineSeconds: 60,
              minReadySeconds: 60,
            }),
          ],
        },
        {
          path: 'templates/b.yaml',
          documents: [
            deployment({
              documentIndex: 0,
              name: 'svc-a',
              progressDeadlineSeconds: 50,
              minReadySeconds: 60,
            }),
          ],
        },
      ],
    };

    expect(compareHelmRolloutDeadlineFit({ before: beforeA, after })).toEqual(
      compareHelmRolloutDeadlineFit({ before: beforeB, after }),
    );
  });

  it('rejects duplicate document coordinates and enforces envelope bounds', () => {
    const duplicateDoc = render([
      deployment({ documentIndex: 0, name: 'a' }),
      deployment({ documentIndex: 0, name: 'b' }),
    ]);
    expect(() =>
      compareHelmRolloutDeadlineFit({ before: duplicateDoc, after: render([]) }),
    ).toThrow('invalid normalized input');

    const tooManyTemplates: HelmRolloutDeadlineRender = {
      completeness: 'complete',
      templates: Array.from({ length: 10001 }, (_, idx) => ({
        path: `templates/t-${idx}.yaml`,
        documents: [],
      })),
    };
    expect(() =>
      compareHelmRolloutDeadlineFit({ before: tooManyTemplates, after: render([]) }),
    ).toThrow('invalid normalized input');

    const tooManyDocuments = render(
      Array.from({ length: 10001 }, (_, idx) =>
        deployment({ documentIndex: idx, name: `d-${idx}` }),
      ),
    );
    expect(() =>
      compareHelmRolloutDeadlineFit({ before: tooManyDocuments, after: render([]) }),
    ).toThrow('invalid normalized input');

    const longIdentifier = render([deployment({ name: 'a'.repeat(257) })]);
    expect(() =>
      compareHelmRolloutDeadlineFit({ before: longIdentifier, after: render([]) }),
    ).toThrow('invalid normalized input');

    const longPath = render([], { path: `${'a'.repeat(513)}.yaml` });
    expect(() => compareHelmRolloutDeadlineFit({ before: longPath, after: render([]) })).toThrow(
      'invalid normalized input',
    );
  });
});

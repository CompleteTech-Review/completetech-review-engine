import { describe, expect, it } from 'vitest';
import {
  compareHelmStatefulUpdateOrder,
  type HelmStatefulSetOrderSpec,
  type HelmStatefulUpdateOrderDocument,
  type HelmStatefulUpdateOrderRender,
} from '../src/helm-stateful-update-order.js';

const chart = (version = '1.0.0', name = 'ledger') => ({ name, version });

const statefulSet = (
  overrides: Partial<HelmStatefulUpdateOrderDocument> = {},
): HelmStatefulUpdateOrderDocument => ({
  documentIndex: 0,
  apiVersion: 'apps/v1',
  kind: 'StatefulSet',
  name: 'db',
  namespace: 'prod',
  ...overrides,
});

const render = (
  renderRevision: string,
  documents: readonly HelmStatefulUpdateOrderDocument[],
  options: {
    readonly chartName?: string;
    readonly version?: string;
    readonly completeness?: HelmStatefulUpdateOrderRender['completeness'];
    readonly path?: string;
    readonly templates?: HelmStatefulUpdateOrderRender['templates'];
  } = {},
): HelmStatefulUpdateOrderRender => ({
  chart: chart(options.version ?? '1.0.0', options.chartName ?? 'ledger'),
  renderRevision,
  completeness: options.completeness ?? 'complete',
  templates: options.templates ?? [
    { path: options.path ?? 'templates/statefulset.yaml', documents },
  ],
});

const compare = (
  before: HelmStatefulUpdateOrderRender,
  after: HelmStatefulUpdateOrderRender,
  beforeContext = 'prod-values-v1',
  afterContext = beforeContext,
) =>
  compareHelmStatefulUpdateOrder({
    before,
    after,
    renderContext: { before: beforeContext, after: afterContext },
  });

describe('Helm StatefulSet podManagementPolicy update-order comparison', () => {
  it('identifies OrderedReady to Parallel and reversed Parallel to OrderedReady transitions', () => {
    const before = render(
      'rev-1',
      [
        statefulSet({
          documentIndex: 0,
          name: 'cache',
          namespace: 'prod',
          spec: { podManagementPolicy: 'Parallel' },
        }),
        statefulSet({
          documentIndex: 1,
          name: 'db',
          namespace: 'prod',
          spec: { podManagementPolicy: 'OrderedReady' },
        }),
      ],
      { path: 'templates/before-sts.yaml', version: '1.0.0' },
    );
    const after = render(
      'rev-2',
      [
        statefulSet({
          documentIndex: 2,
          name: 'db',
          namespace: 'prod',
          spec: {
            podManagementPolicy: 'Parallel',
            updateStrategy: { type: 'RollingUpdate', rollingUpdate: { partition: 1 } },
          },
        }),
        statefulSet({
          documentIndex: 3,
          name: 'cache',
          namespace: 'prod',
          spec: { podManagementPolicy: 'OrderedReady' },
        }),
      ],
      { path: 'templates/after-sts.yaml', version: '1.1.0' },
    );

    const result = compare(before, after);

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.transitions).toEqual([
      {
        code: 'pod-management-policy-changed-to-ordered-ready',
        chart: { name: 'ledger', beforeVersion: '1.0.0', afterVersion: '1.1.0' },
        renderRevision: { before: 'rev-1', after: 'rev-2' },
        resource: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'cache', namespace: 'prod' },
        source: {
          before: { templatePath: 'templates/before-sts.yaml', documentIndex: 0 },
          after: { templatePath: 'templates/after-sts.yaml', documentIndex: 3 },
        },
        beforePolicy: 'Parallel',
        afterPolicy: 'OrderedReady',
        defaulted: { before: false, after: false },
        scalingOrderImplication:
          'StatefulSet pod creation and termination during scaling now proceed sequentially by ordinal, waiting for each pod to become Running and Ready (or completely terminated) before advancing to the next pod.',
        rollingUpdatePartitionDistinction:
          'spec.podManagementPolicy governs pod creation and deletion ordering during scaling; it is separate from spec.updateStrategy (including rollingUpdate.partition), which controls how template updates roll out across ordinal pods.',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'pod-management-policy-changed-to-parallel',
        chart: { name: 'ledger', beforeVersion: '1.0.0', afterVersion: '1.1.0' },
        renderRevision: { before: 'rev-1', after: 'rev-2' },
        resource: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'prod' },
        source: {
          before: { templatePath: 'templates/before-sts.yaml', documentIndex: 1 },
          after: { templatePath: 'templates/after-sts.yaml', documentIndex: 2 },
        },
        beforePolicy: 'OrderedReady',
        afterPolicy: 'Parallel',
        defaulted: { before: false, after: false },
        scalingOrderImplication:
          'StatefulSet pod creation and termination during scaling no longer wait for each ordinal pod to become Running and Ready (or completely terminated) before launching or terminating the next pod; pods are created and deleted in parallel.',
        rollingUpdatePartitionDistinction:
          'spec.podManagementPolicy governs pod creation and deletion ordering during scaling; it is separate from spec.updateStrategy (including rollingUpdate.partition), which controls how template updates roll out across ordinal pods.',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('accounts for default OrderedReady when spec or podManagementPolicy is omitted', () => {
    const before = render('rev-1', [
      statefulSet({ documentIndex: 0, name: 'absent-to-explicit' }),
      statefulSet({
        documentIndex: 1,
        name: 'explicit-to-absent',
        spec: { podManagementPolicy: 'OrderedReady' },
      }),
      statefulSet({ documentIndex: 2, name: 'absent-to-parallel', spec: {} }),
      statefulSet({
        documentIndex: 3,
        name: 'parallel-to-absent',
        spec: { podManagementPolicy: 'Parallel' },
      }),
    ]);
    const after = render(
      'rev-2',
      [
        statefulSet({
          documentIndex: 0,
          name: 'absent-to-explicit',
          spec: { podManagementPolicy: 'OrderedReady' },
        }),
        statefulSet({ documentIndex: 1, name: 'explicit-to-absent' }),
        statefulSet({
          documentIndex: 2,
          name: 'absent-to-parallel',
          spec: { podManagementPolicy: 'Parallel' },
        }),
        statefulSet({ documentIndex: 3, name: 'parallel-to-absent' }),
      ],
      { version: '1.2.0' },
    );

    const result = compare(before, after);
    expect(result.diagnostics).toEqual([]);
    expect(result.transitions).toHaveLength(2);
    expect(
      result.transitions.map((t) => ({
        name: t.resource.name,
        code: t.code,
        beforePolicy: t.beforePolicy,
        afterPolicy: t.afterPolicy,
        defaulted: t.defaulted,
      })),
    ).toEqual([
      {
        name: 'absent-to-parallel',
        code: 'pod-management-policy-changed-to-parallel',
        beforePolicy: 'OrderedReady',
        afterPolicy: 'Parallel',
        defaulted: { before: true, after: false },
      },
      {
        name: 'parallel-to-absent',
        code: 'pod-management-policy-changed-to-ordered-ready',
        beforePolicy: 'Parallel',
        afterPolicy: 'OrderedReady',
        defaulted: { before: false, after: true },
      },
    ]);
  });

  it('ignores changes only to updateStrategy and rollingUpdate partition settings', () => {
    const before = render('rev-1', [
      statefulSet({
        documentIndex: 0,
        name: 'db-default',
        spec: {
          updateStrategy: {
            type: 'RollingUpdate',
            rollingUpdate: { partition: 0, maxUnavailable: 1 },
          },
        },
      }),
      statefulSet({
        documentIndex: 1,
        name: 'db-parallel',
        spec: {
          podManagementPolicy: 'Parallel',
          updateStrategy: {
            type: 'RollingUpdate',
            rollingUpdate: { partition: 2 },
          },
        },
      }),
    ]);
    const after = render('rev-2', [
      statefulSet({
        documentIndex: 0,
        name: 'db-default',
        spec: {
          podManagementPolicy: 'OrderedReady',
          updateStrategy: {
            type: 'RollingUpdate',
            rollingUpdate: { partition: 3, maxUnavailable: '50%' },
          },
        },
      }),
      statefulSet({
        documentIndex: 1,
        name: 'db-parallel',
        spec: {
          podManagementPolicy: 'Parallel',
          updateStrategy: { type: 'OnDelete' },
        },
      }),
    ]);

    expect(compare(before, after)).toEqual({
      transitions: [],
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });
  });

  it('does not treat resource replacement under another namespace as a retained policy change', () => {
    const before = render('rev-1', [
      statefulSet({
        documentIndex: 0,
        name: 'db',
        namespace: 'ns-a',
        spec: { podManagementPolicy: 'OrderedReady' },
      }),
      statefulSet({
        documentIndex: 1,
        name: 'shared',
        spec: { podManagementPolicy: 'OrderedReady' },
      }),
      statefulSet({
        documentIndex: 2,
        name: 'kept',
        namespace: 'blue',
        spec: { podManagementPolicy: 'OrderedReady' },
      }),
      statefulSet({
        documentIndex: 3,
        name: 'kept',
        namespace: 'green',
        spec: { podManagementPolicy: 'OrderedReady' },
      }),
      {
        documentIndex: 4,
        apiVersion: 'apps/v1',
        kind: 'StatefulSet',
        name: 'cluster-default-ns',
        spec: { podManagementPolicy: 'OrderedReady' },
      },
    ]);
    const after = render('rev-2', [
      statefulSet({
        documentIndex: 0,
        name: 'db',
        namespace: 'ns-b',
        spec: { podManagementPolicy: 'Parallel' },
      }),
      statefulSet({
        documentIndex: 1,
        name: 'shared',
        namespace: 'default',
        spec: { podManagementPolicy: 'Parallel' },
      }),
      statefulSet({
        documentIndex: 2,
        name: 'kept',
        namespace: 'blue',
        spec: { podManagementPolicy: 'Parallel' },
      }),
      statefulSet({
        documentIndex: 3,
        name: 'kept',
        namespace: 'green',
        spec: { podManagementPolicy: 'OrderedReady' },
      }),
      {
        documentIndex: 4,
        apiVersion: 'apps/v1',
        kind: 'StatefulSet',
        name: 'cluster-default-ns',
        spec: { podManagementPolicy: 'Parallel' },
      },
    ]);

    const result = compare(before, after);
    expect(result.diagnostics).toEqual([]);
    expect(result.transitions.map((t) => t.resource)).toEqual([
      {
        apiVersion: 'apps/v1',
        kind: 'StatefulSet',
        name: 'cluster-default-ns',
      },
      {
        apiVersion: 'apps/v1',
        kind: 'StatefulSet',
        name: 'kept',
        namespace: 'blue',
      },
    ]);
  });

  it('reports duplicated StatefulSet identities as ambiguous diagnostics and excludes them', () => {
    const before = render('rev-1', [], {
      templates: [
        {
          path: 'templates/z-dup.yaml',
          documents: [
            statefulSet({
              documentIndex: 1,
              name: 'dup',
              namespace: 'prod',
              spec: { podManagementPolicy: 'OrderedReady' },
            }),
          ],
        },
        {
          path: 'templates/a-dup.yaml',
          documents: [
            statefulSet({
              documentIndex: 0,
              name: 'dup',
              namespace: 'prod',
              spec: { podManagementPolicy: 'Parallel' },
            }),
          ],
        },
        {
          path: 'templates/ok.yaml',
          documents: [
            statefulSet({
              documentIndex: 0,
              name: 'ok',
              namespace: 'prod',
              spec: { podManagementPolicy: 'OrderedReady' },
            }),
          ],
        },
      ],
    });
    const after = render(
      'rev-2',
      [
        statefulSet({
          documentIndex: 0,
          name: 'dup',
          namespace: 'prod',
          spec: { podManagementPolicy: 'Parallel' },
        }),
        statefulSet({
          documentIndex: 1,
          name: 'ok',
          namespace: 'prod',
          spec: { podManagementPolicy: 'Parallel' },
        }),
        statefulSet({
          documentIndex: 2,
          name: 'after-dup',
          namespace: 'prod',
          spec: { podManagementPolicy: 'Parallel' },
        }),
        statefulSet({
          documentIndex: 3,
          name: 'after-dup',
          namespace: 'prod',
          spec: { podManagementPolicy: 'OrderedReady' },
        }),
      ],
      { version: '1.1.0' },
    );

    const result = compare(before, after);
    expect(result.transitions.map((t) => t.resource.name)).toEqual(['ok']);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-statefulset-identity',
        side: 'after',
        chart: chart('1.1.0'),
        renderRevision: 'rev-2',
        resource: {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          name: 'after-dup',
          namespace: 'prod',
        },
        sources: [
          { templatePath: 'templates/statefulset.yaml', documentIndex: 2 },
          { templatePath: 'templates/statefulset.yaml', documentIndex: 3 },
        ],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'ambiguous-statefulset-identity',
        side: 'before',
        chart: chart('1.0.0'),
        renderRevision: 'rev-1',
        resource: {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          name: 'dup',
          namespace: 'prod',
        },
        sources: [
          { templatePath: 'templates/a-dup.yaml', documentIndex: 0 },
          { templatePath: 'templates/z-dup.yaml', documentIndex: 1 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('emits diagnostics for unsupported podManagementPolicy values without asserting transitions', () => {
    const before = render('rev-1', [
      statefulSet({
        documentIndex: 0,
        name: 'bad-after',
        spec: { podManagementPolicy: 'OrderedReady' },
      }),
      statefulSet({
        documentIndex: 1,
        name: 'bad-before',
        spec: { podManagementPolicy: 'Sequential' },
      }),
      statefulSet({
        documentIndex: 2,
        name: 'non-string',
        spec: { podManagementPolicy: 42 },
      }),
      statefulSet({
        documentIndex: 3,
        name: 'blank-and-space',
        spec: { podManagementPolicy: '' },
      }),
      statefulSet({
        documentIndex: 4,
        name: 'good',
        spec: { podManagementPolicy: 'OrderedReady' },
      }),
    ]);
    const after = render(
      'rev-2',
      [
        statefulSet({
          documentIndex: 0,
          name: 'bad-after',
          spec: { podManagementPolicy: 'orderedready' },
        }),
        statefulSet({
          documentIndex: 1,
          name: 'bad-before',
          spec: { podManagementPolicy: 'Parallel' },
        }),
        statefulSet({
          documentIndex: 2,
          name: 'non-string',
          spec: { podManagementPolicy: null },
        }),
        statefulSet({
          documentIndex: 3,
          name: 'blank-and-space',
          spec: { podManagementPolicy: 'Ordered Ready' },
        }),
        statefulSet({
          documentIndex: 4,
          name: 'good',
          spec: { podManagementPolicy: 'Parallel' },
        }),
      ],
      { version: '1.1.0' },
    );

    const result = compare(before, after);
    expect(result.transitions.map((t) => t.resource.name)).toEqual(['good']);
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-pod-management-policy',
        side: 'after',
        chart: chart('1.1.0'),
        renderRevision: 'rev-2',
        resource: {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          name: 'bad-after',
          namespace: 'prod',
        },
        source: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
        value: 'orderedready',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unsupported-pod-management-policy',
        side: 'before',
        chart: chart('1.0.0'),
        renderRevision: 'rev-1',
        resource: {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          name: 'bad-before',
          namespace: 'prod',
        },
        source: { templatePath: 'templates/statefulset.yaml', documentIndex: 1 },
        value: 'Sequential',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unsupported-pod-management-policy',
        side: 'before',
        chart: chart('1.0.0'),
        renderRevision: 'rev-1',
        resource: {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          name: 'blank-and-space',
          namespace: 'prod',
        },
        source: { templatePath: 'templates/statefulset.yaml', documentIndex: 3 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unsupported-pod-management-policy',
        side: 'after',
        chart: chart('1.1.0'),
        renderRevision: 'rev-2',
        resource: {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          name: 'blank-and-space',
          namespace: 'prod',
        },
        source: { templatePath: 'templates/statefulset.yaml', documentIndex: 3 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unsupported-pod-management-policy',
        side: 'before',
        chart: chart('1.0.0'),
        renderRevision: 'rev-1',
        resource: {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          name: 'non-string',
          namespace: 'prod',
        },
        source: { templatePath: 'templates/statefulset.yaml', documentIndex: 2 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unsupported-pod-management-policy',
        side: 'after',
        chart: chart('1.1.0'),
        renderRevision: 'rev-2',
        resource: {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          name: 'non-string',
          namespace: 'prod',
        },
        source: { templatePath: 'templates/statefulset.yaml', documentIndex: 2 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('respects inventory completeness, render context provenance, and ignores non-apps/v1 StatefulSets', () => {
    const completeBefore = render('rev-1', [
      statefulSet({ documentIndex: 0, name: 'db', spec: { podManagementPolicy: 'OrderedReady' } }),
      statefulSet({
        documentIndex: 1,
        apiVersion: 'apps/v1beta1',
        name: 'legacy',
        spec: { podManagementPolicy: 'OrderedReady' },
      }),
      statefulSet({
        documentIndex: 2,
        kind: 'Deployment',
        name: 'web',
      }),
    ]);
    const completeAfter = render('rev-2', [
      statefulSet({ documentIndex: 0, name: 'db', spec: { podManagementPolicy: 'OrderedReady' } }),
      statefulSet({
        documentIndex: 1,
        apiVersion: 'apps/v1beta1',
        name: 'legacy',
        spec: { podManagementPolicy: 'Parallel' },
      }),
      statefulSet({
        documentIndex: 2,
        kind: 'Deployment',
        name: 'web',
      }),
    ]);

    expect(compare(completeBefore, completeAfter)).toEqual({
      transitions: [],
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });

    for (const completeness of ['incomplete', 'failed'] as const) {
      const partialAfter = render(
        'rev-2',
        [statefulSet({ documentIndex: 0, name: 'db', spec: { podManagementPolicy: 'Parallel' } })],
        { completeness },
      );
      expect(compare(completeBefore, partialAfter)).toEqual({
        transitions: [],
        diagnostics: [
          {
            code: 'render-unavailable',
            completeness: { before: 'complete', after: completeness },
            evidenceLevel: 'static_tool',
          },
        ],
        evidenceCeiling: 'static_tool',
      });

      const partialBefore = render(
        'rev-1',
        [
          statefulSet({
            documentIndex: 0,
            name: 'db',
            spec: { podManagementPolicy: 'OrderedReady' },
          }),
        ],
        { completeness },
      );
      expect(compare(partialBefore, completeAfter)).toEqual({
        transitions: [],
        diagnostics: [
          {
            code: 'render-unavailable',
            completeness: { before: completeness, after: 'complete' },
            evidenceLevel: 'static_tool',
          },
        ],
        evidenceCeiling: 'static_tool',
      });
    }

    const parallelAfter = render('rev-2', [
      statefulSet({ documentIndex: 0, name: 'db', spec: { podManagementPolicy: 'Parallel' } }),
    ]);
    expect(compare(completeBefore, parallelAfter, 'ctx-staging', 'ctx-prod')).toEqual({
      transitions: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });
  });

  it('rejects mismatched chart names and malformed normalized inputs', () => {
    const valid = render('rev-1', [statefulSet()]);

    expect(() => compare(valid, render('rev-2', [statefulSet()], { chartName: 'other' }))).toThrow(
      'invalid normalized input',
    );

    expect(() =>
      compare(
        valid,
        render('rev-2', [statefulSet({ documentIndex: 0 }), statefulSet({ documentIndex: 0 })]),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare(valid, render('rev-2', [statefulSet()], { path: '../outside.yaml' })),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare(
        valid,
        render('rev-2', [
          statefulSet({
            spec: { updateStrategy: { type: 'RollingUpdate', rollingUpdate: { partition: -1 } } },
          }),
        ]),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare(
        valid,
        render('rev-2', [
          statefulSet({
            spec: 'OrderedReady' as unknown as HelmStatefulSetOrderSpec,
          }),
        ]),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare(
        valid,
        render('rev-2', [], {
          templates: [
            { path: 'templates/sts.yaml', documents: [statefulSet({ documentIndex: 0 })] },
            { path: 'templates/sts.yaml', documents: [statefulSet({ documentIndex: 1 })] },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare(
        valid,
        render('rev-2', [
          statefulSet({
            spec: new Date() as unknown as HelmStatefulSetOrderSpec,
          }),
        ]),
      ),
    ).toThrow('invalid normalized input');
  });
});

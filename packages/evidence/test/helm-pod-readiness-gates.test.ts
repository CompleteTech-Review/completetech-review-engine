import { describe, expect, it } from 'vitest';
import {
  HELM_POD_READINESS_GATES_LIMITS,
  compareHelmPodReadinessGates,
} from '../src/helm-pod-readiness-gates.js';
import type {
  HelmPodReadinessGateDocument,
  HelmPodReadinessGateProducer,
  HelmPodReadinessGateProducerInventory,
  HelmPodReadinessGateRender,
} from '../src/helm-pod-readiness-gates.js';

const doc = (
  options: {
    namespace?: string;
    kind?: string;
    name?: string;
    documentIndex?: number;
    readinessGates?: readonly string[];
    selectorResolved?: boolean;
  } = {},
): HelmPodReadinessGateDocument => ({
  documentIndex: options.documentIndex ?? 0,
  workload: {
    kind: options.kind ?? 'Deployment',
    name: options.name ?? 'api',
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
    ...(options.selectorResolved === undefined
      ? {}
      : { selectorResolved: options.selectorResolved }),
    podTemplate: {
      ...(options.readinessGates === undefined ? {} : { readinessGates: options.readinessGates }),
    },
  },
});

const render = (
  renderRevision: string,
  documents: readonly HelmPodReadinessGateDocument[],
  options: { path?: string; completeness?: HelmPodReadinessGateRender['completeness'] } = {},
): HelmPodReadinessGateRender => ({
  renderRevision,
  completeness: options.completeness ?? 'complete',
  templates: [{ path: options.path ?? 'templates/workload.yaml', documents }],
});

const producer = (options: {
  producerId?: string;
  renderRevision?: string;
  namespace?: string;
  kind?: string;
  name?: string;
  conditionTypes: readonly string[];
  selectorResolved?: boolean;
}): HelmPodReadinessGateProducer => ({
  producerId: options.producerId ?? 'controller-a',
  renderRevision: options.renderRevision ?? 'rev-1',
  workload: {
    kind: options.kind ?? 'Deployment',
    name: options.name ?? 'api',
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  },
  conditionTypes: options.conditionTypes,
  ...(options.selectorResolved === undefined ? {} : { selectorResolved: options.selectorResolved }),
});

const inventory = (
  renderRevision: string,
  producers: readonly HelmPodReadinessGateProducer[],
  completeness: HelmPodReadinessGateProducerInventory['completeness'] = 'complete',
): HelmPodReadinessGateProducerInventory => ({
  renderRevision,
  completeness,
  producers,
});

describe('Helm pod readiness gates comparison', () => {
  it('reports a renamed condition type on the workload template when no producer matches the new name', () => {
    const result = compareHelmPodReadinessGates({
      before: render('rev-1', [
        doc({ namespace: 'prod', readinessGates: ['example.com/ready-v1'] }),
      ]),
      after: render('rev-2', [
        doc({ namespace: 'prod', readinessGates: ['example.com/ready-v2'] }),
      ]),
      beforeProducers: inventory('rev-1', [
        producer({
          renderRevision: 'rev-1',
          namespace: 'prod',
          conditionTypes: ['example.com/ready-v1'],
        }),
      ]),
      afterProducers: inventory('rev-2', [
        producer({
          renderRevision: 'rev-2',
          namespace: 'prod',
          conditionTypes: ['example.com/ready-v1'],
        }),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'newly-unmatched-readiness-gate',
        reason: 'added-without-producer',
        workload: { namespace: 'prod', kind: 'Deployment', name: 'api' },
        conditionType: 'example.com/ready-v2',
        afterLocation: { templatePath: 'templates/workload.yaml', documentIndex: 0 },
        message:
          'Workload pod template declares a readiness gate condition type without a matching declared producer in the provided inventory; this analysis does not assert whether pods actually become ready.',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports a condition type whose producer renamed its declared output', () => {
    const result = compareHelmPodReadinessGates({
      before: render('rev-1', [
        doc({ namespace: 'prod', readinessGates: ['example.com/ready-v1'] }),
      ]),
      after: render('rev-2', [
        doc({ namespace: 'prod', readinessGates: ['example.com/ready-v1'] }),
      ]),
      beforeProducers: inventory('rev-1', [
        producer({
          renderRevision: 'rev-1',
          namespace: 'prod',
          conditionTypes: ['example.com/ready-v1'],
        }),
      ]),
      afterProducers: inventory('rev-2', [
        producer({
          renderRevision: 'rev-2',
          namespace: 'prod',
          conditionTypes: ['example.com/ready-v2'],
        }),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'newly-unmatched-readiness-gate',
      reason: 'producer-removed',
      workload: { namespace: 'prod', kind: 'Deployment', name: 'api' },
      conditionType: 'example.com/ready-v1',
      beforeLocation: { templatePath: 'templates/workload.yaml', documentIndex: 0 },
      afterLocation: { templatePath: 'templates/workload.yaml', documentIndex: 0 },
      evidenceLevel: 'static_tool',
    });
  });

  it('does not report when one of several producers for a condition type is removed', () => {
    const result = compareHelmPodReadinessGates({
      before: render('rev-1', [doc({ readinessGates: ['example.com/shared-ready'] })]),
      after: render('rev-2', [doc({ readinessGates: ['example.com/shared-ready'] })]),
      beforeProducers: inventory('rev-1', [
        producer({
          producerId: 'producer-a',
          renderRevision: 'rev-1',
          conditionTypes: ['example.com/shared-ready'],
        }),
        producer({
          producerId: 'producer-b',
          renderRevision: 'rev-1',
          conditionTypes: ['example.com/shared-ready'],
        }),
      ]),
      afterProducers: inventory('rev-2', [
        producer({
          producerId: 'producer-a',
          renderRevision: 'rev-2',
          conditionTypes: ['example.com/shared-ready'],
        }),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports only unmatched gates deterministically when a workload declares multiple gate types', () => {
    const result = compareHelmPodReadinessGates({
      before: render('rev-1', [
        doc({
          readinessGates: ['example.com/zeta', 'example.com/alpha', 'example.com/mid'],
        }),
      ]),
      after: render('rev-2', [
        doc({
          readinessGates: ['example.com/zeta', 'example.com/alpha', 'example.com/mid'],
        }),
      ]),
      beforeProducers: inventory('rev-1', [
        producer({
          producerId: 'multi',
          renderRevision: 'rev-1',
          conditionTypes: ['example.com/alpha', 'example.com/mid', 'example.com/zeta'],
        }),
      ]),
      afterProducers: inventory('rev-2', [
        producer({
          producerId: 'multi',
          renderRevision: 'rev-2',
          conditionTypes: ['example.com/mid'],
        }),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.findings.map((finding) => finding.conditionType)).toEqual([
      'example.com/alpha',
      'example.com/zeta',
    ]);
  });

  it('scopes producer associations by namespace for identical workload names', () => {
    const result = compareHelmPodReadinessGates({
      before: render('rev-1', [
        doc({ namespace: 'team-a', name: 'web', documentIndex: 0, readinessGates: ['corp/warm'] }),
        doc({ namespace: 'team-b', name: 'web', documentIndex: 1, readinessGates: ['corp/warm'] }),
      ]),
      after: render('rev-2', [
        doc({ namespace: 'team-a', name: 'web', documentIndex: 0, readinessGates: ['corp/warm'] }),
        doc({ namespace: 'team-b', name: 'web', documentIndex: 1, readinessGates: ['corp/warm'] }),
      ]),
      beforeProducers: inventory('rev-1', [
        producer({
          producerId: 'prod-a',
          renderRevision: 'rev-1',
          namespace: 'team-a',
          name: 'web',
          conditionTypes: ['corp/warm'],
        }),
        producer({
          producerId: 'prod-b',
          renderRevision: 'rev-1',
          namespace: 'team-b',
          name: 'web',
          conditionTypes: ['corp/warm'],
        }),
      ]),
      afterProducers: inventory('rev-2', [
        producer({
          producerId: 'prod-a',
          renderRevision: 'rev-2',
          namespace: 'team-a',
          name: 'web',
          conditionTypes: ['corp/warm'],
        }),
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      workload: { namespace: 'team-b', kind: 'Deployment', name: 'web' },
      conditionType: 'corp/warm',
      afterLocation: { templatePath: 'templates/workload.yaml', documentIndex: 1 },
    });
  });

  it('returns inconclusive when producer inventory or an individual producer entry is from another revision', () => {
    const inventoryMismatch = compareHelmPodReadinessGates({
      before: render('rev-1', [doc({ readinessGates: ['example.com/ready'] })]),
      after: render('rev-2', [doc({ readinessGates: ['example.com/ready'] })]),
      beforeProducers: inventory('rev-1', [
        producer({ renderRevision: 'rev-1', conditionTypes: ['example.com/ready'] }),
      ]),
      afterProducers: inventory('rev-old', [
        producer({ renderRevision: 'rev-old', conditionTypes: ['example.com/ready'] }),
      ]),
    });

    expect(inventoryMismatch).toEqual({
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'producer-inventory-revision-mismatch',
          side: 'after',
          expectedRevision: 'rev-2',
          actualRevision: 'rev-old',
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });

    const entryMismatch = compareHelmPodReadinessGates({
      before: render('rev-1', [doc({ readinessGates: ['example.com/ready'] })]),
      after: render('rev-2', [doc({ readinessGates: ['example.com/ready'] })]),
      beforeProducers: inventory('rev-1', [
        producer({ renderRevision: 'rev-1', conditionTypes: ['example.com/ready'] }),
      ]),
      afterProducers: inventory('rev-2', [
        producer({
          producerId: 'stale-controller',
          renderRevision: 'rev-1',
          conditionTypes: ['example.com/ready'],
        }),
      ]),
    });

    expect(entryMismatch).toEqual({
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'producer-revision-mismatch',
          side: 'after',
          producerId: 'stale-controller',
          workload: { kind: 'Deployment', name: 'api' },
          expectedRevision: 'rev-2',
          actualRevision: 'rev-1',
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });
  });

  it('returns inconclusive when producer inventories are missing, incomplete, or unavailable', () => {
    const missing = compareHelmPodReadinessGates({
      before: render('rev-1', [doc({ readinessGates: ['example.com/ready'] })]),
      after: render('rev-2', [doc({ readinessGates: ['example.com/ready'] })]),
    });

    expect(missing).toEqual({
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'producer-inventory-unavailable',
          side: 'after',
          reason: 'missing',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'producer-inventory-unavailable',
          side: 'before',
          reason: 'missing',
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });

    for (const completeness of ['incomplete', 'unavailable'] as const) {
      const result = compareHelmPodReadinessGates({
        before: render('rev-1', [doc({ readinessGates: ['example.com/ready'] })]),
        after: render('rev-2', [doc({ readinessGates: ['example.com/ready'] })]),
        beforeProducers: inventory('rev-1', []),
        afterProducers: inventory('rev-2', [], completeness),
      });

      expect(result).toEqual({
        status: 'inconclusive',
        findings: [],
        diagnostics: [
          {
            code: 'producer-inventory-unavailable',
            side: 'after',
            reason: completeness,
            evidenceLevel: 'static_tool',
          },
        ],
        evidenceCeiling: 'static_tool',
      });
    }
  });

  it('returns inconclusive when a workload or producer selector is unresolved', () => {
    const workloadUnresolved = compareHelmPodReadinessGates({
      before: render('rev-1', [doc({ readinessGates: ['example.com/ready'] })]),
      after: render('rev-2', [
        doc({ readinessGates: ['example.com/ready'], selectorResolved: false }),
      ]),
      beforeProducers: inventory('rev-1', [
        producer({ renderRevision: 'rev-1', conditionTypes: ['example.com/ready'] }),
      ]),
      afterProducers: inventory('rev-2', []),
    });

    expect(workloadUnresolved).toEqual({
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'unresolved-workload-selector',
          side: 'after',
          workload: { kind: 'Deployment', name: 'api' },
          location: { templatePath: 'templates/workload.yaml', documentIndex: 0 },
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });

    const producerUnresolved = compareHelmPodReadinessGates({
      before: render('rev-1', [doc({ readinessGates: ['example.com/ready'] })]),
      after: render('rev-2', [doc({ readinessGates: ['example.com/ready'] })]),
      beforeProducers: inventory('rev-1', [
        producer({ renderRevision: 'rev-1', conditionTypes: ['example.com/ready'] }),
      ]),
      afterProducers: inventory('rev-2', [
        producer({
          producerId: 'dynamic-controller',
          renderRevision: 'rev-2',
          conditionTypes: ['example.com/ready'],
          selectorResolved: false,
        }),
      ]),
    });

    expect(producerUnresolved).toEqual({
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'unresolved-workload-selector',
          side: 'after',
          workload: { kind: 'Deployment', name: 'api' },
          producerId: 'dynamic-controller',
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });
  });

  it('returns inconclusive when either render is incomplete or failed', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = compareHelmPodReadinessGates({
        before: render('rev-1', [doc()], { completeness }),
        after: render('rev-2', [doc()]),
        beforeProducers: inventory('rev-1', []),
        afterProducers: inventory('rev-2', []),
      });

      expect(result).toEqual({
        status: 'inconclusive',
        findings: [],
        diagnostics: [
          {
            code: 'render-unavailable',
            side: 'before',
            completeness,
            evidenceLevel: 'static_tool',
          },
        ],
        evidenceCeiling: 'static_tool',
      });
    }
  });

  it('ignores pre-existing unmatched gates and reports duplicate workloads as ambiguous', () => {
    const preexisting = compareHelmPodReadinessGates({
      before: render('rev-1', [doc({ readinessGates: ['example.com/old-missing'] })]),
      after: render('rev-2', [doc({ readinessGates: ['example.com/old-missing'] })]),
      beforeProducers: inventory('rev-1', []),
      afterProducers: inventory('rev-2', []),
    });
    expect(preexisting.status).toBe('complete');
    expect(preexisting.findings).toEqual([]);

    const duplicate = compareHelmPodReadinessGates({
      before: render('rev-1', [
        doc({ documentIndex: 1, readinessGates: ['example.com/ready'] }),
        doc({ documentIndex: 0, readinessGates: ['example.com/ready'] }),
      ]),
      after: render('rev-2', [doc({ documentIndex: 0, readinessGates: ['example.com/ready'] })]),
      beforeProducers: inventory('rev-1', [
        producer({ renderRevision: 'rev-1', conditionTypes: ['example.com/ready'] }),
      ]),
      afterProducers: inventory('rev-2', []),
    });
    expect(duplicate.status).toBe('complete');
    expect(duplicate.findings).toEqual([]);
    expect(duplicate.diagnostics).toEqual([
      {
        code: 'ambiguous-workload',
        side: 'before',
        workload: { kind: 'Deployment', name: 'api' },
        locations: [
          { templatePath: 'templates/workload.yaml', documentIndex: 0 },
          { templatePath: 'templates/workload.yaml', documentIndex: 1 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed and out-of-bounds normalized inputs', () => {
    expect(() =>
      compareHelmPodReadinessGates({
        before: render('rev-1', [doc()], { path: '../unsafe.yaml' }),
        after: render('rev-2', [doc()]),
        beforeProducers: inventory('rev-1', []),
        afterProducers: inventory('rev-2', []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmPodReadinessGates({
        before: render('rev-1', [doc({ documentIndex: 0 }), doc({ documentIndex: 0 })]),
        after: render('rev-2', [doc()]),
        beforeProducers: inventory('rev-1', []),
        afterProducers: inventory('rev-2', []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmPodReadinessGates({
        before: render('rev-1', [doc({ readinessGates: ['invalid gate name with spaces'] })]),
        after: render('rev-2', [doc()]),
        beforeProducers: inventory('rev-1', []),
        afterProducers: inventory('rev-2', []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmPodReadinessGates({
        before: render('rev-1', [doc()]),
        after: render('rev-2', [doc()]),
        beforeProducers: inventory(
          'rev-1',
          Array.from({ length: HELM_POD_READINESS_GATES_LIMITS.maxProducers + 1 }, (_, i) =>
            producer({
              producerId: `p-${i}`,
              renderRevision: 'rev-1',
              conditionTypes: ['example.com/ready'],
            }),
          ),
        ),
        afterProducers: inventory('rev-2', []),
      }),
    ).toThrow('invalid normalized input');
  });
});

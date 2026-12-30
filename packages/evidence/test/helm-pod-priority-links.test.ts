import { describe, expect, it } from 'vitest';
import { reviewHelmPodPriorityLinks } from '../src/helm-pod-priority-links.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const object = (
  documentIndex: number,
  kind: string,
  name: string,
  namespace?: string,
  apiVersion?: string,
) => ({
  documentIndex,
  apiVersion:
    apiVersion ?? (kind === 'CronJob' ? 'batch/v1' : kind === 'Deployment' ? 'apps/v1' : 'v1'),
  kind,
  name,
  ...(namespace === undefined ? {} : { namespace }),
});
const project = (
  documents: ReturnType<typeof object>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-one',
    completeness,
    templates: [{ path: 'templates/workloads.yaml', documents }],
    validation: { chart, renderRevision: 'render-one', report: [] },
  });
const review = (
  inventory: ReturnType<typeof project>,
  workloads: { templatePath: string; documentIndex: number; priorityClassName?: string }[],
  externalClasses?: { name: string }[],
  externalInventoryComplete = externalClasses !== undefined,
) =>
  reviewHelmPodPriorityLinks({
    inventory,
    workloads,
    ...(externalClasses === undefined ? {} : { externalClasses }),
    ...(externalInventoryComplete === undefined ? {} : { externalInventoryComplete }),
  });

describe('Helm pod priority links', () => {
  it('matches cluster scoped rendered and independently supplied classes across workload namespaces', () => {
    const inventory = project([
      object(0, 'Deployment', 'blue-app', 'blue'),
      object(1, 'CronJob', 'green-job', 'green'),
      object(2, 'PriorityClass', 'critical', undefined, 'scheduling.k8s.io/v1'),
    ]);
    const result = review(
      inventory,
      [
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 0,
          priorityClassName: 'critical',
        },
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 1,
          priorityClassName: 'built-in',
        },
      ],
      [{ name: 'built-in' }],
    );
    expect(result.diagnostics.map(({ code }) => code)).toEqual([
      'priority-class-rendered',
      'priority-class-external',
    ]);
    expect(result.diagnostics[0]).toMatchObject({
      workload: { namespace: 'blue' },
      priorityClass: { name: 'critical' },
      templatePath: 'templates/workloads.yaml',
      documentIndex: 0,
      evidenceLevel: 'static_tool',
    });
  });

  it('reports absence only with complete render and external inventory, and ignores omitted priority', () => {
    const complete = project([
      object(0, 'Deployment', 'app'),
      object(1, 'Deployment', 'default-priority'),
    ]);
    const refs = [
      { templatePath: 'templates/workloads.yaml', documentIndex: 0, priorityClassName: 'gone' },
      { templatePath: 'templates/workloads.yaml', documentIndex: 1 },
    ];
    expect(review(complete, refs, []).diagnostics.map(({ code }) => code)).toEqual([
      'priority-class-absent',
    ]);
    expect(review(complete, refs).diagnostics.map(({ code }) => code)).toEqual([
      'priority-class-unresolved',
    ]);
    expect(review(complete, refs, [], false).diagnostics.map(({ code }) => code)).toEqual([
      'priority-class-unresolved',
    ]);
  });

  it('keeps failed and incomplete renders unresolved', () => {
    for (const completeness of ['failed', 'incomplete'] as const) {
      expect(
        review(
          project([object(0, 'Deployment', 'app')], completeness),
          [
            {
              templatePath: 'templates/workloads.yaml',
              documentIndex: 0,
              priorityClassName: 'gone',
            },
          ],
          [],
        ).diagnostics[0]?.code,
      ).toBe('priority-class-unresolved');
    }
  });

  it('ignores unrelated same named resources and rejects duplicate class definitions', () => {
    const workload = {
      templatePath: 'templates/workloads.yaml',
      documentIndex: 0,
      priorityClassName: 'fast',
    };
    expect(
      review(
        project([object(0, 'Deployment', 'app'), object(1, 'ConfigMap', 'fast')]),
        [workload],
        [],
      ).diagnostics[0]?.code,
    ).toBe('priority-class-absent');
    const duplicate = project([
      object(0, 'Deployment', 'app'),
      object(1, 'PriorityClass', 'fast', undefined, 'scheduling.k8s.io/v1'),
      object(2, 'PriorityClass', 'fast', undefined, 'scheduling.k8s.io/v1'),
    ]);
    expect(() => review(duplicate, [workload])).toThrow('invalid normalized input');
  });

  it('rejects incorrect workload identity, malformed values, duplicates and oversized input', () => {
    const inventory = project([object(0, 'Deployment', 'app')]);
    expect(() =>
      review(inventory, [{ templatePath: 'templates/workloads.yaml', documentIndex: 7 }]),
    ).toThrow('invalid normalized input');
    expect(() =>
      review(inventory, [
        { templatePath: 'templates/workloads.yaml', documentIndex: 0 },
        { templatePath: 'templates/workloads.yaml', documentIndex: 0 },
      ]),
    ).toThrow('invalid normalized input');
    expect(() => review(inventory, [], [{ name: 'bad name' }])).toThrow('invalid normalized input');
    expect(() => review(inventory, Array(10001).fill({}))).toThrow('invalid normalized input');
    expect(() => review(inventory, [], [], 'yes' as unknown as boolean)).toThrow(
      'invalid normalized input',
    );
  });

  it('orders diagnostics deterministically by template and document', () => {
    const inventory = project([object(0, 'Deployment', 'z'), object(1, 'Deployment', 'a')]);
    const result = review(
      inventory,
      [
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 1,
          priorityClassName: 'missing-b',
        },
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 0,
          priorityClassName: 'missing-a',
        },
      ],
      [],
    );
    expect(result.diagnostics.map(({ documentIndex }) => documentIndex)).toEqual([0, 1]);
  });
});

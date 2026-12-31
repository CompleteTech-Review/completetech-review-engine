import { describe, expect, it } from 'vitest';
import {
  HELM_RUNTIME_CLASS_LIMITS,
  validateHelmPodRuntimeClassLinks,
  type HelmDecodedTemplate,
  type HelmExternalRuntimeClass,
} from '../src/helm-pod-runtime-class-links.js';

const chart = { name: 'shop', version: '2.1.0' };

const runtimeClass = (
  name: string,
  options: {
    apiVersion?: string;
    namespace?: string;
    handler?: string;
    extra?: Record<string, unknown>;
  } = {},
) => ({
  apiVersion: options.apiVersion ?? 'node.k8s.io/v1',
  kind: 'RuntimeClass',
  metadata: {
    name,
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  },
  handler: options.handler ?? 'runsc',
  ...options.extra,
});

const pod = (
  name: string,
  options: {
    namespace?: string;
    hasRuntimeClass?: boolean;
    runtimeClassName?: unknown;
    extra?: Record<string, unknown>;
  } = {},
) => ({
  apiVersion: 'v1',
  kind: 'Pod',
  metadata: {
    name,
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
    annotations: { 'secret.example/token': 'must-not-leak' },
  },
  spec: {
    ...(options.hasRuntimeClass === false && options.runtimeClassName === undefined
      ? {}
      : options.runtimeClassName !== undefined || options.hasRuntimeClass
        ? { runtimeClassName: options.runtimeClassName }
        : {}),
    containers: [{ name: 'app', image: 'example/app:1', env: [{ name: 'KEY', value: 'VAL' }] }],
    ...options.extra,
  },
});

const workload = (
  apiVersion: 'apps/v1' | 'batch/v1',
  kind: 'Deployment' | 'ReplicaSet' | 'DaemonSet' | 'StatefulSet' | 'Job',
  name: string,
  options: {
    namespace?: string;
    runtimeClassName?: unknown;
    hasRuntimeClass?: boolean;
  } = {},
) => ({
  apiVersion,
  kind,
  metadata: {
    name,
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  },
  spec: {
    template: {
      spec: {
        ...(options.runtimeClassName !== undefined || options.hasRuntimeClass
          ? { runtimeClassName: options.runtimeClassName }
          : {}),
        containers: [{ name: 'app', image: 'example/app:1' }],
      },
    },
  },
});

const cronJob = (
  name: string,
  options: {
    namespace?: string;
    runtimeClassName?: unknown;
    hasRuntimeClass?: boolean;
  } = {},
) => ({
  apiVersion: 'batch/v1',
  kind: 'CronJob',
  metadata: {
    name,
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  },
  spec: {
    schedule: '0 * * * *',
    jobTemplate: {
      spec: {
        template: {
          spec: {
            ...(options.runtimeClassName !== undefined || options.hasRuntimeClass
              ? { runtimeClassName: options.runtimeClassName }
              : {}),
            containers: [{ name: 'job', image: 'example/job:1' }],
          },
        },
      },
    },
  },
});

const validate = (
  templates: readonly HelmDecodedTemplate[],
  options: {
    completeness?: 'complete' | 'incomplete' | 'failed';
    renderRevision?: string;
    externalRuntimeClasses?: readonly HelmExternalRuntimeClass[];
    externalInventoryCompleteness?: 'complete' | 'incomplete';
  } = {},
) =>
  validateHelmPodRuntimeClassLinks({
    chart,
    renderRevision: options.renderRevision ?? 'render-42',
    completeness: options.completeness ?? 'complete',
    templates,
    ...(options.externalRuntimeClasses === undefined
      ? {}
      : { externalRuntimeClasses: options.externalRuntimeClasses }),
    ...(options.externalInventoryCompleteness === undefined
      ? {}
      : { externalInventoryCompleteness: options.externalInventoryCompleteness }),
  });

describe('Helm pod runtimeClassName link validation', () => {
  it('resolves rendered cluster-scoped RuntimeClass across Pod, workloads, and nested CronJob templates', () => {
    const result = validate(
      [
        {
          path: 'templates/runtime-class.yaml',
          documents: [runtimeClass('gvisor')],
        },
        {
          path: 'templates/workloads.yaml',
          documents: [
            pod('direct-pod', { namespace: 'prod', runtimeClassName: 'gvisor' }),
            workload('apps/v1', 'Deployment', 'api', {
              namespace: 'prod',
              runtimeClassName: 'gvisor',
            }),
            workload('apps/v1', 'ReplicaSet', 'api-rs', { runtimeClassName: 'gvisor' }),
            workload('apps/v1', 'DaemonSet', 'agent', { runtimeClassName: 'gvisor' }),
            workload('apps/v1', 'StatefulSet', 'db', { runtimeClassName: 'gvisor' }),
            workload('batch/v1', 'Job', 'migrate', { runtimeClassName: 'gvisor' }),
            cronJob('nightly', { namespace: 'ops', runtimeClassName: 'gvisor' }),
          ],
        },
      ],
      { externalRuntimeClasses: [] },
    );

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.externalInventoryCompleteness).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.every((d) => d.code === 'rendered-runtime-class')).toBe(true);
    expect(result.diagnostics).toHaveLength(7);

    const byKind = new Map(
      result.diagnostics.map((d) => [
        'resource' in d ? d.resource.kind : '',
        'podSpecPath' in d ? d.podSpecPath : undefined,
      ]),
    );
    expect(byKind.get('Pod')).toBe('spec');
    expect(byKind.get('Deployment')).toBe('spec.template.spec');
    expect(byKind.get('ReplicaSet')).toBe('spec.template.spec');
    expect(byKind.get('DaemonSet')).toBe('spec.template.spec');
    expect(byKind.get('StatefulSet')).toBe('spec.template.spec');
    expect(byKind.get('Job')).toBe('spec.template.spec');
    expect(byKind.get('CronJob')).toBe('spec.jobTemplate.spec.template.spec');
  });

  it('distinguishes an external RuntimeClass and an omitted default from a missing class', () => {
    const result = validate(
      [
        {
          path: 'templates/workloads.yaml',
          documents: [
            pod('uses-external', { namespace: 'prod', runtimeClassName: 'kata' }),
            pod('uses-default', { namespace: 'prod' }),
            cronJob('missing-class', { namespace: 'ops', runtimeClassName: 'missing-rc' }),
          ],
        },
      ],
      { externalRuntimeClasses: [{ name: 'kata' }] },
    );

    expect(result.findings).toEqual([
      {
        code: 'missing-runtime-class',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/workloads.yaml',
        documentIndex: 2,
        resource: {
          apiVersion: 'batch/v1',
          kind: 'CronJob',
          name: 'missing-class',
          namespace: 'ops',
        },
        podSpecPath: 'spec.jobTemplate.spec.template.spec',
        runtimeClassName: 'missing-rc',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'external-runtime-class',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/workloads.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'v1', kind: 'Pod', name: 'uses-external', namespace: 'prod' },
        podSpecPath: 'spec',
        runtimeClassName: 'kata',
      },
      {
        code: 'omitted-default-runtime-class',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/workloads.yaml',
        documentIndex: 1,
        resource: { apiVersion: 'v1', kind: 'Pod', name: 'uses-default', namespace: 'prod' },
        podSpecPath: 'spec',
      },
    ]);
  });

  it('never leaks unrelated caller fields like annotations, env vars, or handler details', () => {
    const result = validate(
      [
        {
          path: 'templates/pod.yaml',
          documents: [
            runtimeClass('gvisor', { handler: 'secret-handler-detail' }),
            pod('api', { namespace: 'prod', runtimeClassName: 'missing-rc' }),
          ],
        },
      ],
      { externalRuntimeClasses: [] },
    );

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('must-not-leak');
    expect(serialized).not.toContain('secret-handler-detail');
    expect(serialized).not.toContain('example/app:1');
    expect(serialized).not.toContain('KEY');
    expect(serialized).not.toContain('VAL');
  });

  it('prevents unrelated namespaced resources and namespaced RuntimeClass documents from satisfying links', () => {
    const result = validate(
      [
        {
          path: 'templates/resources.yaml',
          documents: [
            {
              apiVersion: 'v1',
              kind: 'ConfigMap',
              metadata: { name: 'gvisor', namespace: 'prod' },
              data: { handler: 'fake' },
            },
            runtimeClass('gvisor', { namespace: 'prod' }),
            runtimeClass('kata', { apiVersion: 'node.k8s.io/v1beta1' }),
            pod('api', { namespace: 'prod', runtimeClassName: 'gvisor' }),
            pod('worker', { namespace: 'prod', runtimeClassName: 'kata' }),
          ],
        },
      ],
      { externalRuntimeClasses: [] },
    );

    expect(result.findings).toHaveLength(2);
    expect(result.findings.map((f) => f.runtimeClassName)).toEqual(['gvisor', 'kata']);
    expect(result.diagnostics).toEqual([
      {
        code: 'malformed-runtime-class-definition',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/resources.yaml',
        documentIndex: 1,
        resource: {
          apiVersion: 'node.k8s.io/v1',
          kind: 'RuntimeClass',
          name: 'gvisor',
          namespace: 'prod',
        },
        reason: 'cluster-scoped-namespace-set',
      },
    ]);
  });

  it('emits missing-runtime-class only when both render and external inventories are complete', () => {
    const templates = [
      {
        path: 'templates/pod.yaml',
        documents: [pod('api', { runtimeClassName: 'gvisor' })],
      },
    ];

    const withoutExternal = validate(templates);
    expect(withoutExternal.externalInventoryCompleteness).toBe('incomplete');
    expect(withoutExternal.findings).toEqual([]);
    expect(withoutExternal.diagnostics).toEqual([
      {
        code: 'unresolved-runtime-class',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/pod.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'v1', kind: 'Pod', name: 'api' },
        podSpecPath: 'spec',
        runtimeClassName: 'gvisor',
        reason: 'external-inventory-incomplete',
      },
    ]);

    const incompleteExternal = validate(templates, {
      externalRuntimeClasses: [{ name: 'other' }],
      externalInventoryCompleteness: 'incomplete',
    });
    expect(incompleteExternal.externalInventoryCompleteness).toBe('incomplete');
    expect(incompleteExternal.findings).toEqual([]);
    expect(incompleteExternal.diagnostics).toEqual(withoutExternal.diagnostics);
  });

  it('handles failed and incomplete renders conservatively without missing findings', () => {
    const templates = [
      {
        path: 'templates/pod.yaml',
        documents: [pod('api', { runtimeClassName: 'missing-rc' })],
      },
    ];

    const failed = validate(templates, { completeness: 'failed', externalRuntimeClasses: [] });
    expect(failed).toEqual({
      chart,
      renderRevision: 'render-42',
      completeness: 'failed',
      externalInventoryCompleteness: 'complete',
      findings: [],
      diagnostics: [{ code: 'render-failed', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });

    const incomplete = validate(templates, {
      completeness: 'incomplete',
      externalRuntimeClasses: [],
    });
    expect(incomplete).toEqual({
      chart,
      renderRevision: 'render-42',
      completeness: 'incomplete',
      externalInventoryCompleteness: 'complete',
      findings: [],
      diagnostics: [{ code: 'render-incomplete', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });
  });

  it('distinguishes conflicting RuntimeClass definitions and suppresses missing findings for them', () => {
    const result = validate(
      [
        {
          path: 'templates/rc-a.yaml',
          documents: [runtimeClass('dup-rendered'), runtimeClass('shared')],
        },
        {
          path: 'templates/rc-b.yaml',
          documents: [runtimeClass('dup-rendered')],
        },
        {
          path: 'templates/pods.yaml',
          documents: [
            pod('p1', { runtimeClassName: 'dup-rendered' }),
            pod('p2', { runtimeClassName: 'shared' }),
            pod('p3', { runtimeClassName: 'dup-external' }),
          ],
        },
      ],
      {
        externalRuntimeClasses: [
          { name: 'shared' },
          { name: 'dup-external' },
          { name: 'dup-external' },
        ],
      },
    );

    expect(result.findings).toEqual([]);
    const conflictCodes = result.diagnostics.filter((d) => d.code === 'conflicting-runtime-class');
    expect(conflictCodes.length).toBeGreaterThanOrEqual(6);
    expect(
      conflictCodes.some(
        (d) =>
          'runtimeClassName' in d &&
          d.runtimeClassName === 'dup-rendered' &&
          'conflictSource' in d &&
          d.conflictSource === 'rendered',
      ),
    ).toBe(true);
    expect(
      conflictCodes.some(
        (d) =>
          'runtimeClassName' in d &&
          d.runtimeClassName === 'shared' &&
          'conflictSource' in d &&
          d.conflictSource === 'both',
      ),
    ).toBe(true);
    expect(
      conflictCodes.some(
        (d) =>
          'runtimeClassName' in d &&
          d.runtimeClassName === 'dup-external' &&
          'conflictSource' in d &&
          d.conflictSource === 'external',
      ),
    ).toBe(true);
  });

  it('reports malformed runtimeClassName references and malformed pod specs', () => {
    const result = validate(
      [
        {
          path: 'templates/malformed.yaml',
          documents: [
            pod('empty', { hasRuntimeClass: true, runtimeClassName: '' }),
            pod('null-val', { hasRuntimeClass: true, runtimeClassName: null }),
            pod('num-val', { hasRuntimeClass: true, runtimeClassName: 42 }),
            pod('space-val', { hasRuntimeClass: true, runtimeClassName: 'bad name' }),
            { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'bad-spec' }, spec: 'not-object' },
            {
              apiVersion: 'batch/v1',
              kind: 'CronJob',
              metadata: { name: 'bad-cron' },
              spec: { jobTemplate: { spec: { template: { spec: [] } } } },
            },
          ],
        },
      ],
      { externalRuntimeClasses: [] },
    );

    expect(result.findings).toEqual([]);
    const malformedRefs = result.diagnostics.filter(
      (d) => d.code === 'malformed-runtime-class-reference',
    );
    expect(malformedRefs).toHaveLength(4);
    const malformedSpecs = result.diagnostics.filter((d) => d.code === 'malformed-pod-spec');
    expect(malformedSpecs).toHaveLength(2);
  });

  it('sorts findings and diagnostics deterministically across reordered templates and external lists', () => {
    const templatesA: HelmDecodedTemplate[] = [
      {
        path: 'templates/z.yaml',
        documents: [
          cronJob('zeta', { runtimeClassName: 'missing-b' }),
          pod('beta', { runtimeClassName: 'ext-1' }),
        ],
      },
      {
        path: 'templates/a.yaml',
        documents: [
          workload('apps/v1', 'Deployment', 'alpha', { runtimeClassName: 'missing-a' }),
          pod('gamma'),
        ],
      },
    ];
    const templatesB: HelmDecodedTemplate[] = [templatesA[1]!, templatesA[0]!];

    const first = validate(templatesA, {
      externalRuntimeClasses: [{ name: 'ext-2' }, { name: 'ext-1' }],
    });
    const second = validate(templatesB, {
      externalRuntimeClasses: [{ name: 'ext-1' }, { name: 'ext-2' }],
    });

    expect(second).toEqual(first);
    expect(first.findings.map((f) => f.templatePath)).toEqual([
      'templates/a.yaml',
      'templates/z.yaml',
    ]);
  });

  it('rejects invalid normalized input and enforces limits', () => {
    expect(() =>
      validateHelmPodRuntimeClassLinks({
        chart: { name: '', version: '1.0.0' },
        renderRevision: 'r1',
        completeness: 'complete',
        templates: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      validateHelmPodRuntimeClassLinks({
        chart,
        renderRevision: 'r1',
        completeness: 'complete',
        templates: [],
        externalInventoryCompleteness: 'complete',
      }),
    ).toThrow('invalid normalized input');

    expect(() => validate([{ path: '../escape.yaml', documents: [] }])).toThrow(
      'invalid normalized input',
    );

    expect(() =>
      validate([
        { path: 'templates/a.yaml', documents: [] },
        { path: 'templates/a.yaml', documents: [] },
      ]),
    ).toThrow('invalid normalized input');

    expect(() =>
      validate([], {
        externalRuntimeClasses: [{ name: 'bad name' }],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      validate([], {
        externalRuntimeClasses: Array.from(
          { length: HELM_RUNTIME_CLASS_LIMITS.maxExternalRuntimeClasses + 1 },
          (_, i) => ({ name: `rc-${i}` }),
        ),
      }),
    ).toThrow('invalid normalized input');
  });
});

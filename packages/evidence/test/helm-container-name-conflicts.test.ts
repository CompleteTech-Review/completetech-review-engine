import { describe, expect, it } from 'vitest';
import {
  findHelmContainerNameConflicts,
  HELM_CONTAINER_NAME_CONFLICT_LIMITS,
} from '../src/helm-container-name-conflicts.js';

const chart = { name: 'shop', version: '2.1.0' };

const deployment = (
  name: string,
  options: {
    namespace?: string;
    containers?: unknown;
    initContainers?: unknown;
  } = {},
) => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  metadata: {
    name,
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  },
  spec: {
    template: {
      spec: {
        ...(options.containers === undefined ? {} : { containers: options.containers }),
        ...(options.initContainers === undefined ? {} : { initContainers: options.initContainers }),
      },
    },
  },
});

const check = (
  templates: { readonly path: string; readonly documents: readonly unknown[] }[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  renderRevision = 'render-42',
) =>
  findHelmContainerNameConflicts({
    chart,
    renderRevision,
    completeness,
    templates,
  });

describe('Helm container name conflict validation', () => {
  it('accepts unique container names across containers and initContainers', () => {
    const result = check([
      {
        path: 'templates/deployment.yaml',
        documents: [
          deployment('api', {
            namespace: 'prod',
            initContainers: [{ name: 'migrate', image: 'busybox' }],
            containers: [
              { name: 'app', image: 'app:1.0' },
              { name: 'sidecar', image: 'envoy:1.0' },
            ],
          }),
        ],
      },
    ]);

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('detects duplicate names inside containers, inside initContainers, and across both lists', () => {
    const result = check([
      {
        path: 'templates/pod.yaml',
        documents: [
          {
            apiVersion: 'v1',
            kind: 'Pod',
            metadata: { name: 'runner', namespace: 'default' },
            spec: {
              initContainers: [
                { name: 'init-dup', env: [{ name: 'SECRET', value: 'do-not-copy' }] },
                { name: 'init-dup' },
                { name: 'shared' },
              ],
              containers: [{ name: 'app' }, { name: 'app' }, { name: 'shared' }],
            },
          },
        ],
      },
    ]);

    expect(result.findings).toEqual([
      {
        code: 'duplicate-container-name',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/pod.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'v1', kind: 'Pod', name: 'runner', namespace: 'default' },
        containerName: 'app',
        occurrences: [
          { group: 'containers', index: 0 },
          { group: 'containers', index: 1 },
        ],
      },
      {
        code: 'duplicate-container-name',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/pod.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'v1', kind: 'Pod', name: 'runner', namespace: 'default' },
        containerName: 'init-dup',
        occurrences: [
          { group: 'initContainers', index: 0 },
          { group: 'initContainers', index: 1 },
        ],
      },
      {
        code: 'duplicate-container-name',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/pod.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'v1', kind: 'Pod', name: 'runner', namespace: 'default' },
        containerName: 'shared',
        occurrences: [
          { group: 'containers', index: 2 },
          { group: 'initContainers', index: 2 },
        ],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('do-not-copy');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports three-way collisions with all groups and indices in order', () => {
    const result = check([
      {
        path: 'templates/deploy.yaml',
        documents: [
          deployment('worker', {
            initContainers: [{ name: 'clash' }],
            containers: [{ name: 'clash' }, { name: 'other' }, { name: 'clash' }],
          }),
        ],
      },
    ]);

    expect(result.findings).toEqual([
      {
        code: 'duplicate-container-name',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/deploy.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'worker' },
        containerName: 'clash',
        occurrences: [
          { group: 'containers', index: 0 },
          { group: 'containers', index: 2 },
          { group: 'initContainers', index: 0 },
        ],
      },
    ]);
  });

  it('supports plain Pods, Deployments, Jobs and CronJobs', () => {
    const result = check([
      {
        path: 'templates/workloads.yaml',
        documents: [
          {
            apiVersion: 'v1',
            kind: 'Pod',
            metadata: { name: 'p' },
            spec: { containers: [{ name: 'c' }, { name: 'c' }] },
          },
          deployment('d', {
            containers: [{ name: 'c' }, { name: 'c' }],
          }),
          {
            apiVersion: 'batch/v1',
            kind: 'Job',
            metadata: { name: 'j' },
            spec: {
              template: {
                spec: { containers: [{ name: 'c' }], initContainers: [{ name: 'c' }] },
              },
            },
          },
          {
            apiVersion: 'batch/v1',
            kind: 'CronJob',
            metadata: { name: 'cj' },
            spec: {
              jobTemplate: {
                spec: {
                  template: {
                    spec: { initContainers: [{ name: 'c' }, { name: 'c' }] },
                  },
                },
              },
            },
          },
        ],
      },
    ]);

    expect(result.findings.map((f) => `${f.resource.kind}:${f.resource.name}`)).toEqual([
      'Pod:p',
      'Deployment:d',
      'Job:j',
      'CronJob:cj',
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not combine separate pod templates sharing a namespace or release', () => {
    const result = check([
      {
        path: 'templates/a.yaml',
        documents: [
          deployment('alpha', {
            namespace: 'shared-ns',
            containers: [{ name: 'app' }],
            initContainers: [{ name: 'setup' }],
          }),
        ],
      },
      {
        path: 'templates/b.yaml',
        documents: [
          deployment('beta', {
            namespace: 'shared-ns',
            containers: [{ name: 'app' }],
            initContainers: [{ name: 'setup' }],
          }),
          {
            apiVersion: 'v1',
            kind: 'Pod',
            metadata: { name: 'gamma', namespace: 'shared-ns' },
            spec: { containers: [{ name: 'app' }] },
          },
        ],
      },
    ]);

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports malformed container lists, entries and invalid names while still checking valid entries', () => {
    const result = check([
      {
        path: 'templates/bad.yaml',
        documents: [
          deployment('malformed', {
            initContainers: 'not-an-array',
            containers: [
              null,
              { name: '-invalid' },
              { name: '' },
              { name: 'ok' },
              { name: 'ok' },
              { image: 'missing-name' },
            ],
          }),
        ],
      },
    ]);

    expect(result.findings).toEqual([
      {
        code: 'duplicate-container-name',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/bad.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'malformed' },
        containerName: 'ok',
        occurrences: [
          { group: 'containers', index: 3 },
          { group: 'containers', index: 4 },
        ],
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'invalid-container-name',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/bad.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'malformed' },
        group: 'containers',
        index: 1,
      },
      {
        code: 'invalid-container-name',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/bad.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'malformed' },
        group: 'containers',
        index: 2,
      },
      {
        code: 'invalid-container-name',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/bad.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'malformed' },
        group: 'containers',
        index: 5,
      },
      {
        code: 'malformed-container-entry',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/bad.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'malformed' },
        group: 'containers',
        index: 0,
      },
      {
        code: 'malformed-container-list',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/bad.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'malformed' },
        group: 'initContainers',
      },
    ]);
  });

  it('returns explicit diagnostics without findings for incomplete and failed renders', () => {
    const templates = [
      {
        path: 'templates/pod.yaml',
        documents: [
          {
            apiVersion: 'v1',
            kind: 'Pod',
            metadata: { name: 'p' },
            spec: { containers: [{ name: 'c' }, { name: 'c' }] },
          },
        ],
      },
    ];

    expect(check(templates, 'incomplete')).toEqual({
      chart,
      renderRevision: 'render-42',
      completeness: 'incomplete',
      findings: [],
      diagnostics: [{ code: 'render-incomplete', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });

    expect(check(templates, 'failed')).toEqual({
      chart,
      renderRevision: 'render-42',
      completeness: 'failed',
      findings: [],
      diagnostics: [{ code: 'render-failed', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });
  });

  it('enforces per-pod traversal limits and rejects invalid top-level inputs', () => {
    const tooMany = Array.from(
      { length: HELM_CONTAINER_NAME_CONFLICT_LIMITS.maxContainersPerPod + 1 },
      (_, i) => ({ name: `c-${i}` }),
    );
    const result = check([
      {
        path: 'templates/large.yaml',
        documents: [
          deployment('big', {
            containers: tooMany,
            initContainers: [{ name: 'init' }, { name: 'init' }],
          }),
        ],
      },
    ]);

    expect(result.diagnostics).toEqual([
      {
        code: 'traversal-limit-exceeded',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/large.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'big' },
        scope: 'containers',
      },
    ]);
    expect(result.findings).toEqual([
      {
        code: 'duplicate-container-name',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/large.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'big' },
        containerName: 'init',
        occurrences: [
          { group: 'initContainers', index: 0 },
          { group: 'initContainers', index: 1 },
        ],
      },
    ]);

    expect(() =>
      findHelmContainerNameConflicts({
        chart: { name: '../bad', version: '1.0.0' },
        renderRevision: 'rev-1',
        completeness: 'complete',
        templates: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      check([
        { path: 'templates/dup.yaml', documents: [] },
        { path: 'templates/dup.yaml', documents: [] },
      ]),
    ).toThrow('invalid normalized input');

    expect(() =>
      check([
        {
          path: 'templates/too-many.yaml',
          documents: Array.from(
            { length: HELM_CONTAINER_NAME_CONFLICT_LIMITS.maxDocuments + 1 },
            () => ({}),
          ),
        },
      ]),
    ).toThrow('invalid normalized input');
  });

  it('orders findings deterministically across templates and ignores unsupported kinds', () => {
    const result = check([
      {
        path: 'templates/z.yaml',
        documents: [
          {
            apiVersion: 'custom.io/v1',
            kind: 'MyWorkload',
            metadata: { name: 'ignored' },
            spec: { containers: [{ name: 'c' }, { name: 'c' }] },
          },
          deployment('zeta', { containers: [{ name: 'b' }, { name: 'b' }] }),
        ],
      },
      {
        path: 'templates/a.yaml',
        documents: [deployment('alpha', { containers: [{ name: 'a' }, { name: 'a' }] })],
      },
    ]);

    expect(result.findings.map((f) => `${f.templatePath}:${f.resource.name}`)).toEqual([
      'templates/a.yaml:alpha',
      'templates/z.yaml:zeta',
    ]);
  });
});

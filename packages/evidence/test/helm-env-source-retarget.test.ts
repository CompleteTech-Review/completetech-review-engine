import { describe, expect, it } from 'vitest';
import { detectHelmEnvSourceRetargets } from '../src/helm-env-source-retarget.js';
import type { HelmEnvRenderSnapshot, HelmWorkloadEnvSpec } from '../src/helm-env-references.js';

const chart = { name: 'shop', version: '2.1.0' };
const source = (templatePath: string, documentIndex = 0) => ({ templatePath, documentIndex });
const object = (
  kind: 'ConfigMap' | 'Secret',
  name: string,
  keys: string[],
  namespace = 'demo',
) => ({
  kind,
  name,
  keys,
  namespace,
  source: source(`templates/${kind.toLowerCase()}-${namespace}-${name}.yaml`),
});
const workload = (
  containers: HelmWorkloadEnvSpec['containers'],
  namespace = 'demo',
  templatePath = 'templates/workload.yaml',
): HelmWorkloadEnvSpec => ({
  workload: {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    name: 'api',
    namespace,
    source: source(templatePath),
  },
  containers,
});
const binding = (
  envName: string,
  targetKind: 'ConfigMap' | 'Secret',
  targetName: string,
  key: string,
) => ({
  refType: 'valueFrom' as const,
  envName,
  targetKind,
  targetName,
  key,
});
const snapshot = (overrides: Partial<HelmEnvRenderSnapshot> = {}): HelmEnvRenderSnapshot => ({
  chart,
  renderRevision: 'r1',
  completeness: 'complete',
  authority: 'authoritative',
  objects: [],
  workloads: [],
  ...overrides,
});
const compare = (before: HelmEnvRenderSnapshot, after: HelmEnvRenderSnapshot) =>
  detectHelmEnvSourceRetargets({ before, after, renderContext: { before: 'prod', after: 'prod' } });

describe('Helm env source retarget detection', () => {
  it('excludes extra workload and source fields from findings and uncertainties', () => {
    const withExtraFields = (spec: HelmWorkloadEnvSpec): HelmWorkloadEnvSpec => {
      const enrichedWorkload = {
        ...spec.workload,
        value: 'workload-extra-secret',
        source: { ...spec.workload.source, value: 'source-extra-secret' },
      };
      return { ...spec, workload: enrichedWorkload };
    };
    const before = snapshot({
      objects: [object('ConfigMap', 'cfg', ['A'])],
      workloads: [
        withExtraFields(
          workload([
            {
              name: 'app',
              references: [binding('CHANGED', 'ConfigMap', 'cfg', 'A')],
            },
          ]),
        ),
      ],
    });
    const after = snapshot({
      objects: [object('ConfigMap', 'cfg', ['B'])],
      workloads: [
        withExtraFields(
          workload([
            {
              name: 'app',
              references: [
                binding('CHANGED', 'ConfigMap', 'cfg', 'B'),
                binding('ADDED', 'ConfigMap', 'cfg', 'B'),
              ],
            },
          ]),
        ),
      ],
    });
    const result = compare(before, after);
    expect(result.retargets).toHaveLength(1);
    expect(result.uncertain.map((entry) => entry.reason)).toEqual(['unmatched-variable']);
    expect(result.retargets[0]?.identity.workload).toEqual({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      name: 'api',
      namespace: 'demo',
      source: source('templates/workload.yaml'),
    });
    expect(JSON.stringify(result)).not.toContain('extra-secret');
  });

  it('reports a same-name target resolved in the workload namespace and both template locations', () => {
    const before = snapshot({
      objects: [
        object('ConfigMap', 'settings', ['OLD'], 'blue'),
        object('ConfigMap', 'settings', ['OTHER'], 'green'),
      ],
      workloads: [
        workload(
          [{ name: 'app', references: [binding('MODE', 'ConfigMap', 'settings', 'OLD')] }],
          'blue',
          'templates/old.yaml',
        ),
      ],
    });
    const after = snapshot({
      objects: [
        object('ConfigMap', 'settings', ['NEW'], 'blue'),
        object('ConfigMap', 'settings', ['OLD'], 'green'),
      ],
      workloads: [
        workload(
          [{ name: 'app', references: [binding('MODE', 'ConfigMap', 'settings', 'NEW')] }],
          'blue',
          'templates/new.yaml',
        ),
      ],
    });
    expect(compare(before, after).retargets).toMatchObject([
      {
        identity: {
          workload: { namespace: 'blue', name: 'api' },
          container: 'app',
          envName: 'MODE',
        },
        before: {
          source: source('templates/old.yaml'),
          binding: { kind: 'ConfigMap', name: 'settings', namespace: 'blue', key: 'OLD' },
        },
        after: {
          source: source('templates/new.yaml'),
          binding: { kind: 'ConfigMap', name: 'settings', namespace: 'blue', key: 'NEW' },
        },
      },
    ]);
  });

  it('detects kind/name and key changes but ignores reordered containers and unchanged bindings', () => {
    const before = snapshot({
      objects: [
        object('ConfigMap', 'cfg', ['A', 'B']),
        object('Secret', 'sec', ['A']),
        object('ConfigMap', 'other', ['A']),
      ],
      workloads: [
        workload([
          {
            name: 'app',
            references: [
              binding('KIND', 'ConfigMap', 'cfg', 'A'),
              binding('KEY', 'ConfigMap', 'cfg', 'A'),
              binding('KEEP', 'ConfigMap', 'cfg', 'A'),
            ],
          },
          { name: 'sidecar', references: [binding('NAME', 'ConfigMap', 'cfg', 'A')] },
        ]),
      ],
    });
    const after = snapshot({
      objects: [
        object('ConfigMap', 'cfg', ['A', 'B']),
        object('Secret', 'sec', ['A']),
        object('ConfigMap', 'other', ['A']),
      ],
      workloads: [
        workload([
          { name: 'sidecar', references: [binding('NAME', 'ConfigMap', 'other', 'A')] },
          {
            name: 'app',
            references: [
              binding('KIND', 'Secret', 'sec', 'A'),
              binding('KEY', 'ConfigMap', 'cfg', 'B'),
              binding('KEEP', 'ConfigMap', 'cfg', 'A'),
            ],
          },
        ]),
      ],
    });
    const result = compare(before, after);
    expect(
      result.retargets.map((entry) => [entry.identity.container, entry.identity.envName]),
    ).toEqual([
      ['app', 'KEY'],
      ['app', 'KIND'],
      ['sidecar', 'NAME'],
    ]);
    expect(result.uncertain).toEqual([]);
  });

  it('marks duplicate variables and missing target keys uncertain', () => {
    const before = snapshot({
      objects: [object('ConfigMap', 'cfg', ['A'])],
      workloads: [
        workload([
          {
            name: 'app',
            references: [
              binding('DUP', 'ConfigMap', 'cfg', 'A'),
              binding('DUP', 'ConfigMap', 'cfg', 'A'),
              binding('MISSING', 'ConfigMap', 'cfg', 'A'),
            ],
          },
        ]),
      ],
    });
    const after = snapshot({
      objects: [object('ConfigMap', 'cfg', ['B'])],
      workloads: [
        workload([
          {
            name: 'app',
            references: [
              binding('DUP', 'ConfigMap', 'cfg', 'B'),
              binding('MISSING', 'ConfigMap', 'cfg', 'A'),
            ],
          },
        ]),
      ],
    });
    expect(
      compare(before, after).uncertain.map((item) => [item.identity?.envName, item.reason]),
    ).toEqual([
      ['DUP', 'ambiguous-variable'],
      ['MISSING', 'unresolved-target'],
    ]);
  });

  it('returns uncertain when either render inventory is incomplete or externally sourced', () => {
    const before = snapshot();
    const incomplete = snapshot({ completeness: 'incomplete' });
    const external = snapshot({ authority: 'non-authoritative' });
    expect(compare(before, incomplete).uncertain.map((item) => item.reason)).toEqual([
      'render-unavailable',
    ]);
    expect(compare(before, external).uncertain.map((item) => item.reason)).toEqual([
      'non-authoritative-inventory',
    ]);
  });
});

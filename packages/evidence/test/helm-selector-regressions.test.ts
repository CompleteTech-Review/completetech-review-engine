import { describe, expect, it } from 'vitest';
import {
  compareHelmSelectorRegressions,
  type HelmWorkloadObservation,
} from '../src/helm-selector-regressions.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const resource = (kind: string, name: string, namespace = 'demo', documentIndex = 0) => ({
  documentIndex,
  apiVersion: 'apps/v1',
  kind,
  name,
  namespace,
});
const project = (
  revision: string,
  resources: ReturnType<typeof resource>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: revision,
    completeness,
    templates: [{ path: 'templates/workloads.yaml', documents: resources }],
    validation: { chart, renderRevision: revision, report: [] },
  });
const observation = (
  name: string,
  selector: Record<string, string>,
  labels: Record<string, string>,
  namespace = 'demo',
  kind: 'Deployment' | 'DaemonSet' | 'StatefulSet' = 'Deployment',
): HelmWorkloadObservation => ({
  apiVersion: 'apps/v1',
  kind,
  name,
  namespace,
  selector: { matchLabels: selector },
  templateLabels: labels,
});
const compare = (
  before: ReturnType<typeof project>,
  after: ReturnType<typeof project>,
  beforeObservations: HelmWorkloadObservation[],
  afterObservations: HelmWorkloadObservation[],
) =>
  compareHelmSelectorRegressions({
    before,
    after,
    beforeObservations,
    afterObservations,
    renderContext: { before: 'values-v1', after: 'values-v1' },
  });

describe('Helm selector regressions', () => {
  it('detects dropped required labels and changed values without emitting label values', () => {
    for (const nextLabels of [{ app: 'shop' }, { app: 'different', tier: 'api' }]) {
      const result = compare(
        project('old', [resource('Deployment', 'api')]),
        project('new', [resource('Deployment', 'api')]),
        [observation('api', { app: 'shop', tier: 'api' }, { app: 'shop', tier: 'api' })],
        [observation('api', { app: 'shop', tier: 'api' }, nextLabels)],
      );
      expect(result.regressions.map((item) => item.selectorKey)).toEqual(
        nextLabels.tier ? ['app'] : ['tier'],
      );
      expect(JSON.stringify(result)).not.toContain('different');
      expect(JSON.stringify(result)).not.toContain('shop');
    }
  });

  it('allows extra template labels and reports only a mismatch newly introduced by key', () => {
    const resources = [resource('StatefulSet', 'db')];
    const result = compare(
      project('old', resources),
      project('new', resources),
      [observation('db', { app: 'db' }, {}, 'demo', 'StatefulSet')],
      [observation('db', { app: 'db' }, { app: 'db', extra: 'safe' }, 'demo', 'StatefulSet')],
    );
    expect(result.regressions).toEqual([]);
    const existing = compare(
      project('old', resources),
      project('new', resources),
      [observation('db', { app: 'db' }, {}, 'demo', 'StatefulSet')],
      [observation('db', { app: 'db' }, { extra: 'safe' }, 'demo', 'StatefulSet')],
    );
    expect(existing.regressions).toEqual([]);
  });

  it('distinguishes equal names in namespaces and supports DaemonSets', () => {
    const resources = [
      resource('DaemonSet', 'agent', 'blue'),
      resource('DaemonSet', 'agent', 'green', 1),
    ];
    const result = compare(
      project('old', resources),
      project('new', resources),
      [
        observation('agent', { app: 'agent' }, { app: 'agent' }, 'blue', 'DaemonSet'),
        observation('agent', { app: 'agent' }, { app: 'agent' }, 'green', 'DaemonSet'),
      ],
      [
        observation('agent', { app: 'agent' }, {}, 'blue', 'DaemonSet'),
        observation('agent', { app: 'agent' }, { app: 'agent' }, 'green', 'DaemonSet'),
      ],
    );
    expect(result.regressions.map((item) => item.namespace)).toEqual(['blue']);
  });

  it('keeps unsupported expressions and absent observation data visibly unassessed', () => {
    const resources = [
      resource('Deployment', 'expr'),
      resource('Deployment', 'missing', 'demo', 1),
    ];
    const result = compare(
      project('old', resources),
      project('new', resources),
      [],
      [
        {
          ...observation('expr', { app: 'x' }, { app: 'y' }),
          selector: { matchLabels: { app: 'x' }, matchExpressions: [{ operator: 'In' }] },
        },
      ],
    );
    expect(result.regressions).toEqual([]);
    expect(result.unassessed.map((item) => item.code).sort()).toEqual([
      'render-data-unavailable',
      'unsupported-selector-expression',
    ]);
  });

  it('rejects duplicate identities and does not compare incomplete renders', () => {
    const duplicate = project('old', [
      resource('Deployment', 'api'),
      resource('Deployment', 'api', 'demo', 1),
    ]);
    expect(() => compare(duplicate, project('new', []), [], [])).toThrow();
    const before = project('old', [resource('Deployment', 'api')]);
    const repeatedObservation = observation('api', { app: 'api' }, { app: 'api' });
    expect(() =>
      compare(before, before, [repeatedObservation], [repeatedObservation, repeatedObservation]),
    ).toThrow();
    const result = compare(
      before,
      project('new', [resource('Deployment', 'api')], 'incomplete'),
      [],
      [],
    );
    expect(result.regressions).toEqual([]);
    expect(result.diagnostics[0]?.code).toBe('render-unavailable');
  });
});

import { describe, expect, it } from 'vitest';
import {
  findHelmPodSpreadSelectorConflicts,
  type HelmPodSpreadWorkload,
} from '../src/helm-pod-spread-selectors.js';

const chart = { name: 'shop', version: '1.0.0' };
const resource = (documentIndex: number, name = 'api') => ({
  documentIndex,
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  name,
  namespace: 'prod',
});
const input = (
  workloads: readonly HelmPodSpreadWorkload[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => ({
  render: {
    chart,
    renderRevision: 'render-a',
    completeness,
    templates: [
      {
        path: 'templates/app.yaml',
        documents: workloads.map((w) => resource(w.source.documentIndex, w.name)),
      },
    ],
    validation: { chart, renderRevision: 'render-a', report: [] },
  },
  workloads,
});
const workload = (overrides: Partial<HelmPodSpreadWorkload> = {}): HelmPodSpreadWorkload => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  name: 'api',
  namespace: 'prod',
  source: { templatePath: 'templates/app.yaml', documentIndex: 0 },
  templateLabels: { app: 'api', tier: 'backend' },
  constraints: [],
  ...overrides,
});

describe('Helm pod topology spread selectors', () => {
  it('reports stale selectors with full render attribution and multiple constraints', () => {
    const result = findHelmPodSpreadSelectorConflicts(
      input([
        workload({
          constraints: [
            { topologyKey: 'zone', labelSelector: { matchLabels: { app: 'old-api' } } },
            {
              topologyKey: 'rack',
              labelSelector: { matchLabels: { app: 'api', tier: 'backend' } },
            },
            {
              topologyKey: 'host',
              labelSelector: { matchExpressions: [{ key: 'role', operator: 'Exists' }] },
            },
          ],
        }),
      ]),
    );
    expect(result.conflicts.map((c) => [c.constraintIndex, c.topologyKey])).toEqual([
      [0, 'zone'],
      [2, 'host'],
    ]);
    expect(result.conflicts[0]).toMatchObject({
      code: 'pod-spread-selector-mismatch',
      templatePath: 'templates/app.yaml',
      documentIndex: 0,
      evidenceLevel: 'static_tool',
    });
  });

  it('accepts a coordinated template and selector rename', () => {
    const result = findHelmPodSpreadSelectorConflicts(
      input([
        workload({
          templateLabels: { app: 'new-api' },
          constraints: [
            { topologyKey: 'zone', labelSelector: { matchLabels: { app: 'new-api' } } },
          ],
        }),
      ]),
    );
    expect(result.conflicts).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('marks empty selector collections inconclusive while evaluating nonempty combinations', () => {
    const selectors = [
      { matchLabels: {} },
      { matchExpressions: [] },
      { matchLabels: {}, matchExpressions: [] },
      { matchLabels: { app: 'api' }, matchExpressions: [] },
      { matchLabels: {}, matchExpressions: [{ key: 'app', operator: 'Exists' }] },
      { matchLabels: { app: 'wrong' }, matchExpressions: [] },
      { matchLabels: {}, matchExpressions: [{ key: 'missing', operator: 'Exists' }] },
    ];
    const result = findHelmPodSpreadSelectorConflicts(
      input([
        workload({
          constraints: selectors.map((labelSelector, index) => ({
            topologyKey: `key-${index}`,
            labelSelector,
          })),
        }),
      ]),
    );
    expect(result.unassessed.map((item) => [item.constraintIndex, item.code])).toEqual([
      [0, 'selector-inconclusive'],
      [1, 'selector-inconclusive'],
      [2, 'selector-inconclusive'],
    ]);
    expect(result.conflicts.map((item) => item.constraintIndex)).toEqual([5, 6]);

    for (const labelSelector of [
      { matchLabels: null, matchExpressions: [] },
      { matchLabels: {}, matchExpressions: null },
    ]) {
      expect(() =>
        findHelmPodSpreadSelectorConflicts(
          input([workload({ constraints: [{ topologyKey: 'zone', labelSelector }] })]),
        ),
      ).toThrow('invalid normalized input');
    }
  });

  it('evaluates the documented expression subset and keeps unsupported operators inconclusive', () => {
    const result = findHelmPodSpreadSelectorConflicts(
      input([
        workload({
          constraints: [
            {
              topologyKey: 'zone',
              labelSelector: {
                matchExpressions: [{ key: 'app', operator: 'In', values: ['api', 'worker'] }],
              },
            },
            {
              topologyKey: 'rack',
              labelSelector: {
                matchExpressions: [{ key: 'tier', operator: 'NotIn', values: ['frontend'] }],
              },
            },
            {
              topologyKey: 'node',
              labelSelector: { matchExpressions: [{ key: 'missing', operator: 'DoesNotExist' }] },
            },
            {
              topologyKey: 'region',
              labelSelector: { matchExpressions: [{ key: 'app', operator: 'Gt', values: ['1'] }] },
            },
            { topologyKey: 'empty', labelSelector: {} },
          ],
        }),
      ]),
    );
    expect(result.conflicts).toEqual([]);
    expect(result.unassessed.map((x) => x.topologyKey)).toEqual(['region', 'empty']);
  });

  it('attributes duplicate resource declarations independently and sorts constraints deterministically', () => {
    const result = findHelmPodSpreadSelectorConflicts(
      input([
        workload({
          source: { templatePath: 'templates/app.yaml', documentIndex: 1 },
          constraints: [{ topologyKey: 'zone', labelSelector: { matchLabels: { app: 'x' } } }],
        }),
        workload({
          constraints: [
            { topologyKey: 'rack', labelSelector: { matchLabels: { app: 'x' } } },
            { topologyKey: 'zone', labelSelector: { matchLabels: { app: 'x' } } },
          ],
        }),
      ]),
    );
    expect(result.conflicts.map((x) => [x.documentIndex, x.constraintIndex])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
    ]);
  });

  it('returns no selector claims for incomplete or failed renders', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = findHelmPodSpreadSelectorConflicts(
        input(
          [
            workload({
              constraints: [
                { topologyKey: 'zone', labelSelector: { matchLabels: { app: 'wrong' } } },
              ],
            }),
          ],
          completeness,
        ),
      );
      expect(result.status).toBe('inconclusive');
      expect(result.conflicts).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
    }
  });
});

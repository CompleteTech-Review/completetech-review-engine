import { describe, expect, it } from 'vitest';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';
import { assessHelmRolloutBudget } from '../src/helm-rollout-budget.js';

const chart = { name: 'shop', version: '2.1.0' };
const identity = (documentIndex: number, name: string, kind = 'Deployment') => ({
  documentIndex,
  apiVersion: 'apps/v1',
  kind,
  name,
  namespace: 'demo',
});
const project = (deploymentResources: ReturnType<typeof identity>[]) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-42',
    completeness: 'complete',
    templates: [{ path: 'templates/workloads.yaml', documents: deploymentResources }],
    validation: { chart, renderRevision: 'render-42', report: [] },
  });
const deployment = (
  resource: ReturnType<typeof identity>,
  options: {
    replicas?: number;
    strategy?: string;
    maxSurge?: number | string;
    maxUnavailable?: number | string;
  } = {},
) => ({
  templatePath: 'templates/workloads.yaml',
  ...resource,
  replicas: options.replicas ?? 3,
  ...(options.strategy === undefined
    ? {
        strategy: {
          type: 'RollingUpdate',
          rollingUpdate: {
            ...(options.maxSurge === undefined ? {} : { maxSurge: options.maxSurge }),
            ...(options.maxUnavailable === undefined
              ? {}
              : { maxUnavailable: options.maxUnavailable }),
          },
        },
      }
    : {
        strategy: {
          type: options.strategy,
          rollingUpdate: {
            ...(options.maxSurge === undefined ? {} : { maxSurge: options.maxSurge }),
            ...(options.maxUnavailable === undefined
              ? {}
              : { maxUnavailable: options.maxUnavailable }),
          },
        },
      }),
});

describe('Helm explicit rollout budget evidence', () => {
  it('binds a forbidden explicit zero pair to chart revision and exact source', () => {
    const resource = identity(4, 'api');
    const result = assessHelmRolloutBudget({
      inventory: project([resource]),
      deployments: [deployment(resource, { maxSurge: 0, maxUnavailable: 0 })],
    });
    expect(result.findings).toEqual([
      {
        code: 'explicit-zero-rollout-budget',
        chart: { name: 'shop', version: '2.1.0' },
        renderRevision: 'render-42',
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        name: 'api',
        namespace: 'demo',
        source: { templatePath: 'templates/workloads.yaml', documentIndex: 4 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('applies ceil to surge and floor to unavailable percentages without calling rounded zeros forbidden', () => {
    const a = identity(0, 'small');
    const b = identity(1, 'ordinary');
    const result = assessHelmRolloutBudget({
      inventory: project([a, b]),
      deployments: [
        deployment(a, { replicas: 1, maxSurge: '1%', maxUnavailable: '1%' }),
        deployment(b, { replicas: 3, maxSurge: '1%', maxUnavailable: '34%' }),
      ],
    });
    expect(result.findings).toEqual([]);
    expect(
      result.observations.map((entry) => [entry.name, entry.maxSurge, entry.maxUnavailable]),
    ).toEqual([
      ['small', 1, 0],
      ['ordinary', 1, 1],
    ]);
  });

  it('handles explicit zero replicas, absent settings and repaired deployments', () => {
    const zero = identity(0, 'scaled-to-zero');
    const absent = identity(1, 'defaults');
    const repaired = identity(2, 'repaired');
    const result = assessHelmRolloutBudget({
      inventory: project([zero, absent, repaired]),
      deployments: [
        deployment(zero, { replicas: 0, maxSurge: 0, maxUnavailable: 0 }),
        deployment(absent),
        deployment(repaired, { maxSurge: 1, maxUnavailable: 0 }),
      ],
    });
    expect(result.findings.map((entry) => entry.name)).toEqual(['scaled-to-zero']);
    expect(result.observations.map((entry) => entry.name)).toEqual(['repaired']);
  });

  it('diagnoses malformed percentages, mixed units and unsupported strategies', () => {
    const malformed = identity(0, 'malformed');
    const mixed = identity(1, 'mixed');
    const unsupported = identity(2, 'recreate');
    const result = assessHelmRolloutBudget({
      inventory: project([malformed, mixed, unsupported]),
      deployments: [
        deployment(malformed, { maxSurge: '101%', maxUnavailable: '0%' }),
        deployment(mixed, { maxSurge: 1, maxUnavailable: '25%' }),
        deployment(unsupported, { strategy: 'Recreate', maxSurge: 0, maxUnavailable: 0 }),
      ],
    });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((entry) => [entry.code, entry.name])).toEqual([
      ['invalid-budget-value', 'malformed'],
      ['mixed-budget-units', 'mixed'],
      ['unsupported-strategy', 'recreate'],
    ]);
  });

  it('rejects stale or mismatched resource coordinates and bounds arithmetic and input', () => {
    const resource = identity(0, 'api');
    expect(() =>
      assessHelmRolloutBudget({
        inventory: project([resource]),
        deployments: [deployment({ ...resource, name: 'other' })],
      }),
    ).toThrow();
    expect(() =>
      assessHelmRolloutBudget({
        inventory: project([resource]),
        deployments: [
          deployment(resource, {
            replicas: Number.MAX_SAFE_INTEGER,
            maxSurge: '50%',
            maxUnavailable: 0,
          }),
        ],
      }),
    ).toThrow();
    const withBody = {
      ...deployment(resource, { maxSurge: 1, maxUnavailable: 0 }),
      body: 'raw manifest secret',
    };
    const result = assessHelmRolloutBudget({
      inventory: project([resource]),
      deployments: [withBody],
    });
    expect(JSON.stringify(result)).not.toContain('raw manifest secret');
  });
});

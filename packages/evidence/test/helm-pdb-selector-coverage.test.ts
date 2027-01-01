import { describe, expect, it } from 'vitest';
import { compareHelmPdbSelectorCoverage } from '../src/helm-pdb-selector-coverage.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const deployment = (name: string, namespace = 'demo') => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  name,
  namespace,
});
const budgetResource = (name = 'api-pdb', namespace = 'demo') => ({
  apiVersion: 'policy/v1',
  kind: 'PodDisruptionBudget',
  name,
  namespace,
});
const render = (
  revision: string,
  workloads: { resource: ReturnType<typeof deployment>; podLabels: Record<string, string> }[],
  budgets: {
    resource: ReturnType<typeof budgetResource>;
    apiVersion?: string;
    selector: { matchLabels?: Record<string, string>; matchExpressions?: unknown[] };
  }[],
  options: { completeness?: 'complete' | 'incomplete' | 'failed'; duplicate?: boolean } = {},
) => {
  const allResources = [
    ...workloads.map(({ resource }, documentIndex) => ({ documentIndex, ...resource })),
    ...budgets.map(({ resource }, index) => ({
      documentIndex: workloads.length + index,
      ...resource,
    })),
  ];
  if (options.duplicate)
    allResources.push({ documentIndex: allResources.length, ...workloads[0]!.resource });
  const inventory = projectHelmRenderInventory({
    chart,
    renderRevision: revision,
    completeness: options.completeness ?? 'complete',
    templates: [{ path: 'templates/resources.yaml', documents: allResources }],
    validation: { chart, renderRevision: revision, report: [] },
  });
  return {
    inventory,
    workloadsComplete: true,
    workloads,
    budgets: budgets.map((budget) => ({
      ...budget,
      apiVersion: budget.apiVersion ?? budget.resource.apiVersion,
    })),
  };
};
const compare = (before: ReturnType<typeof render>, after: ReturnType<typeof render>) =>
  compareHelmPdbSelectorCoverage({
    before,
    after,
    renderContext: { before: 'values-v1', after: 'values-v1' },
  });
const budget = (selector: {
  matchLabels?: Record<string, string>;
  matchExpressions?: unknown[];
}) => ({
  resource: budgetResource(),
  selector,
});

describe('Helm PDB selector coverage', () => {
  it('reports a lost match from multiple matchLabels with chart resource and source identities', () => {
    const result = compare(
      render(
        'before',
        [{ resource: deployment('api'), podLabels: { app: 'api', tier: 'backend' } }],
        [budget({ matchLabels: { app: 'api', tier: 'backend' } })],
      ),
      render(
        'after',
        [{ resource: deployment('api'), podLabels: { app: 'api', tier: 'frontend' } }],
        [budget({ matchLabels: { app: 'api', tier: 'backend' } })],
      ),
    );
    expect(result.regressions).toEqual([
      {
        code: 'pdb-selector-matches-no-workloads',
        beforeChart: chart,
        afterChart: chart,
        budget: {
          apiVersion: 'policy/v1',
          kind: 'PodDisruptionBudget',
          name: 'api-pdb',
          namespace: 'demo',
        },
        beforeSource: { templatePath: 'templates/resources.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/resources.yaml', documentIndex: 1 },
        previouslyMatchedWorkloads: [
          {
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            name: 'api',
            namespace: 'demo',
            beforeSource: { templatePath: 'templates/resources.yaml', documentIndex: 0 },
            afterSource: { templatePath: 'templates/resources.yaml', documentIndex: 0 },
          },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('does not count cross-namespace lookalikes as selector matches', () => {
    const result = compare(
      render(
        'before',
        [{ resource: deployment('api'), podLabels: { app: 'api' } }],
        [budget({ matchLabels: { app: 'api' } })],
      ),
      render(
        'after',
        [
          { resource: deployment('api'), podLabels: { app: 'changed' } },
          { resource: deployment('other-api', 'other'), podLabels: { app: 'api' } },
        ],
        [budget({ matchLabels: { app: 'api' } })],
      ),
    );
    expect(result.regressions).toHaveLength(1);
    expect(result.regressions[0]!.previouslyMatchedWorkloads).toHaveLength(1);
  });

  it('keeps the budget covered when another workload still matches', () => {
    const selector = { matchLabels: { app: 'api' } };
    const result = compare(
      render(
        'before',
        [
          { resource: deployment('api'), podLabels: { app: 'api' } },
          { resource: deployment('api-worker'), podLabels: { app: 'api' } },
        ],
        [budget(selector)],
      ),
      render(
        'after',
        [
          { resource: deployment('api'), podLabels: { app: 'changed' } },
          { resource: deployment('api-worker'), podLabels: { app: 'api' } },
        ],
        [budget(selector)],
      ),
    );
    expect(result.regressions).toEqual([]);
  });

  it('ignores resource reordering and unchanged misses', () => {
    const selector = { matchLabels: { app: 'api' } };
    const result = compare(
      render(
        'before',
        [
          { resource: deployment('api'), podLabels: { app: 'api' } },
          { resource: deployment('other'), podLabels: { app: 'other' } },
        ],
        [budget(selector)],
      ),
      render(
        'after',
        [
          { resource: deployment('other'), podLabels: { app: 'other' } },
          { resource: deployment('api'), podLabels: { app: 'api' } },
        ],
        [budget(selector)],
      ),
    );
    expect(result.regressions).toEqual([]);
    const miss = compare(
      render(
        'before',
        [{ resource: deployment('api'), podLabels: { app: 'other' } }],
        [budget(selector)],
      ),
      render(
        'after',
        [{ resource: deployment('api'), podLabels: { app: 'other' } }],
        [budget(selector)],
      ),
    );
    expect(miss.regressions).toEqual([]);
  });

  it('leaves incomplete renders, expression selectors and empty selectors inconclusive or unevaluated', () => {
    const workload = [{ resource: deployment('api'), podLabels: { app: 'api' } }];
    const completeBudget = [budget({ matchLabels: { app: 'api' } })];
    expect(
      compare(
        render('before', workload, completeBudget),
        render('after', workload, completeBudget, { completeness: 'incomplete' }),
      ).diagnostics,
    ).toEqual([{ code: 'render-unavailable', evidenceLevel: 'static_tool' }]);
    const incompleteWorkloads = render('after', workload, completeBudget);
    const incompleteRelationships = { ...incompleteWorkloads, workloadsComplete: false };
    expect(
      compare(render('before', workload, completeBudget), incompleteRelationships).diagnostics,
    ).toEqual([{ code: 'workload-inventory-incomplete', evidenceLevel: 'static_tool' }]);
    for (const selector of [
      {
        matchLabels: { app: 'api' },
        matchExpressions: [{ key: 'track', operator: 'In', values: ['stable'] }],
      },
      { matchLabels: {} },
    ]) {
      expect(
        compare(
          render('before', workload, [budget(selector)]),
          render('after', workload, [budget(selector)]),
        ).regressions,
      ).toEqual([]);
    }
  });

  it('returns an ambiguity diagnostic for duplicate resource identities', () => {
    const workload = [{ resource: deployment('api'), podLabels: { app: 'api' } }];
    const result = compare(
      render('before', workload, [budget({ matchLabels: { app: 'api' } })]),
      render('after', workload, [budget({ matchLabels: { app: 'api' } })], { duplicate: true }),
    );
    expect(result).toMatchObject({
      regressions: [],
      diagnostics: [{ code: 'ambiguous-resource-identity', evidenceLevel: 'static_tool' }],
    });
  });
});

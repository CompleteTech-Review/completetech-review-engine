import { describe, expect, it } from 'vitest';
import {
  projectDbtExposureRetentionFit,
  type DbtExposureRetentionFitInput,
} from '../src/dbt-exposure-retention-fit.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const exposure = (inventoryId: string, exposureId: string, modelIds: string[]) => ({
  inventoryId,
  exposureId,
  modelIds,
});

const run = (input: DbtExposureRetentionFitInput) => projectDbtExposureRetentionFit(input);

describe('dbt exposure retention fit', () => {
  it('flags newly reachable materializations exceeding two sources with different limits', () => {
    const result = run({
      inventoryId: 'inventory.head',
      nodes: [model('model.pkg.mart', ['source.pkg.short', 'source.pkg.long'])],
      sources: [source('source.pkg.short'), source('source.pkg.long')],
      exposures: [exposure('inventory.head', 'exposure.pkg.dashboard', ['model.pkg.mart'])],
      materializations: [
        {
          inventoryId: 'inventory.head',
          modelId: 'model.pkg.mart',
          kind: 'table',
          retentionDays: 90,
        },
      ],
      sourceRetentionRequirements: [
        {
          inventoryId: 'inventory.head',
          sourceId: 'source.pkg.short',
          classificationIds: ['pii'],
          maxRetentionDays: 30,
        },
        {
          inventoryId: 'inventory.head',
          sourceId: 'source.pkg.long',
          classificationIds: ['financial'],
          maxRetentionDays: 365,
        },
      ],
    });

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.status).toBe('exceeds');
    expect(result.incomplete).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(result.witnesses).toEqual([
      {
        exposureId: 'exposure.pkg.dashboard',
        materializationId: 'model.pkg.mart',
        sourceId: 'source.pkg.short',
        nodeIds: ['exposure.pkg.dashboard', 'model.pkg.mart', 'source.pkg.short'],
        pathCount: 1,
        materializationKind: 'table',
        retentionDays: 90,
        maxRetentionDays: 30,
        classificationIds: ['pii'],
        classificationInventoryId: 'inventory.head',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('groups duplicate paths through a shared model deterministically', () => {
    const nodes = [
      model('model.pkg.top', ['model.pkg.z_branch', 'model.pkg.a_branch']),
      model('model.pkg.z_branch', ['model.pkg.shared']),
      model('model.pkg.a_branch', ['model.pkg.shared']),
      model('model.pkg.shared', ['source.pkg.customer']),
    ];
    const input: DbtExposureRetentionFitInput = {
      inventoryId: 'inventory.head',
      nodes,
      sources: [source('source.pkg.customer')],
      exposures: [
        exposure('inventory.head', 'exposure.pkg.beta', ['model.pkg.top']),
        exposure('inventory.head', 'exposure.pkg.alpha', ['model.pkg.top']),
      ],
      materializations: [
        { inventoryId: 'inventory.head', modelId: 'model.pkg.top', kind: 'view' },
        { inventoryId: 'inventory.head', modelId: 'model.pkg.z_branch', kind: 'ephemeral' },
        { inventoryId: 'inventory.head', modelId: 'model.pkg.a_branch', kind: 'ephemeral' },
        {
          inventoryId: 'inventory.head',
          modelId: 'model.pkg.shared',
          kind: 'table',
          retentionDays: 120,
        },
      ],
      sourceRetentionRequirements: [
        {
          inventoryId: 'inventory.head',
          sourceId: 'source.pkg.customer',
          classificationIds: ['restricted', 'pii'],
          maxRetentionDays: 30,
        },
      ],
    };

    const result = run(input);
    expect(result.status).toBe('exceeds');
    expect(result.witnesses).toHaveLength(2);
    expect(result.witnesses.map((w) => w.exposureId)).toEqual([
      'exposure.pkg.alpha',
      'exposure.pkg.beta',
    ]);
    expect(result.witnesses[0]?.nodeIds).toEqual([
      'exposure.pkg.alpha',
      'model.pkg.top',
      'model.pkg.a_branch',
      'model.pkg.shared',
      'source.pkg.customer',
    ]);
    expect(result.witnesses[0]?.pathCount).toBe(2);
    expect(result.witnesses[0]?.classificationIds).toEqual(['pii', 'restricted']);

    // Input order must not affect output order or chosen witness path.
    const reversed = run({
      ...input,
      nodes: [...nodes].reverse(),
      exposures: [...input.exposures].reverse(),
    });
    expect(reversed).toEqual(result);
  });

  it('passes through a view to evaluate an upstream table', () => {
    const result = run({
      inventoryId: 'inventory.head',
      nodes: [
        model('model.pkg.presentation_view', ['model.pkg.base_table']),
        model('model.pkg.base_table', ['source.pkg.events']),
      ],
      sources: [source('source.pkg.events')],
      exposures: [exposure('inventory.head', 'exposure.pkg.bi', ['model.pkg.presentation_view'])],
      materializations: [
        {
          inventoryId: 'inventory.head',
          modelId: 'model.pkg.presentation_view',
          kind: 'view',
          retentionDays: 999,
        },
        {
          inventoryId: 'inventory.head',
          modelId: 'model.pkg.base_table',
          kind: 'incremental',
          retentionDays: 60,
        },
      ],
      sourceRetentionRequirements: [
        {
          inventoryId: 'inventory.head',
          sourceId: 'source.pkg.events',
          classificationIds: ['pii'],
          maxRetentionDays: 30,
        },
      ],
    });

    expect(result.status).toBe('exceeds');
    expect(result.witnesses).toHaveLength(1);
    expect(result.witnesses[0]).toMatchObject({
      exposureId: 'exposure.pkg.bi',
      materializationId: 'model.pkg.base_table',
      materializationKind: 'incremental',
      sourceId: 'source.pkg.events',
      nodeIds: [
        'exposure.pkg.bi',
        'model.pkg.presentation_view',
        'model.pkg.base_table',
        'source.pkg.events',
      ],
    });
  });

  it('detects an exposure redirected to a retained copy relative to baseline', () => {
    const nodes = [
      model('model.pkg.ephemeral_live', ['source.pkg.customer']),
      model('model.pkg.retained_copy', ['source.pkg.customer']),
      model('model.pkg.existing_table', ['source.pkg.customer']),
    ];
    const sources = [source('source.pkg.customer')];
    const materializations = [
      {
        inventoryId: 'inventory.head',
        modelId: 'model.pkg.ephemeral_live',
        kind: 'ephemeral' as const,
      },
      {
        inventoryId: 'inventory.head',
        modelId: 'model.pkg.retained_copy',
        kind: 'table' as const,
        retentionDays: 180,
      },
      {
        inventoryId: 'inventory.head',
        modelId: 'model.pkg.existing_table',
        kind: 'table' as const,
        retentionDays: 180,
      },
    ];
    const baselineMaterializations = materializations.map((m) => ({
      ...m,
      inventoryId: 'inventory.base',
    }));

    const result = run({
      inventoryId: 'inventory.head',
      nodes,
      sources,
      exposures: [
        exposure('inventory.head', 'exposure.pkg.redirected', ['model.pkg.retained_copy']),
        exposure('inventory.head', 'exposure.pkg.unchanged', ['model.pkg.existing_table']),
      ],
      materializations,
      sourceRetentionRequirements: [
        {
          inventoryId: 'inventory.head',
          sourceId: 'source.pkg.customer',
          classificationIds: ['pii'],
          maxRetentionDays: 30,
        },
      ],
      baseline: {
        inventoryId: 'inventory.base',
        nodes,
        sources,
        exposures: [
          exposure('inventory.base', 'exposure.pkg.redirected', ['model.pkg.ephemeral_live']),
          exposure('inventory.base', 'exposure.pkg.unchanged', ['model.pkg.existing_table']),
        ],
        materializations: baselineMaterializations,
      },
    });

    expect(result.status).toBe('exceeds');
    expect(result.witnesses.map((w) => [w.exposureId, w.materializationId])).toEqual([
      ['exposure.pkg.redirected', 'model.pkg.retained_copy'],
    ]);
  });

  it('detects a model transitioning from view to table relative to baseline', () => {
    const nodes = [model('model.pkg.stage', ['source.pkg.customer'])];
    const sources = [source('source.pkg.customer')];
    const exposures = [exposure('inventory.head', 'exposure.pkg.app', ['model.pkg.stage'])];

    const result = run({
      inventoryId: 'inventory.head',
      nodes,
      sources,
      exposures,
      materializations: [
        {
          inventoryId: 'inventory.head',
          modelId: 'model.pkg.stage',
          kind: 'table',
          retentionDays: 45,
        },
      ],
      sourceRetentionRequirements: [
        {
          inventoryId: 'inventory.head',
          sourceId: 'source.pkg.customer',
          classificationIds: ['pii'],
          maxRetentionDays: 30,
        },
      ],
      baseline: {
        inventoryId: 'inventory.base',
        nodes,
        sources,
        exposures: [exposure('inventory.base', 'exposure.pkg.app', ['model.pkg.stage'])],
        materializations: [
          {
            inventoryId: 'inventory.base',
            modelId: 'model.pkg.stage',
            kind: 'view',
          },
        ],
      },
    });

    expect(result.status).toBe('exceeds');
    expect(result.witnesses).toHaveLength(1);
    expect(result.witnesses[0]?.materializationId).toBe('model.pkg.stage');
  });

  it('treats exact retention equality as within limit', () => {
    const result = run({
      inventoryId: 'inventory.head',
      nodes: [model('model.pkg.mart', ['source.pkg.customer'])],
      sources: [source('source.pkg.customer')],
      exposures: [exposure('inventory.head', 'exposure.pkg.report', ['model.pkg.mart'])],
      materializations: [
        {
          inventoryId: 'inventory.head',
          modelId: 'model.pkg.mart',
          kind: 'table',
          retentionDays: 30,
        },
      ],
      sourceRetentionRequirements: [
        {
          inventoryId: 'inventory.head',
          sourceId: 'source.pkg.customer',
          classificationIds: ['pii'],
          maxRetentionDays: 30,
        },
      ],
    });

    expect(result.status).toBe('within-limit');
    expect(result.incomplete).toBe(false);
    expect(result.witnesses).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports cycles and incomplete lineage as inconclusive without inventing retention rules', () => {
    const result = run({
      inventoryId: 'inventory.head',
      nodes: [
        model('model.pkg.a', ['model.pkg.b', 'model.pkg.missing_dep']),
        model('model.pkg.b', ['model.pkg.a']),
        { unique_id: 'model.pkg.incomplete', resource_type: 'model' },
        model('model.pkg.unknown_limits', ['source.pkg.unbounded']),
      ],
      sources: [source('source.pkg.unbounded')],
      exposures: [
        exposure('inventory.head', 'exposure.pkg.cyclic', [
          'model.pkg.a',
          'model.pkg.incomplete',
          'model.pkg.unknown_limits',
        ]),
      ],
      materializations: [
        { inventoryId: 'inventory.head', modelId: 'model.pkg.a', kind: 'view' },
        { inventoryId: 'inventory.head', modelId: 'model.pkg.b', kind: 'view' },
        { inventoryId: 'inventory.head', modelId: 'model.pkg.incomplete', kind: 'view' },
        { inventoryId: 'inventory.head', modelId: 'model.pkg.unknown_limits', kind: 'table' },
      ],
      sourceRetentionRequirements: [
        {
          inventoryId: 'inventory.head',
          sourceId: 'source.pkg.unbounded',
          classificationIds: ['pii'],
        },
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.incomplete).toBe(true);
    expect(result.witnesses).toEqual([]);
    const codes = new Set(result.diagnostics.map((d) => d.code));
    expect(codes.has('cycle')).toBe(true);
    expect(codes.has('incomplete-input')).toBe(true);
    expect(codes.has('unresolved-node')).toBe(true);
    expect(codes.has('missing-materialization-retention')).toBe(true);
    expect(codes.has('missing-source-retention')).toBe(true);
  });

  it('marks missing materialization metadata as inconclusive instead of assuming ephemeral', () => {
    const result = run({
      inventoryId: 'inventory.head',
      nodes: [model('model.pkg.mart', ['source.pkg.customer'])],
      sources: [source('source.pkg.customer')],
      exposures: [exposure('inventory.head', 'exposure.pkg.report', ['model.pkg.mart'])],
      materializations: [],
      sourceRetentionRequirements: [
        {
          inventoryId: 'inventory.head',
          sourceId: 'source.pkg.customer',
          classificationIds: ['pii'],
          maxRetentionDays: 30,
        },
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.incomplete).toBe(true);
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-materialization-metadata',
        exposureId: 'exposure.pkg.report',
        modelId: 'model.pkg.mart',
      },
    ]);
  });

  it('rejects cross-inventory records, duplicates, negative retention, and oversized inputs', () => {
    const base: DbtExposureRetentionFitInput = {
      inventoryId: 'inventory.head',
      nodes: [model('model.pkg.mart', ['source.pkg.customer'])],
      sources: [source('source.pkg.customer')],
      exposures: [exposure('inventory.head', 'exposure.pkg.report', ['model.pkg.mart'])],
      materializations: [
        {
          inventoryId: 'inventory.head',
          modelId: 'model.pkg.mart',
          kind: 'table',
          retentionDays: 60,
        },
      ],
      sourceRetentionRequirements: [
        {
          inventoryId: 'inventory.head',
          sourceId: 'source.pkg.customer',
          classificationIds: ['pii'],
          maxRetentionDays: 30,
        },
      ],
    };

    expect(() =>
      run({
        ...base,
        exposures: [exposure('other', 'exposure.pkg.report', ['model.pkg.mart'])],
      }),
    ).toThrow();

    expect(() =>
      run({
        ...base,
        materializations: [...base.materializations, ...base.materializations],
      }),
    ).toThrow();

    expect(() =>
      run({
        ...base,
        materializations: [{ ...base.materializations[0]!, retentionDays: -1 }],
      }),
    ).toThrow();

    expect(() =>
      run({
        ...base,
        sourceRetentionRequirements: [
          { ...base.sourceRetentionRequirements[0]!, maxRetentionDays: Number.NaN },
        ],
      }),
    ).toThrow();

    expect(() =>
      run({
        ...base,
        exposures: Array.from({ length: 5001 }, (_, i) =>
          exposure('inventory.head', `exposure.pkg.${i}`, ['model.pkg.mart']),
        ),
      }),
    ).toThrow();
  });
});

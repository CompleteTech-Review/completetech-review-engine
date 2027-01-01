import { describe, expect, it } from 'vitest';
import {
  DBT_MODEL_VERSION_LINKS_VERSION,
  reviewDbtModelVersionLinks,
  type DbtModelVersionLinksInput,
  type DbtModelVersionManifest,
  type DbtVersionedModelNode,
} from '../src/dbt-model-version-links.js';

const CORRESPONDENCE = {
  project_id: 'analytics',
  target_id: 'prod',
  base_revision: 'rev-base',
  head_revision: 'rev-head',
} as const;

const model = (
  unique_id: string,
  package_name: string,
  name: string,
  overrides: Partial<DbtVersionedModelNode> = {},
): DbtVersionedModelNode => ({
  unique_id,
  resource_type: 'model',
  package_name,
  name,
  depends_on: { nodes: [] },
  ...overrides,
});

const manifest = (
  revision: string,
  nodes: readonly DbtVersionedModelNode[],
  sources: readonly { readonly unique_id: string }[] = [],
  overrides: Partial<DbtModelVersionManifest> = {},
): DbtModelVersionManifest => ({
  project_id: CORRESPONDENCE.project_id,
  target_id: CORRESPONDENCE.target_id,
  revision,
  nodes,
  sources,
  ...overrides,
});

const review = (
  base: DbtModelVersionManifest,
  head: DbtModelVersionManifest,
  correspondence = CORRESPONDENCE,
) => reviewDbtModelVersionLinks({ correspondence, base, head } as DbtModelVersionLinksInput);

describe('dbt model version links review', () => {
  it('identifies consumers pinned to a removed model version', () => {
    const base = manifest('rev-base', [
      model('model.alpha.orders.v1', 'alpha', 'orders', { version: '1', latest_version: '2' }),
      model('model.alpha.orders.v2', 'alpha', 'orders', { version: '2', latest_version: '2' }),
      model('model.alpha.dashboard', 'alpha', 'dashboard', {
        depends_on: { nodes: ['model.alpha.orders.v1'] },
        refs: [
          {
            package_name: 'alpha',
            name: 'orders',
            version: '1',
            resolved_node_id: 'model.alpha.orders.v1',
          },
        ],
      }),
    ]);
    const head = manifest('rev-head', [
      model('model.alpha.orders.v2', 'alpha', 'orders', { version: '2', latest_version: '2' }),
      model('model.alpha.dashboard', 'alpha', 'dashboard', {
        depends_on: { nodes: ['model.alpha.orders.v1'] },
        refs: [
          {
            package_name: 'alpha',
            name: 'orders',
            version: '1',
            resolved_node_id: 'model.alpha.orders.v1',
          },
        ],
      }),
    ]);

    const result = review(base, head);
    expect(result.validatorVersion).toBe(DBT_MODEL_VERSION_LINKS_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.observations).toEqual([
      {
        kind: 'pinned-version-removed',
        consumer_id: 'model.alpha.dashboard',
        consumer_package_name: 'alpha',
        package_name: 'alpha',
        model_name: 'orders',
        pinned_version: '1',
        previous_node_id: 'model.alpha.orders.v1',
        current_latest_version: '2',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unresolved-node',
        side: 'head',
        consumer_id: 'model.alpha.dashboard',
        node_id: 'model.alpha.orders.v1',
        package_name: 'alpha',
        model_name: 'orders',
        version: '1',
      },
    ]);
  });

  it('flags unpinned consumers when latest version changes and leaves pinned consumers alone when old version is retained', () => {
    const base = manifest('rev-base', [
      model('model.alpha.orders.v1', 'alpha', 'orders', { version: '1', latest_version: '1' }),
      model('model.alpha.pinned', 'alpha', 'pinned', {
        depends_on: { nodes: ['model.alpha.orders.v1'] },
        refs: [{ package_name: 'alpha', name: 'orders', version: '1' }],
      }),
      model('model.alpha.unpinned', 'alpha', 'unpinned', {
        depends_on: { nodes: ['model.alpha.orders.v1'] },
        refs: [{ package_name: 'alpha', name: 'orders' }],
      }),
    ]);
    const head = manifest('rev-head', [
      model('model.alpha.orders.v1', 'alpha', 'orders', { version: '1', latest_version: '2' }),
      model('model.alpha.orders.v2', 'alpha', 'orders', { version: '2', latest_version: '2' }),
      model('model.alpha.pinned', 'alpha', 'pinned', {
        depends_on: { nodes: ['model.alpha.orders.v1'] },
        refs: [{ package_name: 'alpha', name: 'orders', version: '1' }],
      }),
      model('model.alpha.unpinned', 'alpha', 'unpinned', {
        depends_on: { nodes: ['model.alpha.orders.v2'] },
        refs: [{ package_name: 'alpha', name: 'orders' }],
      }),
    ]);

    const result = review(base, head);
    expect(result.observations).toEqual([
      {
        kind: 'latest-version-changed',
        consumer_id: 'model.alpha.unpinned',
        consumer_package_name: 'alpha',
        package_name: 'alpha',
        model_name: 'orders',
        previous_version: '1',
        previous_node_id: 'model.alpha.orders.v1',
        current_version: '2',
        current_node_id: 'model.alpha.orders.v2',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps two packages with the same model name distinct', () => {
    const base = manifest('rev-base', [
      model('model.alpha.orders.v1', 'alpha', 'orders', { version: '1', latest_version: '1' }),
      model('model.beta.orders.v1', 'beta', 'orders', { version: '1', latest_version: '1' }),
      model('model.alpha.report', 'alpha', 'report', {
        depends_on: { nodes: ['model.alpha.orders.v1'] },
        refs: [{ name: 'orders' }],
      }),
      model('model.beta.report', 'beta', 'report', {
        depends_on: { nodes: ['model.beta.orders.v1'] },
        refs: [{ name: 'orders' }],
      }),
      model('model.gamma.cross', 'gamma', 'cross', {
        depends_on: { nodes: ['model.alpha.orders.v1'] },
        refs: [{ package_name: 'alpha', name: 'orders' }],
      }),
    ]);
    const head = manifest('rev-head', [
      model('model.alpha.orders.v1', 'alpha', 'orders', { version: '1', latest_version: '2' }),
      model('model.alpha.orders.v2', 'alpha', 'orders', { version: '2', latest_version: '2' }),
      model('model.beta.orders.v1', 'beta', 'orders', { version: '1', latest_version: '1' }),
      model('model.alpha.report', 'alpha', 'report', {
        depends_on: { nodes: ['model.alpha.orders.v2'] },
        refs: [{ name: 'orders' }],
      }),
      model('model.beta.report', 'beta', 'report', {
        depends_on: { nodes: ['model.beta.orders.v1'] },
        refs: [{ name: 'orders' }],
      }),
      model('model.gamma.cross', 'gamma', 'cross', {
        depends_on: { nodes: ['model.alpha.orders.v2'] },
        refs: [{ package_name: 'alpha', name: 'orders' }],
      }),
    ]);

    const result = review(base, head);
    expect(result.observations.map((o) => [o.consumer_id, o.package_name, o.model_name])).toEqual([
      ['model.alpha.report', 'alpha', 'orders'],
      ['model.gamma.cross', 'alpha', 'orders'],
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('supports parallel versions without spurious findings when unchanged', () => {
    const nodes = [
      model('model.alpha.orders.v1', 'alpha', 'orders', { version: '1', latest_version: '2' }),
      model('model.alpha.orders.v2', 'alpha', 'orders', { version: '2', latest_version: '2' }),
      model('model.alpha.legacy_app', 'alpha', 'legacy_app', {
        depends_on: { nodes: ['model.alpha.orders.v1'] },
        refs: [{ package_name: 'alpha', name: 'orders', version: '1' }],
      }),
      model('model.alpha.modern_app', 'alpha', 'modern_app', {
        depends_on: { nodes: ['model.alpha.orders.v2'] },
        refs: [{ package_name: 'alpha', name: 'orders', version: '2' }],
      }),
      model('model.alpha.latest_app', 'alpha', 'latest_app', {
        depends_on: { nodes: ['model.alpha.orders.v2'] },
        refs: [{ package_name: 'alpha', name: 'orders' }],
      }),
    ];
    const result = review(manifest('rev-base', nodes), manifest('rev-head', nodes));
    expect(result.observations).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes an intentionally disabled node from an unresolved node', () => {
    const base = manifest('rev-base', [
      model('model.alpha.orders.v1', 'alpha', 'orders', {
        version: '1',
        latest_version: '2',
        enabled: true,
      }),
      model('model.alpha.orders.v2', 'alpha', 'orders', {
        version: '2',
        latest_version: '2',
        enabled: true,
      }),
      model('model.alpha.pinned_disabled', 'alpha', 'pinned_disabled', {
        enabled: true,
        depends_on: { nodes: ['model.alpha.orders.v1'] },
        refs: [{ package_name: 'alpha', name: 'orders', version: '1' }],
      }),
      model('model.alpha.pinned_missing', 'alpha', 'pinned_missing', {
        enabled: true,
        depends_on: { nodes: ['model.alpha.ghost'] },
        refs: [
          {
            package_name: 'alpha',
            name: 'ghost',
            version: '9',
            resolved_node_id: 'model.alpha.ghost',
          },
        ],
      }),
    ]);
    const head = manifest('rev-head', [
      model('model.alpha.orders.v1', 'alpha', 'orders', {
        version: '1',
        latest_version: '2',
        enabled: false,
      }),
      model('model.alpha.orders.v2', 'alpha', 'orders', {
        version: '2',
        latest_version: '2',
        enabled: true,
      }),
      model('model.alpha.pinned_disabled', 'alpha', 'pinned_disabled', {
        enabled: true,
        depends_on: { nodes: ['model.alpha.orders.v1'] },
        refs: [{ package_name: 'alpha', name: 'orders', version: '1' }],
      }),
      model('model.alpha.pinned_missing', 'alpha', 'pinned_missing', {
        enabled: true,
        depends_on: { nodes: ['model.alpha.ghost'] },
        refs: [
          {
            package_name: 'alpha',
            name: 'ghost',
            version: '9',
            resolved_node_id: 'model.alpha.ghost',
          },
        ],
      }),
    ]);

    const result = review(base, head);
    expect(result.observations).toEqual([
      {
        kind: 'pinned-version-disabled',
        consumer_id: 'model.alpha.pinned_disabled',
        consumer_package_name: 'alpha',
        package_name: 'alpha',
        model_name: 'orders',
        pinned_version: '1',
        node_id: 'model.alpha.orders.v1',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'disabled-node',
        side: 'head',
        consumer_id: 'model.alpha.pinned_disabled',
        node_id: 'model.alpha.orders.v1',
        package_name: 'alpha',
        model_name: 'orders',
        version: '1',
      },
      {
        code: 'unresolved-node',
        side: 'base',
        consumer_id: 'model.alpha.pinned_missing',
        node_id: 'model.alpha.ghost',
        package_name: 'alpha',
        model_name: 'pinned_missing',
      },
      {
        code: 'unresolved-node',
        side: 'head',
        consumer_id: 'model.alpha.pinned_missing',
        node_id: 'model.alpha.ghost',
        package_name: 'alpha',
        model_name: 'ghost',
        version: '9',
      },
    ]);
  });

  it('reports ambiguous latest metadata and suppresses latest-version-changed observations', () => {
    const base = manifest('rev-base', [
      model('model.alpha.orders.v1', 'alpha', 'orders', { version: '1', latest_version: '1' }),
      model('model.alpha.unpinned', 'alpha', 'unpinned', {
        depends_on: { nodes: ['model.alpha.orders.v1'] },
        refs: [{ package_name: 'alpha', name: 'orders' }],
      }),
    ]);
    const head = manifest('rev-head', [
      model('model.alpha.orders.v1', 'alpha', 'orders', { version: '1', latest_version: '1' }),
      model('model.alpha.orders.v2', 'alpha', 'orders', { version: '2', latest_version: '2' }),
      model('model.alpha.unpinned', 'alpha', 'unpinned', {
        depends_on: { nodes: ['model.alpha.orders.v2'] },
        refs: [{ package_name: 'alpha', name: 'orders' }],
      }),
    ]);

    const result = review(base, head);
    expect(result.observations).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-latest-version',
        side: 'head',
        package_name: 'alpha',
        model_name: 'orders',
        candidate_versions: ['1', '2'],
      },
    ]);
  });

  it('reports ambiguous latest metadata when latest_version points to a missing version or is omitted with multiple versions', () => {
    const base = manifest('rev-base', [
      model('model.alpha.a.v1', 'alpha', 'a', { version: '1', latest_version: '3' }),
      model('model.alpha.b.v1', 'alpha', 'b', { version: '1' }),
      model('model.alpha.b.v2', 'alpha', 'b', { version: '2' }),
    ]);
    const head = manifest('rev-head', [
      model('model.alpha.a.v1', 'alpha', 'a', { version: '1', latest_version: '1' }),
      model('model.alpha.b.v1', 'alpha', 'b', { version: '1', latest_version: '2' }),
      model('model.alpha.b.v2', 'alpha', 'b', { version: '2', latest_version: '2' }),
    ]);

    const result = review(base, head);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-latest-version',
        side: 'base',
        package_name: 'alpha',
        model_name: 'a',
        candidate_versions: ['1', '3'],
      },
      {
        code: 'ambiguous-latest-version',
        side: 'base',
        package_name: 'alpha',
        model_name: 'b',
        candidate_versions: ['1', '2'],
      },
    ]);
  });

  it('reports incomplete graphs and recognizes declared sources without false unresolved diagnostics', () => {
    const base = manifest(
      'rev-base',
      [
        model('model.alpha.with_source', 'alpha', 'with_source', {
          depends_on: { nodes: ['source.alpha.raw_orders'] },
        }),
        {
          unique_id: 'model.alpha.incomplete',
          resource_type: 'model',
          package_name: 'alpha',
          name: 'incomplete',
        },
        model('model.alpha.unresolved', 'alpha', 'unresolved', {
          depends_on: { nodes: ['source.alpha.missing'] },
        }),
      ],
      [{ unique_id: 'source.alpha.raw_orders' }],
    );
    const head = manifest(
      'rev-head',
      [
        model('model.alpha.with_source', 'alpha', 'with_source', {
          depends_on: { nodes: ['source.alpha.raw_orders'] },
        }),
        {
          unique_id: 'model.alpha.incomplete',
          resource_type: 'model',
          package_name: 'alpha',
          name: 'incomplete',
        },
        model('model.alpha.unresolved', 'alpha', 'unresolved', {
          depends_on: { nodes: ['source.alpha.missing'] },
        }),
      ],
      [{ unique_id: 'source.alpha.raw_orders' }],
    );

    const result = review(base, head);
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-input',
        side: 'base',
        consumer_id: 'model.alpha.incomplete',
        package_name: 'alpha',
        model_name: 'incomplete',
      },
      {
        code: 'incomplete-input',
        side: 'head',
        consumer_id: 'model.alpha.incomplete',
        package_name: 'alpha',
        model_name: 'incomplete',
      },
      {
        code: 'unresolved-node',
        side: 'base',
        consumer_id: 'model.alpha.unresolved',
        node_id: 'source.alpha.missing',
        package_name: 'alpha',
        model_name: 'unresolved',
      },
      {
        code: 'unresolved-node',
        side: 'head',
        consumer_id: 'model.alpha.unresolved',
        node_id: 'source.alpha.missing',
        package_name: 'alpha',
        model_name: 'unresolved',
      },
    ]);
    expect(result.observations).toEqual([]);
  });

  it('produces deterministic output regardless of input node ordering', () => {
    const ordersV1 = model('model.alpha.orders.v1', 'alpha', 'orders', {
      version: '1',
      latest_version: '2',
    });
    const ordersV2 = model('model.alpha.orders.v2', 'alpha', 'orders', {
      version: '2',
      latest_version: '2',
    });
    const consumerA = model('model.alpha.a', 'alpha', 'a', {
      depends_on: { nodes: ['model.alpha.orders.v1'] },
      refs: [{ package_name: 'alpha', name: 'orders', version: '1' }],
    });
    const consumerB = model('model.alpha.b', 'alpha', 'b', {
      depends_on: { nodes: ['model.alpha.orders.v1'] },
      refs: [{ package_name: 'alpha', name: 'orders', version: '1' }],
    });
    const base = manifest('rev-base', [ordersV1, ordersV2, consumerB, consumerA]);
    const head1 = manifest('rev-head', [ordersV2, consumerB, consumerA]);
    const head2 = manifest('rev-head', [consumerA, ordersV2, consumerB]);
    expect(review(base, head1)).toEqual(review(base, head2));
  });

  it('rejects mismatched revision correspondence, duplicate identities, invalid ids, and oversized inputs', () => {
    const emptyBase = manifest('rev-base', []);
    const emptyHead = manifest('rev-head', []);

    expect(() => review(emptyBase, manifest('rev-head', [], [], { project_id: 'other' }))).toThrow(
      'invalid dbt revision correspondence',
    );
    expect(() => review(emptyBase, manifest('rev-head', [], [], { target_id: 'staging' }))).toThrow(
      'invalid dbt revision correspondence',
    );
    expect(() => review(emptyBase, manifest('wrong-rev', []))).toThrow(
      'invalid dbt revision correspondence',
    );
    expect(() =>
      review(
        manifest('rev-base', [
          model('model.alpha.orders.v1', 'alpha', 'orders', { version: '1' }),
          model('model.alpha.orders.v1-dup', 'alpha', 'orders', { version: '1' }),
        ]),
        emptyHead,
      ),
    ).toThrow('invalid dbt version link input');
    expect(() =>
      review(manifest('rev-base', [model('bad id', 'alpha', 'orders')]), emptyHead),
    ).toThrow('invalid dbt version link input');
    expect(() =>
      review(
        manifest(
          'rev-base',
          Array.from({ length: 5001 }, (_, i) => model(`model.alpha.m${i}`, 'alpha', `m${i}`)),
        ),
        emptyHead,
      ),
    ).toThrow('invalid dbt version link input');
  });
});

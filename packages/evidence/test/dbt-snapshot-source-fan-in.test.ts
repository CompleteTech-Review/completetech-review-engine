import { describe, expect, it } from 'vitest';
import {
  DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS,
  DBT_SNAPSHOT_SOURCE_FAN_IN_VERSION,
  detectDbtSnapshotSourceFanIn,
  type DbtSnapshotSourceFanInInput,
} from '../src/dbt-snapshot-source-fan-in.js';

const snapshotNode = (unique_id: string, dependsOn: readonly string[]) => ({
  unique_id,
  resource_type: 'snapshot' as const,
  depends_on: { nodes: [...dependsOn] },
});

const modelNode = (unique_id: string, dependsOn: readonly string[]) => ({
  unique_id,
  resource_type: 'model' as const,
  depends_on: { nodes: [...dependsOn] },
});

const baseInput = (): DbtSnapshotSourceFanInInput => ({
  snapshotIds: ['snapshot.pkg.orders'],
  before: {
    nodes: [
      snapshotNode('snapshot.pkg.orders', ['model.pkg.stg_orders']),
      modelNode('model.pkg.stg_orders', ['source.crm.orders']),
    ],
    sources: [{ unique_id: 'source.crm.orders' }],
    snapshots: [
      {
        unique_id: 'snapshot.pkg.orders',
        unique_key: 'order_id',
        key_has_source_discriminator: false,
      },
    ],
    sourceAnnotations: [{ source_id: 'source.crm.orders', key_namespace: 'crm' }],
  },
  after: {
    nodes: [
      snapshotNode('snapshot.pkg.orders', ['model.pkg.stg_orders', 'model.pkg.stg_legacy_orders']),
      modelNode('model.pkg.stg_orders', ['source.crm.orders']),
      modelNode('model.pkg.stg_legacy_orders', ['source.erp.orders']),
    ],
    sources: [{ unique_id: 'source.crm.orders' }, { unique_id: 'source.erp.orders' }],
    snapshots: [
      {
        unique_id: 'snapshot.pkg.orders',
        unique_key: 'order_id',
        key_has_source_discriminator: false,
      },
    ],
    sourceAnnotations: [
      { source_id: 'source.crm.orders', key_namespace: 'crm' },
      { source_id: 'source.erp.orders', key_namespace: 'erp' },
    ],
  },
});

describe('detectDbtSnapshotSourceFanIn', () => {
  it('reports potential overlap with sorted source witnesses when distinct domains newly feed an undiscriminated key', () => {
    const report = detectDbtSnapshotSourceFanIn(baseInput());

    expect(report).toEqual({
      validatorVersion: DBT_SNAPSHOT_SOURCE_FAN_IN_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [
        {
          snapshot_id: 'snapshot.pkg.orders',
          unique_key: 'order_id',
          risk: 'potential-key-namespace-overlap',
          key_has_source_discriminator: false,
          before_domains: ['crm'],
          after_domains: ['crm', 'erp'],
          added_domains: ['erp'],
          source_witnesses: [
            {
              source_id: 'source.crm.orders',
              key_namespace: 'crm',
              node_ids: ['snapshot.pkg.orders', 'model.pkg.stg_orders', 'source.crm.orders'],
              newly_reachable: false,
              evidenceLevel: 'model_inferred',
            },
            {
              source_id: 'source.erp.orders',
              key_namespace: 'erp',
              node_ids: ['snapshot.pkg.orders', 'model.pkg.stg_legacy_orders', 'source.erp.orders'],
              newly_reachable: true,
              evidenceLevel: 'model_inferred',
            },
          ],
          witnesses_truncated: false,
          evidenceLevel: 'model_inferred',
        },
      ],
      findingsTruncated: false,
      diagnostics: [],
      diagnosticsTruncated: false,
    });
  });

  it('does not report when two paths reach the same physical source', () => {
    const input = baseInput();
    const report = detectDbtSnapshotSourceFanIn({
      ...input,
      after: {
        nodes: [
          snapshotNode('snapshot.pkg.orders', ['model.pkg.path_a', 'model.pkg.path_b']),
          modelNode('model.pkg.path_a', ['source.crm.orders']),
          modelNode('model.pkg.path_b', ['source.crm.orders']),
        ],
        sources: [{ unique_id: 'source.crm.orders' }],
        snapshots: input.after.snapshots,
        sourceAnnotations: [{ source_id: 'source.crm.orders', key_namespace: 'crm' }],
      },
    });

    expect(report.findings).toEqual([]);
    expect(report.diagnostics).toEqual([]);
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('does not report when multiple physical sources share the same key namespace domain', () => {
    const input = baseInput();
    const report = detectDbtSnapshotSourceFanIn({
      ...input,
      after: {
        ...input.after,
        sourceAnnotations: [
          { source_id: 'source.crm.orders', key_namespace: 'shared-orders' },
          { source_id: 'source.erp.orders', key_namespace: 'shared-orders' },
        ],
      },
    });

    expect(report.findings).toEqual([]);
    expect(report.diagnostics).toEqual([]);
  });

  it('does not report when a source discriminator is newly added to the unique key', () => {
    const input = baseInput();
    const report = detectDbtSnapshotSourceFanIn({
      ...input,
      after: {
        ...input.after,
        snapshots: [
          {
            unique_id: 'snapshot.pkg.orders',
            unique_key: 'order_id',
            key_has_source_discriminator: true,
          },
        ],
      },
    });

    expect(report.findings).toEqual([]);
    expect(report.diagnostics).toEqual([]);
  });

  it('does not report when the exact same set of distinct domains already fed the snapshot before', () => {
    const input = baseInput();
    const report = detectDbtSnapshotSourceFanIn({
      ...input,
      before: input.after,
    });

    expect(report.findings).toEqual([]);
    expect(report.diagnostics).toEqual([]);
  });

  it('reports when a third distinct domain newly feeds an already multi-domain undiscriminated snapshot', () => {
    const input = baseInput();
    const report = detectDbtSnapshotSourceFanIn({
      snapshotIds: input.snapshotIds,
      before: input.after,
      after: {
        nodes: [
          snapshotNode('snapshot.pkg.orders', [
            'model.pkg.stg_orders',
            'model.pkg.stg_legacy_orders',
            'model.pkg.stg_partner_orders',
          ]),
          modelNode('model.pkg.stg_orders', ['source.crm.orders']),
          modelNode('model.pkg.stg_legacy_orders', ['source.erp.orders']),
          modelNode('model.pkg.stg_partner_orders', ['source.partner.orders']),
        ],
        sources: [
          { unique_id: 'source.crm.orders' },
          { unique_id: 'source.erp.orders' },
          { unique_id: 'source.partner.orders' },
        ],
        snapshots: input.after.snapshots,
        sourceAnnotations: [
          { source_id: 'source.crm.orders', key_namespace: 'crm' },
          { source_id: 'source.erp.orders', key_namespace: 'erp' },
          { source_id: 'source.partner.orders', key_namespace: 'partner' },
        ],
      },
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.before_domains).toEqual(['crm', 'erp']);
    expect(report.findings[0]?.after_domains).toEqual(['crm', 'erp', 'partner']);
    expect(report.findings[0]?.added_domains).toEqual(['partner']);
  });

  it('does not report when the explicit unique key changed between before and after', () => {
    const input = baseInput();
    const report = detectDbtSnapshotSourceFanIn({
      ...input,
      after: {
        ...input.after,
        snapshots: [
          {
            unique_id: 'snapshot.pkg.orders',
            unique_key: 'source_system_order_id',
            key_has_source_discriminator: false,
          },
        ],
      },
    });

    expect(report.findings).toEqual([]);
    expect(report.diagnostics).toEqual([]);
  });

  it('suppresses findings and preserves diagnostics when lineage contains a cycle', () => {
    const input = baseInput();
    const report = detectDbtSnapshotSourceFanIn({
      ...input,
      after: {
        nodes: [
          snapshotNode('snapshot.pkg.orders', ['model.pkg.a', 'model.pkg.stg_legacy_orders']),
          modelNode('model.pkg.a', ['model.pkg.b', 'source.crm.orders']),
          modelNode('model.pkg.b', ['model.pkg.a']),
          modelNode('model.pkg.stg_legacy_orders', ['source.erp.orders']),
        ],
        sources: input.after.sources,
        snapshots: input.after.snapshots,
        sourceAnnotations: input.after.sourceAnnotations,
      },
    });

    expect(report.findings).toEqual([]);
    expect(report.diagnostics).toEqual([
      {
        side: 'after',
        code: 'cycle',
        snapshot_id: 'snapshot.pkg.orders',
        cycle: ['model.pkg.a', 'model.pkg.b', 'model.pkg.a'],
      },
    ]);
  });

  it('suppresses findings and preserves diagnostics on partial lineage (missing depends_on or unresolved node)', () => {
    const input = baseInput();
    const report = detectDbtSnapshotSourceFanIn({
      ...input,
      after: {
        nodes: [
          snapshotNode('snapshot.pkg.orders', [
            'model.pkg.stg_orders',
            'model.pkg.stg_legacy_orders',
            'model.pkg.missing',
          ]),
          { unique_id: 'model.pkg.stg_orders', resource_type: 'model' },
          modelNode('model.pkg.stg_legacy_orders', ['source.erp.orders']),
        ],
        sources: input.after.sources,
        snapshots: input.after.snapshots,
        sourceAnnotations: input.after.sourceAnnotations,
      },
    });

    expect(report.findings).toEqual([]);
    expect(report.diagnostics).toEqual([
      {
        side: 'after',
        code: 'incomplete-input',
        snapshot_id: 'snapshot.pkg.orders',
        node_id: 'model.pkg.stg_orders',
      },
      {
        side: 'after',
        code: 'unresolved-node',
        snapshot_id: 'snapshot.pkg.orders',
        node_id: 'model.pkg.missing',
      },
    ]);
  });

  it('suppresses findings and emits incomplete-annotation when key_namespace or discriminator annotations are missing', () => {
    const input = baseInput();
    const missingNamespace = detectDbtSnapshotSourceFanIn({
      ...input,
      after: {
        ...input.after,
        sourceAnnotations: [{ source_id: 'source.crm.orders', key_namespace: 'crm' }],
      },
    });

    expect(missingNamespace.findings).toEqual([]);
    expect(missingNamespace.diagnostics).toEqual([
      {
        side: 'after',
        code: 'incomplete-annotation',
        snapshot_id: 'snapshot.pkg.orders',
        source_id: 'source.erp.orders',
        detail: 'missing-key-namespace',
      },
    ]);

    const missingDiscriminator = detectDbtSnapshotSourceFanIn({
      ...input,
      after: {
        ...input.after,
        snapshots: [{ unique_id: 'snapshot.pkg.orders', unique_key: 'order_id' }],
      },
    });

    expect(missingDiscriminator.findings).toEqual([]);
    expect(missingDiscriminator.diagnostics).toEqual([
      {
        side: 'after',
        code: 'incomplete-annotation',
        snapshot_id: 'snapshot.pkg.orders',
        detail: 'missing-discriminator-annotation',
      },
    ]);
  });

  it('ignores snapshots that are not retained across both before and after', () => {
    const input = baseInput();
    const report = detectDbtSnapshotSourceFanIn({
      snapshotIds: ['snapshot.pkg.only_after'],
      before: {
        nodes: [],
        sources: [],
        snapshots: [],
        sourceAnnotations: [],
      },
      after: {
        nodes: [
          snapshotNode('snapshot.pkg.only_after', ['source.crm.orders', 'source.erp.orders']),
        ],
        sources: input.after.sources,
        snapshots: [
          {
            unique_id: 'snapshot.pkg.only_after',
            unique_key: 'order_id',
            key_has_source_discriminator: false,
          },
        ],
        sourceAnnotations: input.after.sourceAnnotations,
      },
    });

    expect(report.findings).toEqual([]);
    expect(report.diagnostics).toEqual([]);
  });

  it('sorts findings and witnesses deterministically regardless of input order', () => {
    const inputA: DbtSnapshotSourceFanInInput = {
      snapshotIds: ['snapshot.pkg.z_snap', 'snapshot.pkg.a_snap'],
      before: {
        nodes: [
          snapshotNode('snapshot.pkg.z_snap', ['source.b.one']),
          snapshotNode('snapshot.pkg.a_snap', ['source.a.one']),
        ],
        sources: [{ unique_id: 'source.b.one' }, { unique_id: 'source.a.one' }],
        snapshots: [
          {
            unique_id: 'snapshot.pkg.z_snap',
            unique_key: 'id',
            key_has_source_discriminator: false,
          },
          {
            unique_id: 'snapshot.pkg.a_snap',
            unique_key: 'id',
            key_has_source_discriminator: false,
          },
        ],
        sourceAnnotations: [
          { source_id: 'source.b.one', key_namespace: 'ns_b' },
          { source_id: 'source.a.one', key_namespace: 'ns_a' },
        ],
      },
      after: {
        nodes: [
          snapshotNode('snapshot.pkg.z_snap', ['source.b.two', 'source.b.one']),
          snapshotNode('snapshot.pkg.a_snap', ['source.a.two', 'source.a.one']),
        ],
        sources: [
          { unique_id: 'source.b.two' },
          { unique_id: 'source.b.one' },
          { unique_id: 'source.a.two' },
          { unique_id: 'source.a.one' },
        ],
        snapshots: [
          {
            unique_id: 'snapshot.pkg.z_snap',
            unique_key: 'id',
            key_has_source_discriminator: false,
          },
          {
            unique_id: 'snapshot.pkg.a_snap',
            unique_key: 'id',
            key_has_source_discriminator: false,
          },
        ],
        sourceAnnotations: [
          { source_id: 'source.b.two', key_namespace: 'ns_a' },
          { source_id: 'source.b.one', key_namespace: 'ns_b' },
          { source_id: 'source.a.two', key_namespace: 'ns_z' },
          { source_id: 'source.a.one', key_namespace: 'ns_a' },
        ],
      },
    };

    const report = detectDbtSnapshotSourceFanIn(inputA);
    expect(report.findings.map((f) => f.snapshot_id)).toEqual([
      'snapshot.pkg.a_snap',
      'snapshot.pkg.z_snap',
    ]);
    expect(report.findings[0]?.source_witnesses.map((w) => w.source_id)).toEqual([
      'source.a.one',
      'source.a.two',
    ]);
    expect(report.findings[1]?.source_witnesses.map((w) => w.source_id)).toEqual([
      'source.b.two',
      'source.b.one',
    ]);
  });

  it('bounds source witnesses per finding and sets witnesses_truncated', () => {
    const count = DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.maxWitnessesPerFinding + 5;
    const sources = Array.from({ length: count }, (_, i) => ({
      unique_id: `source.dom_${String(i).padStart(3, '0')}.tbl`,
    }));
    const sourceAnnotations = sources.map((s, i) => ({
      source_id: s.unique_id,
      key_namespace: `ns_${String(i).padStart(3, '0')}`,
    }));
    const report = detectDbtSnapshotSourceFanIn({
      snapshotIds: ['snapshot.pkg.wide'],
      before: {
        nodes: [snapshotNode('snapshot.pkg.wide', [sources[0]!.unique_id])],
        sources: [sources[0]!],
        snapshots: [
          {
            unique_id: 'snapshot.pkg.wide',
            unique_key: 'id',
            key_has_source_discriminator: false,
          },
        ],
        sourceAnnotations: [sourceAnnotations[0]!],
      },
      after: {
        nodes: [
          snapshotNode(
            'snapshot.pkg.wide',
            sources.map((s) => s.unique_id),
          ),
        ],
        sources,
        snapshots: [
          {
            unique_id: 'snapshot.pkg.wide',
            unique_key: 'id',
            key_has_source_discriminator: false,
          },
        ],
        sourceAnnotations,
      },
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.source_witnesses).toHaveLength(
      DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.maxWitnessesPerFinding,
    );
    expect(report.findings[0]?.witnesses_truncated).toBe(true);
  });

  it('rejects ambiguous identities, non-snapshot targets, duplicate annotations, and oversized inputs', () => {
    const input = baseInput();

    expect(() =>
      detectDbtSnapshotSourceFanIn({
        ...input,
        snapshotIds: ['snapshot.pkg.orders', 'snapshot.pkg.orders'],
      }),
    ).toThrow('invalid dbt snapshot source fan-in input');

    expect(() =>
      detectDbtSnapshotSourceFanIn({
        ...input,
        snapshotIds: ['model.pkg.stg_orders'],
      }),
    ).toThrow('invalid dbt snapshot source fan-in input');

    expect(() =>
      detectDbtSnapshotSourceFanIn({
        ...input,
        after: {
          ...input.after,
          sourceAnnotations: [
            { source_id: 'source.crm.orders', key_namespace: 'crm' },
            { source_id: 'source.crm.orders', key_namespace: 'crm_alt' },
          ],
        },
      }),
    ).toThrow('invalid dbt snapshot source fan-in input');

    expect(() =>
      detectDbtSnapshotSourceFanIn({
        ...input,
        after: {
          ...input.after,
          snapshots: [
            {
              unique_id: 'snapshot.pkg.orders',
              unique_key: 'order_id',
              key_has_source_discriminator: false,
            },
            {
              unique_id: 'snapshot.pkg.orders',
              unique_key: 'other_id',
              key_has_source_discriminator: false,
            },
          ],
        },
      }),
    ).toThrow('invalid dbt snapshot source fan-in input');

    expect(() =>
      detectDbtSnapshotSourceFanIn({
        ...input,
        after: {
          ...input.after,
          sourceAnnotations: [
            { source_id: 'source.unknown.orders', key_namespace: 'unknown' },
            ...input.after.sourceAnnotations,
          ],
        },
      }),
    ).toThrow('invalid dbt snapshot source fan-in input');

    const tooManyIds = Array.from(
      { length: DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.snapshotIds + 1 },
      (_, i) => `snapshot.pkg.s${i}`,
    );
    expect(() =>
      detectDbtSnapshotSourceFanIn({
        ...input,
        snapshotIds: tooManyIds,
      }),
    ).toThrow('invalid dbt snapshot source fan-in input');

    expect(() =>
      detectDbtSnapshotSourceFanIn({
        ...input,
        after: {
          ...input.after,
          snapshots: [
            {
              unique_id: 'snapshot.pkg.orders',
              unique_key: ' ',
              key_has_source_discriminator: false,
            },
          ],
        },
      }),
    ).toThrow('invalid dbt snapshot source fan-in input');
  });
});

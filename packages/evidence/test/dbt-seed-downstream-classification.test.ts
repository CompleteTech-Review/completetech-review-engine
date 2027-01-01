import { describe, expect, it } from 'vitest';
import {
  DBT_SEED_DOWNSTREAM_CLASSIFICATION_VERSION,
  findDbtSeedDownstreamUnclassifiedOutputs,
  type DbtDownstreamModelMetadata,
} from '../src/dbt-seed-downstream-classification.js';

const seed = (unique_id: string) => ({ unique_id, resource_type: 'seed' as const });
const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model' as const,
  depends_on: { nodes },
});
const exposure = (unique_id: string, model_ids: string[]) => ({ unique_id, model_ids });
const seedClass = (seed_id: string, column_name: string, classification_id = 'pii') => ({
  seed_id,
  column_name,
  classification_id,
});
const edge = (
  from_model_id: string,
  from_column_name: string,
  to_model_id: string,
  to_column_name: string,
  resolved = true,
) => ({ from_model_id, from_column_name, to_model_id, to_column_name, resolved });
const manifest = (
  nodes: (ReturnType<typeof seed> | ReturnType<typeof model>)[],
  exposures: ReturnType<typeof exposure>[],
  column_edges: ReturnType<typeof edge>[],
  complete = true,
) => ({
  complete,
  nodes,
  exposures,
  column_edges,
});
const meta = (
  model_id: string,
  columns: { column_name: string; classification_ids: string[] }[],
  options?: { metadata_complete?: boolean; model_classification_ids?: string[] },
): DbtDownstreamModelMetadata => ({
  model_id,
  metadata_complete: options?.metadata_complete ?? true,
  ...(options?.model_classification_ids !== undefined
    ? { model_classification_ids: options.model_classification_ids }
    : {}),
  columns,
});

describe('dbt seed downstream classification', () => {
  it('tracks two seeds with the same column name independently and does not let a second label mask a lost label', () => {
    const nodes = [
      seed('seed.alpha.users'),
      seed('seed.beta.users'),
      model('model.pkg.combined', ['seed.alpha.users', 'seed.beta.users']),
    ];
    const exposures = [exposure('exposure.pkg.report', ['model.pkg.combined'])];
    const edges = [
      edge('seed.alpha.users', 'email', 'model.pkg.combined', 'email'),
      edge('seed.beta.users', 'email', 'model.pkg.combined', 'email'),
    ];
    const inv = manifest(nodes, exposures, edges);
    const seedLabels = [
      seedClass('seed.alpha.users', 'email', 'pii'),
      seedClass('seed.beta.users', 'email', 'restricted'),
    ];

    const result = findDbtSeedDownstreamUnclassifiedOutputs({
      base: inv,
      head: inv,
      base_classifications: seedLabels,
      head_classifications: seedLabels,
      base_model_metadata: [
        meta('model.pkg.combined', [
          { column_name: 'email', classification_ids: ['pii', 'restricted'] },
        ]),
      ],
      head_model_metadata: [
        // The second input's 'restricted' label remains, which must NOT mask the lost 'pii' label.
        meta('model.pkg.combined', [{ column_name: 'email', classification_ids: ['restricted'] }]),
      ],
    });

    expect(result.validatorVersion).toBe(DBT_SEED_DOWNSTREAM_CLASSIFICATION_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        seed_id: 'seed.alpha.users',
        seed_column_name: 'email',
        classification_id: 'pii',
        exposure_id: 'exposure.pkg.report',
        output_model_id: 'model.pkg.combined',
        output_column_name: 'email',
        reason: 'classification-lost',
        intermediate_model_ids_with_label: [],
        witness: ['seed.alpha.users.email', 'model.pkg.combined.email', 'exposure.pkg.report'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('detects a renamed projection even when intermediate models stay classified at model level', () => {
    const nodes = [
      seed('seed.pkg.customers'),
      model('model.pkg.stg_customers', ['seed.pkg.customers']),
      model('model.pkg.dim_customers', ['model.pkg.stg_customers']),
    ];
    const exposures = [exposure('exposure.pkg.crm', ['model.pkg.dim_customers'])];
    const edges = [
      edge('seed.pkg.customers', 'email', 'model.pkg.stg_customers', 'contact_email'),
      edge('model.pkg.stg_customers', 'contact_email', 'model.pkg.dim_customers', 'user_email'),
    ];
    const inv = manifest(nodes, exposures, edges);
    const seedLabels = [seedClass('seed.pkg.customers', 'email', 'pii')];

    const result = findDbtSeedDownstreamUnclassifiedOutputs({
      base: inv,
      head: inv,
      base_classifications: seedLabels,
      head_classifications: seedLabels,
      base_model_metadata: [
        meta(
          'model.pkg.stg_customers',
          [{ column_name: 'contact_email', classification_ids: ['pii'] }],
          {
            model_classification_ids: ['pii'],
          },
        ),
        meta('model.pkg.dim_customers', [
          { column_name: 'user_email', classification_ids: ['pii'] },
        ]),
      ],
      head_model_metadata: [
        meta(
          'model.pkg.stg_customers',
          [{ column_name: 'contact_email', classification_ids: [] }],
          {
            model_classification_ids: ['pii'],
          },
        ),
        meta('model.pkg.dim_customers', [{ column_name: 'user_email', classification_ids: [] }], {
          model_classification_ids: ['pii'],
        }),
      ],
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        seed_id: 'seed.pkg.customers',
        seed_column_name: 'email',
        classification_id: 'pii',
        exposure_id: 'exposure.pkg.crm',
        output_model_id: 'model.pkg.dim_customers',
        output_column_name: 'user_email',
        reason: 'classification-lost',
        intermediate_model_ids_with_label: ['model.pkg.stg_customers'],
        witness: [
          'seed.pkg.customers.email',
          'model.pkg.stg_customers.contact_email',
          'model.pkg.dim_customers.user_email',
          'exposure.pkg.crm',
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('traces two-hop fan-out to multiple retained consumer outputs', () => {
    const nodes = [
      seed('seed.pkg.users'),
      model('model.pkg.mid', ['seed.pkg.users']),
      model('model.pkg.out_a', ['model.pkg.mid']),
      model('model.pkg.out_b', ['model.pkg.mid']),
    ];
    const exposures = [
      exposure('exposure.pkg.dash_a', ['model.pkg.out_a']),
      exposure('exposure.pkg.dash_b', ['model.pkg.out_b']),
    ];
    const edges = [
      edge('seed.pkg.users', 'email', 'model.pkg.mid', 'email'),
      edge('model.pkg.mid', 'email', 'model.pkg.out_a', 'primary_email'),
      edge('model.pkg.mid', 'email', 'model.pkg.out_b', 'email'),
    ];
    const inv = manifest(nodes, exposures, edges);
    const seedLabels = [seedClass('seed.pkg.users', 'email', 'pii')];

    const result = findDbtSeedDownstreamUnclassifiedOutputs({
      base: inv,
      head: inv,
      base_classifications: seedLabels,
      head_classifications: seedLabels,
      base_model_metadata: [
        meta('model.pkg.mid', []),
        meta('model.pkg.out_a', [{ column_name: 'primary_email', classification_ids: ['pii'] }]),
        meta('model.pkg.out_b', [{ column_name: 'email', classification_ids: ['pii'] }]),
      ],
      head_model_metadata: [
        meta('model.pkg.mid', []),
        meta('model.pkg.out_a', [{ column_name: 'primary_email', classification_ids: [] }]),
        meta('model.pkg.out_b', [{ column_name: 'email', classification_ids: [] }]),
      ],
    });

    expect(
      result.findings.map((f) => [f.exposure_id, f.output_model_id, f.output_column_name]),
    ).toEqual([
      ['exposure.pkg.dash_a', 'model.pkg.out_a', 'primary_email'],
      ['exposure.pkg.dash_b', 'model.pkg.out_b', 'email'],
    ]);
  });

  it('reports incomplete-column-lineage when an intermediate binding is missing or unresolved', () => {
    const nodes = [
      seed('seed.pkg.users'),
      model('model.pkg.mid', ['seed.pkg.users']),
      model('model.pkg.out', ['model.pkg.mid']),
    ];
    const exposures = [exposure('exposure.pkg.dash', ['model.pkg.out'])];
    const edges = [
      edge('seed.pkg.users', 'email', 'model.pkg.mid', 'email', true),
      edge('model.pkg.mid', 'email', 'model.pkg.out', 'email', false),
    ];
    const inv = manifest(nodes, exposures, edges);
    const seedLabels = [seedClass('seed.pkg.users', 'email', 'pii')];

    const result = findDbtSeedDownstreamUnclassifiedOutputs({
      base: inv,
      head: inv,
      base_classifications: seedLabels,
      head_classifications: seedLabels,
      base_model_metadata: [
        meta('model.pkg.mid', []),
        meta('model.pkg.out', [{ column_name: 'email', classification_ids: ['pii'] }]),
      ],
      head_model_metadata: [
        meta('model.pkg.mid', []),
        meta('model.pkg.out', [{ column_name: 'email', classification_ids: [] }]),
      ],
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-column-lineage',
        seed_id: 'seed.pkg.users',
        column_name: 'email',
        exposure_id: 'exposure.pkg.dash',
      },
    ]);
  });

  it('produces no finding when explicit classification is retained and ignores unrelated branches', () => {
    const nodes = [
      seed('seed.pkg.users'),
      seed('seed.pkg.catalog'),
      model('model.pkg.out', ['seed.pkg.users']),
      model('model.pkg.unrelated', ['seed.pkg.catalog']),
    ];
    const exposures = [
      exposure('exposure.pkg.users_dash', ['model.pkg.out']),
      exposure('exposure.pkg.catalog_dash', ['model.pkg.unrelated']),
    ];
    const edges = [
      edge('seed.pkg.users', 'email', 'model.pkg.out', 'email'),
      edge('seed.pkg.catalog', 'sku', 'model.pkg.unrelated', 'sku'),
    ];
    const inv = manifest(nodes, exposures, edges);
    const seedLabels = [seedClass('seed.pkg.users', 'email', 'pii')];

    const result = findDbtSeedDownstreamUnclassifiedOutputs({
      base: inv,
      head: inv,
      base_classifications: seedLabels,
      head_classifications: seedLabels,
      base_model_metadata: [
        meta('model.pkg.out', [{ column_name: 'email', classification_ids: ['pii'] }]),
        meta('model.pkg.unrelated', [{ column_name: 'sku', classification_ids: [] }]),
      ],
      head_model_metadata: [
        meta('model.pkg.out', [{ column_name: 'email', classification_ids: ['pii'] }]),
        meta('model.pkg.unrelated', [{ column_name: 'sku', classification_ids: [] }]),
      ],
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports new-unclassified-path for a newly added derived output column without classification', () => {
    const nodes = [seed('seed.pkg.users'), model('model.pkg.out', ['seed.pkg.users'])];
    const exposures = [exposure('exposure.pkg.dash', ['model.pkg.out'])];
    const baseInv = manifest(nodes, exposures, []);
    const headInv = manifest(nodes, exposures, [
      edge('seed.pkg.users', 'email', 'model.pkg.out', 'email_copy'),
    ]);
    const seedLabels = [seedClass('seed.pkg.users', 'email', 'pii')];

    const result = findDbtSeedDownstreamUnclassifiedOutputs({
      base: baseInv,
      head: headInv,
      base_classifications: seedLabels,
      head_classifications: seedLabels,
      base_model_metadata: [meta('model.pkg.out', [])],
      head_model_metadata: [
        meta('model.pkg.out', [{ column_name: 'email_copy', classification_ids: [] }]),
      ],
    });

    expect(result.findings).toEqual([
      {
        seed_id: 'seed.pkg.users',
        seed_column_name: 'email',
        classification_id: 'pii',
        exposure_id: 'exposure.pkg.dash',
        output_model_id: 'model.pkg.out',
        output_column_name: 'email_copy',
        reason: 'new-unclassified-path',
        intermediate_model_ids_with_label: [],
        witness: ['seed.pkg.users.email', 'model.pkg.out.email_copy', 'exposure.pkg.dash'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('withholds findings when inventory or model metadata is incomplete', () => {
    const nodes = [
      seed('seed.pkg.users'),
      model('model.pkg.mid', ['seed.pkg.users']),
      model('model.pkg.out', ['model.pkg.mid']),
    ];
    const exposures = [exposure('exposure.pkg.dash', ['model.pkg.out'])];
    const edges = [
      edge('seed.pkg.users', 'email', 'model.pkg.mid', 'email'),
      edge('model.pkg.mid', 'email', 'model.pkg.out', 'email'),
    ];
    const inv = manifest(nodes, exposures, edges);
    const seedLabels = [seedClass('seed.pkg.users', 'email', 'pii')];

    const incompleteMeta = findDbtSeedDownstreamUnclassifiedOutputs({
      base: inv,
      head: inv,
      base_classifications: seedLabels,
      head_classifications: seedLabels,
      base_model_metadata: [
        meta('model.pkg.mid', []),
        meta('model.pkg.out', [{ column_name: 'email', classification_ids: ['pii'] }]),
      ],
      head_model_metadata: [
        meta('model.pkg.mid', [], { metadata_complete: false }),
        meta('model.pkg.out', [{ column_name: 'email', classification_ids: [] }]),
      ],
    });
    expect(incompleteMeta.findings).toEqual([]);
    expect(incompleteMeta.diagnostics).toEqual([
      {
        code: 'incomplete-metadata',
        seed_id: 'seed.pkg.users',
        column_name: 'email',
        exposure_id: 'exposure.pkg.dash',
        output_model_id: 'model.pkg.out',
        output_column_name: 'email',
      },
    ]);

    const incompleteInv = findDbtSeedDownstreamUnclassifiedOutputs({
      base: manifest(nodes, exposures, edges, false),
      head: inv,
      base_classifications: seedLabels,
      head_classifications: seedLabels,
      base_model_metadata: [],
      head_model_metadata: [],
    });
    expect(incompleteInv.findings).toEqual([]);
    expect(incompleteInv.diagnostics).toEqual([{ code: 'incomplete-inventory' }]);
  });

  it('bounds traversal through diamonds and reports cycles while finding reachable outputs', () => {
    const nodes = [
      seed('seed.pkg.users'),
      model('model.pkg.left', ['seed.pkg.users', 'model.pkg.right']),
      model('model.pkg.right', ['seed.pkg.users', 'model.pkg.left']),
      model('model.pkg.out', ['model.pkg.left', 'model.pkg.right']),
    ];
    const exposures = [exposure('exposure.pkg.dash', ['model.pkg.out'])];
    const edges = [
      edge('seed.pkg.users', 'email', 'model.pkg.left', 'email'),
      edge('seed.pkg.users', 'email', 'model.pkg.right', 'email'),
      edge('model.pkg.left', 'email', 'model.pkg.right', 'email'),
      edge('model.pkg.right', 'email', 'model.pkg.left', 'email'),
      edge('model.pkg.left', 'email', 'model.pkg.out', 'email'),
      edge('model.pkg.right', 'email', 'model.pkg.out', 'email'),
    ];
    const inv = manifest(nodes, exposures, edges);
    const seedLabels = [seedClass('seed.pkg.users', 'email', 'pii')];
    const metadata = [
      meta('model.pkg.left', []),
      meta('model.pkg.right', []),
      meta('model.pkg.out', [{ column_name: 'email', classification_ids: ['pii'] }]),
    ];

    const result = findDbtSeedDownstreamUnclassifiedOutputs({
      base: inv,
      head: inv,
      base_classifications: seedLabels,
      head_classifications: seedLabels,
      base_model_metadata: metadata,
      head_model_metadata: [
        meta('model.pkg.left', []),
        meta('model.pkg.right', []),
        meta('model.pkg.out', [{ column_name: 'email', classification_ids: [] }]),
      ],
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.witness).toEqual([
      'seed.pkg.users.email',
      'model.pkg.left.email',
      'model.pkg.out.email',
      'exposure.pkg.dash',
    ]);
    expect(result.diagnostics.some((d) => d.code === 'cycle')).toBe(true);
  });

  it('rejects column edges not backed by node dependencies and unqualified identities', () => {
    const nodes = [seed('seed.pkg.users'), model('model.pkg.out', [])];
    const exposures = [exposure('exposure.pkg.dash', ['model.pkg.out'])];
    const unbackedEdge = manifest(nodes, exposures, [
      edge('seed.pkg.users', 'email', 'model.pkg.out', 'email'),
    ]);

    expect(() =>
      findDbtSeedDownstreamUnclassifiedOutputs({
        base: unbackedEdge,
        head: unbackedEdge,
        base_classifications: [],
        head_classifications: [],
        base_model_metadata: [],
        head_model_metadata: [],
      }),
    ).toThrow('invalid dbt seed downstream classification input');

    const unqualified = manifest([seed('users'), model('model.pkg.out', ['users'])], exposures, []);
    expect(() =>
      findDbtSeedDownstreamUnclassifiedOutputs({
        base: unqualified,
        head: unqualified,
        base_classifications: [],
        head_classifications: [],
        base_model_metadata: [],
        head_model_metadata: [],
      }),
    ).toThrow('invalid dbt seed downstream classification input');
  });

  it('is permutation stable and enforces traversal limits on wide column graphs', () => {
    const nodes = [
      seed('seed.pkg.s'),
      model('model.pkg.a', ['seed.pkg.s']),
      model('model.pkg.b', ['model.pkg.a']),
    ];
    const edges = [];
    for (let i = 0; i < 10050; i++) {
      edges.push(edge('seed.pkg.s', 'email', 'model.pkg.a', `c_${i}`));
    }
    const inv = manifest(nodes, [exposure('exposure.pkg.e', ['model.pkg.b'])], edges);
    const result = findDbtSeedDownstreamUnclassifiedOutputs({
      base: inv,
      head: inv,
      base_classifications: [seedClass('seed.pkg.s', 'email', 'pii')],
      head_classifications: [seedClass('seed.pkg.s', 'email', 'pii')],
      base_model_metadata: [meta('model.pkg.a', []), meta('model.pkg.b', [])],
      head_model_metadata: [meta('model.pkg.a', []), meta('model.pkg.b', [])],
    });
    expect(result.diagnostics.some((d) => d.code === 'traversal-limit')).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/SELECT|row data/i);
  });
});

import { describe, expect, it } from 'vitest';
import { projectDbtSeedLineage } from '../src/dbt-seed-lineage.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const seed = (unique_id: string, extra: Record<string, unknown> = {}) => ({
  unique_id,
  resource_type: 'seed',
  ...extra,
});
const project = (nodes: unknown[], changedModelIds: string[]) =>
  projectDbtSeedLineage({ nodes, changedModelIds } as never);

describe('dbt seed lineage projection', () => {
  it('traces a seed reached via an intermediate model with model_inferred evidence', () => {
    const result = project(
      [
        model('model.pkg.report', ['model.pkg.staging']),
        model('model.pkg.staging', ['seed.pkg.country_codes']),
        seed('seed.pkg.country_codes'),
      ],
      ['model.pkg.report'],
    );
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.paths).toEqual([
      {
        model_id: 'model.pkg.report',
        seed_id: 'seed.pkg.country_codes',
        node_ids: ['model.pkg.report', 'model.pkg.staging', 'seed.pkg.country_codes'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('uses unique_id and resource_type when names repeat across packages', () => {
    const result = project(
      [
        model('model.alpha.orders', ['model.alpha.shared_lookup']),
        model('model.beta.orders', ['seed.beta.shared_lookup']),
        seed('seed.alpha.shared_lookup'),
        seed('seed.beta.shared_lookup'),
        {
          unique_id: 'model.alpha.shared_lookup',
          resource_type: 'model',
          depends_on: { nodes: [] },
        },
        {
          unique_id: 'source.beta.shared_lookup',
          resource_type: 'source',
          depends_on: { nodes: [] },
        },
      ],
      ['model.alpha.orders', 'model.beta.orders'],
    );
    expect(result.paths).toEqual([
      {
        model_id: 'model.beta.orders',
        seed_id: 'seed.beta.shared_lookup',
        node_ids: ['model.beta.orders', 'seed.beta.shared_lookup'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps one deterministic explanatory path per reachable seed across a diamond regardless of edge order', () => {
    const first = project(
      [
        model('model.pkg.root', ['model.pkg.right', 'model.pkg.left']),
        model('model.pkg.left', ['model.pkg.join']),
        model('model.pkg.right', ['model.pkg.join']),
        model('model.pkg.join', ['seed.pkg.lookup']),
        seed('seed.pkg.lookup'),
      ],
      ['model.pkg.root'],
    );
    const second = project(
      [
        model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
        model('model.pkg.left', ['model.pkg.join']),
        model('model.pkg.right', ['model.pkg.join']),
        model('model.pkg.join', ['seed.pkg.lookup']),
        seed('seed.pkg.lookup'),
      ],
      ['model.pkg.root'],
    );
    expect(first.paths).toEqual([
      {
        model_id: 'model.pkg.root',
        seed_id: 'seed.pkg.lookup',
        node_ids: ['model.pkg.root', 'model.pkg.left', 'model.pkg.join', 'seed.pkg.lookup'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(second).toEqual(first);
    expect(first.diagnostics).toEqual([]);
  });

  it('distinguishes unresolved nodes and missing dependency lists from complete graphs with no seed dependencies', () => {
    const result = project(
      [
        model('model.pkg.missing', ['seed.pkg.absent']),
        { unique_id: 'model.pkg.unknown', resource_type: 'model' },
        model('model.pkg.empty'),
      ],
      ['model.pkg.missing', 'model.pkg.unknown', 'model.pkg.empty'],
    );
    expect(result.paths).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-input',
        model_id: 'model.pkg.unknown',
        node_id: 'model.pkg.unknown',
      },
      {
        code: 'unresolved-node',
        model_id: 'model.pkg.missing',
        node_id: 'seed.pkg.absent',
      },
    ]);

    const clean = project([model('model.pkg.empty')], ['model.pkg.empty']);
    expect(clean.paths).toEqual([]);
    expect(clean.diagnostics).toEqual([]);
  });

  it('reports cycles while preserving seed paths reachable outside the cycle', () => {
    const result = project(
      [
        model('model.pkg.a', ['model.pkg.b', 'seed.pkg.lookup']),
        model('model.pkg.b', ['model.pkg.a']),
        seed('seed.pkg.lookup'),
      ],
      ['model.pkg.a'],
    );
    expect(result.paths).toEqual([
      {
        model_id: 'model.pkg.a',
        seed_id: 'seed.pkg.lookup',
        node_ids: ['model.pkg.a', 'seed.pkg.lookup'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'cycle',
        model_id: 'model.pkg.a',
        cycle: ['model.pkg.a', 'model.pkg.b', 'model.pkg.a'],
      },
    ]);
  });

  it('reports traversal exhaustion deterministically on an expanding graph', () => {
    const nodes: unknown[] = Array.from({ length: 15 }, (_, level) =>
      Array.from({ length: level === 0 ? 1 : 2 }, (_, index) => {
        const id = `model.pkg.${level}.${index}`;
        const next =
          level === 14
            ? ['seed.pkg.secret']
            : [`model.pkg.${level + 1}.0`, `model.pkg.${level + 1}.1`];
        return model(id, next);
      }),
    ).flat();
    nodes.push(seed('seed.pkg.secret'));
    const result = project(nodes, ['model.pkg.0.0']);
    expect(result.diagnostics).toContainEqual({
      code: 'traversal-limit',
      model_id: 'model.pkg.0.0',
    });
  });

  it('never returns seed data or SQL fields attached to manifest records', () => {
    const result = project(
      [
        {
          unique_id: 'model.pkg.m',
          resource_type: 'model',
          depends_on: { nodes: ['seed.pkg.s'] },
          raw_code: 'SELECT secret_row FROM sensitive_table',
        },
        seed('seed.pkg.s', {
          raw_code: 'id,email\n1,alice@example.com',
          compiled_code: 'SELECT 1',
          rows: [{ email: 'alice@example.com' }],
        }),
      ],
      ['model.pkg.m'],
    );
    expect(result.paths).toEqual([
      {
        model_id: 'model.pkg.m',
        seed_id: 'seed.pkg.s',
        node_ids: ['model.pkg.m', 'seed.pkg.s'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/select|secret_row|email|alice/i);
  });

  it('rejects malformed, duplicate, non-model changed IDs and oversized inputs', () => {
    expect(() => project([model('model.pkg.a'), model('model.pkg.a')], ['model.pkg.a'])).toThrow(
      'invalid dbt manifest input',
    );
    expect(() => project([model('model.pkg.a', ['bad id'])], ['model.pkg.a'])).toThrow(
      'invalid dbt manifest input',
    );
    expect(() => project([seed('seed.pkg.s')], ['seed.pkg.s'])).toThrow(
      'invalid dbt manifest input',
    );
    expect(() =>
      project(
        Array.from({ length: 5001 }, (_, i) => model(`model.pkg.${i}`)),
        [],
      ),
    ).toThrow('invalid dbt manifest input');
  });
});

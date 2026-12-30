import { describe, expect, it } from 'vitest';
import {
  DBT_CLASSIFICATION_PROPAGATION_VERSION,
  evaluateDbtClassificationPropagation,
} from '../src/dbt-classification-propagation.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const evaluate = (input: object) => evaluateDbtClassificationPropagation(input as never);

describe('dbt classification propagation', () => {
  it('flags confirmed mismatches for two sources with different rules through a shared intermediate model', () => {
    const result = evaluate({
      nodes: [
        model('model.pkg.mart', ['model.pkg.shared']),
        model('model.pkg.shared', ['source.pkg.pii', 'source.pkg.fin']),
      ],
      sources: [source('source.pkg.pii'), source('source.pkg.fin')],
      changedModelIds: ['model.pkg.mart'],
      sourceLabels: [
        { sourceId: 'source.pkg.pii', label: 'pii' },
        { sourceId: 'source.pkg.fin', label: 'financial' },
      ],
      modelLabels: [{ modelId: 'model.pkg.mart', label: 'internal' }],
      rules: [
        { sourceLabel: 'pii', allowedDownstreamLabels: ['pii', 'restricted-pii'] },
        { sourceLabel: 'financial', allowedDownstreamLabels: ['financial', 'internal'] },
      ],
    });

    expect(result.validatorVersion).toBe(DBT_CLASSIFICATION_PROPAGATION_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.mismatches).toEqual([
      {
        model_id: 'model.pkg.mart',
        source_id: 'source.pkg.pii',
        source_label: 'pii',
        declared_label: 'internal',
        allowed_downstream_labels: ['pii', 'restricted-pii'],
        node_ids: ['model.pkg.mart', 'model.pkg.shared', 'source.pkg.pii'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.gaps).toEqual([]);
    expect(result.incompleteLineage).toEqual([]);
  });

  it('does not impose a classification hierarchy or assume transformations remove restrictions', () => {
    const result = evaluate({
      nodes: [
        model('model.pkg.agg', ['model.pkg.stg']),
        model('model.pkg.stg', ['source.pkg.raw']),
      ],
      sources: [source('source.pkg.raw')],
      changedModelIds: ['model.pkg.agg'],
      sourceLabels: [{ sourceId: 'source.pkg.raw', label: 'restricted' }],
      modelLabels: [{ modelId: 'model.pkg.agg', label: 'confidential' }],
      rules: [{ sourceLabel: 'restricted', allowedDownstreamLabels: ['restricted'] }],
    });

    expect(result.mismatches).toEqual([
      {
        model_id: 'model.pkg.agg',
        source_id: 'source.pkg.raw',
        source_label: 'restricted',
        declared_label: 'confidential',
        allowed_downstream_labels: ['restricted'],
        node_ids: ['model.pkg.agg', 'model.pkg.stg', 'source.pkg.raw'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps one deterministic witness path per model and source and is invariant to input reordering', () => {
    const baseInput = {
      nodes: [
        model('model.pkg.out', ['model.pkg.b', 'model.pkg.a']),
        model('model.pkg.b', ['source.pkg.s']),
        model('model.pkg.a', ['source.pkg.s']),
      ],
      sources: [source('source.pkg.s')],
      changedModelIds: ['model.pkg.out'],
      sourceLabels: [{ sourceId: 'source.pkg.s', label: 'pii' }],
      modelLabels: [{ modelId: 'model.pkg.out', label: 'public' }],
      rules: [{ sourceLabel: 'pii', allowedDownstreamLabels: ['restricted', 'pii'] }],
    };

    const reorderedInput = {
      nodes: [
        model('model.pkg.a', ['source.pkg.s']),
        model('model.pkg.out', ['model.pkg.a', 'model.pkg.b']),
        model('model.pkg.b', ['source.pkg.s']),
      ],
      sources: [source('source.pkg.s')],
      changedModelIds: ['model.pkg.out'],
      sourceLabels: [{ sourceId: 'source.pkg.s', label: 'pii' }],
      modelLabels: [{ modelId: 'model.pkg.out', label: 'public' }],
      rules: [{ sourceLabel: 'pii', allowedDownstreamLabels: ['pii', 'restricted'] }],
    };

    const first = evaluate(baseInput);
    const second = evaluate(reorderedInput);

    expect(first).toEqual(second);
    expect(first.mismatches).toHaveLength(1);
    expect(first.mismatches[0]?.node_ids).toEqual(['model.pkg.out', 'model.pkg.a', 'source.pkg.s']);
    expect(first.mismatches[0]?.allowed_downstream_labels).toEqual(['pii', 'restricted']);
  });

  it('separates missing source labels, missing model labels, and unsupported source labels from mismatches', () => {
    const result = evaluate({
      nodes: [
        model('model.pkg.unlabeled', ['source.pkg.labeled']),
        model('model.pkg.labeled', ['source.pkg.unlabeled', 'source.pkg.unsupported']),
      ],
      sources: [
        source('source.pkg.labeled'),
        source('source.pkg.unlabeled'),
        source('source.pkg.unsupported'),
      ],
      changedModelIds: ['model.pkg.unlabeled', 'model.pkg.labeled'],
      sourceLabels: [
        { sourceId: 'source.pkg.labeled', label: 'pii' },
        { sourceId: 'source.pkg.unsupported', label: 'legacy-tier' },
      ],
      modelLabels: [{ modelId: 'model.pkg.labeled', label: 'internal' }],
      rules: [{ sourceLabel: 'pii', allowedDownstreamLabels: ['pii'] }],
    });

    expect(result.mismatches).toEqual([]);
    expect(result.gaps).toEqual([
      {
        code: 'missing-source-label',
        model_id: 'model.pkg.labeled',
        source_id: 'source.pkg.unlabeled',
        node_ids: ['model.pkg.labeled', 'source.pkg.unlabeled'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unsupported-source-label',
        model_id: 'model.pkg.labeled',
        source_id: 'source.pkg.unsupported',
        label: 'legacy-tier',
        node_ids: ['model.pkg.labeled', 'source.pkg.unsupported'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'missing-model-label',
        model_id: 'model.pkg.unlabeled',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.incompleteLineage).toEqual([]);
  });

  it('separates cycles and missing dependencies into incompleteLineage without fabricating mismatches', () => {
    const result = evaluate({
      nodes: [
        model('model.pkg.cycle_a', ['model.pkg.cycle_b']),
        model('model.pkg.cycle_b', ['model.pkg.cycle_a']),
        model('model.pkg.missing_dep', ['model.pkg.ghost']),
        { unique_id: 'model.pkg.unknown_deps', resource_type: 'model' },
      ],
      sources: [],
      changedModelIds: ['model.pkg.cycle_a', 'model.pkg.missing_dep', 'model.pkg.unknown_deps'],
      sourceLabels: [],
      modelLabels: [
        { modelId: 'model.pkg.cycle_a', label: 'public' },
        { modelId: 'model.pkg.missing_dep', label: 'public' },
        { modelId: 'model.pkg.unknown_deps', label: 'public' },
      ],
      rules: [{ sourceLabel: 'pii', allowedDownstreamLabels: ['pii'] }],
    });

    expect(result.mismatches).toEqual([]);
    expect(result.gaps).toEqual([]);
    expect(result.incompleteLineage).toEqual([
      {
        code: 'cycle',
        model_id: 'model.pkg.cycle_a',
        cycle: ['model.pkg.cycle_a', 'model.pkg.cycle_b', 'model.pkg.cycle_a'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'incomplete-input',
        model_id: 'model.pkg.unknown_deps',
        node_id: 'model.pkg.unknown_deps',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unresolved-node',
        model_id: 'model.pkg.missing_dep',
        node_id: 'model.pkg.ghost',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps model_inferred output free of SQL and row values from caller records', () => {
    const result = evaluate({
      nodes: [
        {
          ...model('model.pkg.mart', ['source.pkg.raw']),
          raw_sql: 'select email, ssn from raw_customers',
          compiled_sql: "select 'alice@example.com' as email",
        },
      ],
      sources: [
        {
          ...source('source.pkg.raw'),
          sample_rows: [{ email: 'alice@example.com', ssn: '000-00-0000' }],
        },
      ],
      changedModelIds: ['model.pkg.mart'],
      sourceLabels: [{ sourceId: 'source.pkg.raw', label: 'pii' }],
      modelLabels: [{ modelId: 'model.pkg.mart', label: 'public' }],
      rules: [{ sourceLabel: 'pii', allowedDownstreamLabels: ['restricted'] }],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('select email');
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('000-00-0000');
  });

  it('rejects duplicate records, malformed labels, and invalid inputs without partial output', () => {
    const base = {
      nodes: [model('model.pkg.mart', ['source.pkg.raw'])],
      sources: [source('source.pkg.raw')],
      changedModelIds: ['model.pkg.mart'],
      sourceLabels: [{ sourceId: 'source.pkg.raw', label: 'pii' }],
      modelLabels: [{ modelId: 'model.pkg.mart', label: 'pii' }],
      rules: [{ sourceLabel: 'pii', allowedDownstreamLabels: ['pii'] }],
    };

    expect(() =>
      evaluate({
        ...base,
        sourceLabels: [
          { sourceId: 'source.pkg.raw', label: 'pii' },
          { sourceId: 'source.pkg.raw', label: 'financial' },
        ],
      }),
    ).toThrow('invalid dbt classification propagation input');

    expect(() =>
      evaluate({
        ...base,
        modelLabels: [
          { modelId: 'model.pkg.mart', label: 'pii' },
          { modelId: 'model.pkg.mart', label: 'public' },
        ],
      }),
    ).toThrow('invalid dbt classification propagation input');

    expect(() =>
      evaluate({
        ...base,
        rules: [
          { sourceLabel: 'pii', allowedDownstreamLabels: ['pii'] },
          { sourceLabel: 'pii', allowedDownstreamLabels: ['restricted'] },
        ],
      }),
    ).toThrow('invalid dbt classification propagation input');

    expect(() =>
      evaluate({
        ...base,
        rules: [{ sourceLabel: 'pii', allowedDownstreamLabels: ['pii', 'pii'] }],
      }),
    ).toThrow('invalid dbt classification propagation input');

    expect(() =>
      evaluate({
        ...base,
        sourceLabels: [{ sourceId: 'source.pkg.raw', label: 'SELECT * FROM t' }],
      }),
    ).toThrow('invalid dbt classification propagation input');

    expect(() =>
      evaluate({
        ...base,
        rules: [{ sourceLabel: 'pii', allowedDownstreamLabels: Array(101).fill('pii') }],
      }),
    ).toThrow('invalid dbt classification propagation input');

    expect(() =>
      evaluate({
        ...base,
        nodes: [model('model.pkg.mart', ['bad id'])],
      }),
    ).toThrow('invalid dbt manifest input');
  });
});

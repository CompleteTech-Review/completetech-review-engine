import { describe, expect, it } from 'vitest';
import { compareDbtModelMaterialization } from '../src/dbt-model-materialization.js';

const model = (
  unique_id: string,
  materialized: string | undefined,
  options: Record<string, unknown> = {},
) => ({
  unique_id,
  resource_type: 'model',
  package_name: unique_id.split('.')[1],
  name: unique_id.split('.').at(-1),
  ...(materialized === undefined ? {} : { materialized }),
  materialization_resolved: materialized !== undefined,
  ...options,
});
const manifest = (models: unknown[]) => ({ models });
const compare = (base: unknown[], head: unknown[]) =>
  compareDbtModelMaterialization({ base: manifest(base) as never, head: manifest(head) as never });

describe('dbt model materialization comparison', () => {
  it.each(['table', 'view', 'incremental'])(
    'detects retained %s to ephemeral transition',
    (kind) => {
      const result = compare(
        [model(`model.pkg.orders_${kind}`, kind)],
        [model(`model.pkg.orders_${kind}`, 'ephemeral')],
      );
      expect(result.findings).toEqual([
        {
          code: 'persisted-to-ephemeral',
          model_id: `model.pkg.orders_${kind}`,
          package_name: 'pkg',
          name: `orders_${kind}`,
          before_materialization: kind,
          after_materialization: 'ephemeral',
          evidenceLevel: 'model_inferred',
        },
      ]);
      expect(result.diagnostics).toEqual([]);
    },
  );

  it('detects the reverse transition with prior and current kinds', () => {
    const result = compare(
      [model('model.pkg.orders', 'ephemeral')],
      [model('model.pkg.orders', 'incremental')],
    );
    expect(result.findings[0]).toMatchObject({
      code: 'ephemeral-to-persisted',
      before_materialization: 'ephemeral',
      after_materialization: 'incremental',
    });
  });

  it('compares normalized effective settings, ignores manifest order, and keeps packages distinct', () => {
    const result = compare(
      [model('model.a.shared', 'table'), model('model.b.shared', 'view')],
      [model('model.b.shared', 'ephemeral'), model('model.a.shared', 'ephemeral')],
    );
    expect(result.findings.map((finding) => finding.model_id)).toEqual([
      'model.a.shared',
      'model.b.shared',
    ]);
  });

  it('ignores unchanged and non-retained models and reports unavailable or excluded settings as diagnostics', () => {
    const result = compare(
      [
        model('model.pkg.custom', 'custom'),
        model('model.pkg.disabled', 'table', { enabled: false }),
        model('model.pkg.unknown', 'custom'),
        model('model.pkg.unresolved', 'table'),
        model('model.pkg.same', 'table'),
      ],
      [
        model('model.pkg.custom', 'ephemeral'),
        model('model.pkg.disabled', 'ephemeral', { enabled: false }),
        model('model.pkg.unknown', 'ephemeral'),
        model('model.pkg.unresolved', 'ephemeral', { materialization_resolved: false }),
        model('model.pkg.same', 'table'),
      ],
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map(({ code, model_id }) => [code, model_id])).toEqual([
      ['unsupported-materialization', 'model.pkg.custom'],
      ['disabled-model', 'model.pkg.disabled'],
      ['disabled-model', 'model.pkg.disabled'],
      ['unsupported-materialization', 'model.pkg.unknown'],
      ['unavailable-effective-materialization', 'model.pkg.unresolved'],
    ]);
  });

  it('rejects duplicate IDs on either side and malformed package attribution', () => {
    expect(() =>
      compare([model('model.pkg.a', 'table'), model('model.pkg.a', 'view')], []),
    ).toThrow();
    expect(() =>
      compare([], [model('model.pkg.a', 'table'), model('model.pkg.a', 'view')]),
    ).toThrow();
    expect(() => compare([model('model.pkg.a', 'table', { package_name: 'other' })], [])).toThrow();
  });
});

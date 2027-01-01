import { describe, expect, it } from 'vitest';
import { compareDbtIncrementalKeyColumnRemoval as compare } from '../src/dbt-incremental-key-column-removal.js';

const model = (unique_id: string, unique_key: unknown = 'id', materialized = 'incremental') => ({
  unique_id,
  config: { materialized, unique_key },
});
const manifest = (...models: object[]) => ({ models });
const projection = (unique_id: string, columns: string[] | null) => ({ unique_id, columns });
const side = (models: object[], projections: object[]) => ({ manifest: { models }, projections });
const run = (base: object, head: object) => compare({ base: base as never, head: head as never });
const id = 'model.shop.orders';

describe('dbt incremental key column removal', () => {
  it('reports a removed scalar merge key with its model and key position', () => {
    const result = run(
      side([model(id)], [projection(id, ['id', 'amount'])]),
      side([model(id)], [projection(id, ['amount'])]),
    );
    expect(result.findings).toEqual([
      { model_id: id, key_position: 0, column: 'id', evidenceLevel: 'model_inferred' },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports each lost component of a stable ordered composite key only', () => {
    const result = run(
      side([model(id, ['tenant_id', 'order_id'])], [projection(id, ['tenant_id', 'order_id'])]),
      side([model(id, ['tenant_id', 'order_id'])], [projection(id, ['order_id'])]),
    );
    expect(result.findings.map(({ key_position, column }) => [key_position, column])).toEqual([
      [0, 'tenant_id'],
    ]);
  });

  it('does not compare changed keys, including simultaneous alias and key updates', () => {
    const result = run(
      side([model(id, 'old_id')], [projection(id, ['old_id'])]),
      side([model(id, 'new_id')], [projection(id, ['new_id'])]),
    );
    expect(result.findings).toEqual([]);
  });

  it('keeps unchanged columns and keys clear, and treats scalar and singleton list as equal', () => {
    const result = run(
      side([model(id, 'id')], [projection(id, ['id', 'amount'])]),
      side([model(id, ['id'])], [projection(id, ['id'])]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('isolates identical model names in different packages and model versions', () => {
    const a = 'model.shop.orders_v1';
    const b = 'model.other.orders_v1';
    const result = run(
      side([model(a), model(b)], [projection(a, ['id']), projection(b, ['id'])]),
      side([model(a), model(b)], [projection(a, []), projection(b, ['id'])]),
    );
    expect(result.findings.map((f) => f.model_id)).toEqual([a]);
  });

  it('matches versioned dbt model identities independently', () => {
    const v1 = 'model.shop.orders.v1';
    const v2 = 'model.shop.orders.v2';
    const result = run(
      side([model(v1), model(v2)], [projection(v1, ['id']), projection(v2, ['id'])]),
      side([model(v1), model(v2)], [projection(v1, []), projection(v2, ['id'])]),
    );
    expect(result.findings.map((finding) => finding.model_id)).toEqual([v1]);
  });

  it('leaves expression keys inconclusive without echoing the expression', () => {
    const secret = 'coalesce(private_key, secret_value)';
    const result = run(
      side([model(id, secret)], [projection(id, ['id'])]),
      side([model(id, secret)], [projection(id, [])]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      code: 'inconclusive',
      model_id: id,
      side: 'base',
      key_position: 0,
      reason: 'sql-expression',
      evidenceLevel: 'model_inferred',
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('reports absent projections as inconclusive and skips nonincremental models', () => {
    const absent = run(side([model(id)], []), side([model(id)], [projection(id, [])]));
    expect(absent.findings).toEqual([]);
    expect(absent.diagnostics.map((d) => d.reason)).toContain('projection-unavailable');
    const table = run(
      side([model(id, 'id', 'table')], [projection(id, ['id'])]),
      side([model(id, 'id', 'table')], [projection(id, [])]),
    );
    expect(table.findings).toEqual([]);
    expect(table.diagnostics).toEqual([]);
  });

  it('does not infer removals from unknown SQL projections', () => {
    const result = run(
      side([model(id)], [projection(id, null)]),
      side([model(id)], [projection(id, null)]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((d) => d.reason)).toContain('unknown-projection');
  });
});

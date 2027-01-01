import { describe, expect, it } from 'vitest';
import { compareDbtSourceColumnRebinding } from '../src/dbt-source-column-rebinding.js';

const source = (unique_id: string, columns: object[], relation_identity = 'relation-a') => ({
  unique_id,
  columns,
  relation_identity,
  resolved: true,
});
const col = (name: string, physical_name = name, classification_ids: string[] = ['pii']) => ({
  name,
  physical_name,
  classification_ids,
});
const model = (unique_id: string, columns: string[]) => ({ unique_id, columns });
const edge = (
  from_id: string,
  from_column_name: string,
  to_model_id: string,
  to_column_name: string,
) => ({
  ...(from_id.startsWith('source.') ? { from_source_id: from_id } : { from_model_id: from_id }),
  from_column_name,
  to_model_id,
  to_column_name,
  resolved: true,
});
const medge = (
  from_model_id: string,
  from_column_name: string,
  to_model_id: string,
  to_column_name: string,
) => ({ from_model_id, from_column_name, to_model_id, to_column_name, resolved: true });
const inventory = (
  sources: object[],
  models: object[],
  column_edges: object[],
  complete = true,
) => ({ complete, sources, models, column_edges });
const compare = (base: object, head: object) =>
  compareDbtSourceColumnRebinding({ base: base as never, head: head as never });

describe('dbt source column rebinding', () => {
  it('finds classified columns exchanged on the same relation and shortest consumer witnesses', () => {
    const base = inventory(
      [source('source.pkg.raw.events', [col('email', 'email_col'), col('phone', 'phone_col')])],
      [
        model('model.pkg.a', ['email', 'phone']),
        model('model.pkg.b', ['email', 'phone']),
        model('model.pkg.out', ['email', 'phone']),
      ],
      [],
    );
    const head = inventory(
      [source('source.pkg.raw.events', [col('email', 'phone_col'), col('phone', 'email_col')])],
      [
        model('model.pkg.a', ['email', 'phone']),
        model('model.pkg.b', ['email', 'phone']),
        model('model.pkg.out', ['email', 'phone']),
      ],
      [
        edge('source.pkg.raw.events', 'email', 'model.pkg.b', 'email'),
        edge('model.pkg.b', 'email', 'model.pkg.out', 'email'),
        edge('source.pkg.raw.events', 'email', 'model.pkg.a', 'email'),
        edge('model.pkg.a', 'email', 'model.pkg.out', 'email'),
        edge('source.pkg.raw.events', 'phone', 'model.pkg.b', 'phone'),
        edge('model.pkg.b', 'phone', 'model.pkg.out', 'phone'),
        edge('source.pkg.raw.events', 'phone', 'model.pkg.a', 'phone'),
        edge('model.pkg.a', 'phone', 'model.pkg.out', 'phone'),
      ],
    );
    const result = compare(base, head);
    expect(result.findings.map((f) => [f.column_name, f.consumer_id, f.witness])).toEqual([
      ['email', 'model.pkg.a', ['source.pkg.raw.events.email', 'model.pkg.a.email']],
      ['email', 'model.pkg.b', ['source.pkg.raw.events.email', 'model.pkg.b.email']],
      [
        'email',
        'model.pkg.out',
        ['source.pkg.raw.events.email', 'model.pkg.a.email', 'model.pkg.out.email'],
      ],
      ['phone', 'model.pkg.a', ['source.pkg.raw.events.phone', 'model.pkg.a.phone']],
      ['phone', 'model.pkg.b', ['source.pkg.raw.events.phone', 'model.pkg.b.phone']],
      [
        'phone',
        'model.pkg.out',
        ['source.pkg.raw.events.phone', 'model.pkg.a.phone', 'model.pkg.out.phone'],
      ],
    ]);
  });

  it('ignores stable bindings, logical renames, relation changes, and unrelated schemas', () => {
    const base = inventory(
      [
        source('source.pkg.raw.keep', [col('email')]),
        source('source.pkg.raw.move', [col('email', 'old')]),
      ],
      [model('model.pkg.consumer', ['email']), model('model.pkg.unrelated', ['email'])],
      [],
    );
    const head = inventory(
      [
        source('source.pkg.raw.keep', [col('email')]),
        source('source.pkg.raw.move', [col('email', 'new')], 'relation-b'),
        source('source.pkg.raw.renamed', [col('email', 'different')]),
      ],
      [model('model.pkg.consumer', ['email']), model('model.pkg.unrelated', ['email'])],
      [edge('source.pkg.raw.move', 'email', 'model.pkg.consumer', 'email')],
    );
    expect(compare(base, head).findings).toEqual([]);
  });

  it('collapses alternate paths to a deterministic shortest witness and handles cycles', () => {
    const before = inventory(
      [source('source.pkg.raw.s', [col('x', 'old')])],
      [model('model.pkg.z', ['x']), model('model.pkg.a', ['x']), model('model.pkg.out', ['x'])],
      [],
    );
    const after = inventory(
      [source('source.pkg.raw.s', [col('x', 'new')])],
      [model('model.pkg.z', ['x']), model('model.pkg.a', ['x']), model('model.pkg.out', ['x'])],
      [
        edge('source.pkg.raw.s', 'x', 'model.pkg.z', 'x'),
        edge('source.pkg.raw.s', 'x', 'model.pkg.a', 'x'),
        medge('model.pkg.z', 'x', 'model.pkg.out', 'x'),
        medge('model.pkg.a', 'x', 'model.pkg.out', 'x'),
        medge('model.pkg.out', 'x', 'model.pkg.a', 'x'),
      ],
    );
    const result = compare(before, after);
    expect(result.findings.find((f) => f.consumer_id === 'model.pkg.out')?.witness).toEqual([
      'source.pkg.raw.s.x',
      'model.pkg.a.x',
      'model.pkg.out.x',
    ]);
    expect(result.findings.filter((f) => f.consumer_id === 'model.pkg.a')).toHaveLength(1);
  });

  it('withholds findings for incomplete or unresolved binding and classification inputs', () => {
    const complete = inventory(
      [source('source.pkg.raw.s', [col('x', 'old')])],
      [model('model.pkg.m', ['x'])],
      [edge('source.pkg.raw.s', 'x', 'model.pkg.m', 'x')],
    );
    const partial = inventory(
      [source('source.pkg.raw.s', [col('x', 'new')])],
      [model('model.pkg.m', ['x'])],
      [edge('source.pkg.raw.s', 'x', 'model.pkg.m', 'x')],
      false,
    );
    expect(compare(complete, partial).findings).toEqual([]);
    const unresolved = inventory(
      [source('source.pkg.raw.s', [{ name: 'x', classification_ids: ['pii'] }])],
      [model('model.pkg.m', ['x'])],
      [edge('source.pkg.raw.s', 'x', 'model.pkg.m', 'x')],
    );
    expect(compare(complete, unresolved).findings).toEqual([]);
    expect(compare(complete, unresolved).diagnostics).toContainEqual({
      code: 'unresolved-source-binding',
      source_id: 'source.pkg.raw.s',
      column_name: 'x',
    });
  });
});

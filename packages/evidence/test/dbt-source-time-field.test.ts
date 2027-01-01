import { describe, expect, it } from 'vitest';
import { compareDbtSourceTimeField } from '../src/dbt-source-time-field.js';

const active = (field: unknown) => ({
  warn_after: { count: 1, period: 'hour' },
  error_after: null,
  loaded_at_field: field,
});
const src = (
  id: string,
  freshness: unknown = active('updated_at'),
  extra: Record<string, unknown> = {},
) => ({ unique_id: id, freshness, ...extra });
const manifest = (sources: unknown[]) => ({ sources });
const compare = (base: unknown, head: unknown) =>
  compareDbtSourceTimeField({ base: base as never, head: head as never });

describe('dbt source timestamp field comparison', () => {
  it('leaves unchanged normalized field identities alone', () => {
    const result = compare(
      manifest([src('source.pkg.raw.orders', active('UPDATED_AT'))]),
      manifest([src('source.pkg.raw.orders', active('updated_at'))]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports known field removal and replacement with source identity and head revision', () => {
    const result = compare(
      manifest([src('source.a.raw.orders'), src('source.b.raw.orders')]),
      manifest([
        src('source.a.raw.orders', active(null)),
        src('source.b.raw.orders', active('ingested_at')),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'timestamp-field-removed',
        source_id: 'source.a.raw.orders',
        base_field: 'updated_at',
        head_field: null,
        revision: 'head',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'timestamp-field-replaced',
        source_id: 'source.b.raw.orders',
        base_field: 'updated_at',
        head_field: 'ingested_at',
        revision: 'head',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps identical source names in different packages distinct', () => {
    const result = compare(
      manifest([src('source.alpha.raw.orders'), src('source.beta.raw.orders')]),
      manifest([
        src('source.alpha.raw.orders', active('created_at')),
        src('source.beta.raw.orders'),
      ]),
    );
    expect(result.findings.map((f) => f.source_id)).toEqual(['source.alpha.raw.orders']);
  });

  it('ignores explicitly disabled freshness checks', () => {
    const result = compare(
      manifest([src('source.pkg.raw.orders')]),
      manifest([src('source.pkg.raw.orders', null)]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes unresolved inheritance, expressions, and incomplete effective inputs', () => {
    const result = compare(
      manifest([
        src('source.pkg.raw.inherit'),
        src('source.pkg.raw.expr'),
        src('source.pkg.raw.partial'),
      ]),
      manifest([
        src('source.pkg.raw.inherit', active('updated_at'), { freshness_resolved: false }),
        src('source.pkg.raw.expr', active('coalesce(updated_at, created_at)')),
        { unique_id: 'source.pkg.raw.partial' },
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unavailable-time-field',
        source_id: 'source.pkg.raw.expr',
        side: 'head',
        reason: 'unresolved-time-field',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-time-field',
        source_id: 'source.pkg.raw.inherit',
        side: 'head',
        reason: 'unresolved-freshness',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-time-field',
        source_id: 'source.pkg.raw.partial',
        side: 'head',
        reason: 'missing-effective-freshness',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('rejects duplicate identities, bounds inputs, and remains stable when inventories reorder', () => {
    const a = [
      src('source.pkg.raw.a', active('old_at')),
      src('source.pkg.raw.b', active('old_at')),
    ];
    const b = [src('source.pkg.raw.a', active('new_at')), src('source.pkg.raw.b', active(null))];
    expect(compare(manifest(a), manifest(b))).toEqual(
      compare(manifest([...a].reverse()), manifest([...b].reverse())),
    );
    expect(() => compare(manifest([a[0], a[0]]), manifest([]))).toThrow(
      'duplicate source unique_id',
    );
    expect(() =>
      compare(
        manifest(Array.from({ length: 5001 }, (_, i) => src(`source.pkg.raw.s${i}`))),
        manifest([]),
      ),
    ).toThrow('source limit exceeded');
  });

  it('does not expose raw expressions or unrelated source metadata', () => {
    const raw = 'CASE WHEN secret_value THEN updated_at END';
    const result = compare(
      manifest([src('source.pkg.raw.orders')]),
      manifest([
        src('source.pkg.raw.orders', active(raw), { raw_code: raw, database: 'private_db' }),
      ]),
    );
    expect(JSON.stringify(result)).not.toContain(raw);
    expect(JSON.stringify(result)).not.toContain('private_db');
  });
});

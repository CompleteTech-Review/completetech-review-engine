import { describe, expect, it } from 'vitest';
import {
  compareDbtSourceFreshnessDisablement,
  type DbtFreshnessDeclaration,
  type DbtFreshnessSource,
} from '../src/dbt-source-freshness-disablement.js';

const table = (name: string, freshness: DbtFreshnessDeclaration = 'omitted', pkg = 'shop') => ({
  unique_id: `source.${pkg}.raw.${name}`,
  freshness,
});
const source = (
  freshness: DbtFreshnessDeclaration,
  tables: DbtFreshnessSource['tables'],
  package_name = 'shop',
): DbtFreshnessSource => ({ package_name, source_name: 'raw', freshness, tables });

const compare = (base: DbtFreshnessSource[], head: DbtFreshnessSource[]) =>
  compareDbtSourceFreshnessDisablement({ base: { sources: base }, head: { sources: head } });

describe('dbt source freshness disablement', () => {
  it.each(['omitted', 'disabled'] as const)(
    'reports both inheriting tables when the default becomes %s and protects the local check',
    (freshness) => {
      const tables = [table('orders'), table('events'), table('users', 'resolved')];
      const result = compare([source('resolved', tables)], [source(freshness, tables)]);
      expect(result).toEqual({
        validatorVersion: '1.0.0',
        evidenceLevel: 'model_inferred',
        diagnostics: [],
        findings: ['source.shop.raw.events', 'source.shop.raw.orders'].map((source_id) => ({
          code: 'source-default-removed',
          source_id,
          base: { source: 'resolved', table: 'omitted', scope: 'source' },
          head: { source: freshness, table: 'omitted', scope: 'source' },
          evidenceLevel: 'model_inferred',
        })),
      });
      expect(
        compare([source('resolved', tables.toReversed())], [source(freshness, tables)]),
      ).toEqual(result);
    },
  );

  it('attributes explicit table suppression and projects only declaration provenance', () => {
    const orders = {
      ...table('orders', 'disabled'),
      filter: 'private filter',
      raw_code: 'private SQL',
    };
    const result = compare(
      [source('resolved', [table('orders'), table('events')])],
      [source('resolved', [orders, table('events')])],
    );
    expect(result.findings).toEqual([
      {
        code: 'table-override-disabled',
        source_id: 'source.shop.raw.orders',
        base: { source: 'resolved', table: 'omitted', scope: 'source' },
        head: { source: 'resolved', table: 'disabled', scope: 'table' },
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('keeps restored inheritance, existing disables and moves between scopes quiet', () => {
    const local = source('omitted', [table('orders', 'resolved')]);
    const inherited = source('resolved', [table('orders')]);
    const disabled = source('resolved', [table('orders', 'disabled')]);
    for (const [base, head] of [
      [disabled, inherited],
      [disabled, disabled],
      [local, inherited],
      [inherited, local],
    ] as const) {
      expect(compare([base], [head])).toMatchObject({ findings: [], diagnostics: [] });
    }
  });

  it('uses the explicit table disable when both scopes change', () => {
    const result = compare(
      [source('resolved', [table('orders')])],
      [source('omitted', [table('orders', 'disabled')])],
    );
    expect(result.findings).toMatchObject([
      { code: 'table-override-disabled', head: { source: 'omitted', table: 'disabled' } },
    ]);
  });

  it('does not fall back through an unknown table declaration', () => {
    const result = compare(
      [source('resolved', [table('orders')])],
      [source('disabled', [table('orders', 'unknown')])],
    );
    expect(result).toMatchObject({
      findings: [],
      diagnostics: [{ side: 'head', scope: 'table', source_id: 'source.shop.raw.orders' }],
    });
  });

  it('distinguishes losing a local check with no fallback from removing a default', () => {
    const result = compare(
      [source('omitted', [table('orders', 'resolved')])],
      [source('omitted', [table('orders')])],
    );
    expect(result.findings).toMatchObject([
      {
        code: 'table-check-removed',
        source_id: 'source.shop.raw.orders',
        base: { source: 'omitted', table: 'resolved', scope: 'table' },
        head: { source: 'omitted', table: 'omitted', scope: 'source' },
      },
    ]);
  });

  it('diagnoses missing or unknown extraction only where it controls the effective check', () => {
    const base = source('resolved', [
      table('orders'),
      table('events', 'unknown'),
      table('users', 'resolved'),
    ]);
    const head = source('unknown', [
      table('users', 'disabled'),
      { unique_id: 'source.shop.raw.events' },
      table('orders'),
    ]);
    const result = compare([base], [head]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unavailable-effective-freshness',
        source_id: 'source.shop.raw.events',
        side: 'base',
        scope: 'table',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-freshness',
        source_id: 'source.shop.raw.events',
        side: 'head',
        scope: 'table',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-freshness',
        source_id: 'source.shop.raw.orders',
        side: 'head',
        scope: 'source',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.findings).toMatchObject([
      { source_id: 'source.shop.raw.users', code: 'table-override-disabled' },
    ]);
    const missing = { package_name: 'shop', source_name: 'raw', tables: [table('orders')] };
    expect(compare([missing], [source('disabled', [table('orders')])])).toMatchObject({
      findings: [],
      diagnostics: [{ side: 'base', scope: 'source' }],
    });
  });

  it('compares only retained qualified IDs and ignores threshold and filter edits', () => {
    const orders = { ...table('orders'), warn_after: 10, filter: 'old' };
    const changed = { ...orders, warn_after: 20, filter: 'new' };
    const other = [table('orders', 'omitted', 'other')];
    const base = [source('resolved', [orders, table('old')]), source('resolved', other, 'other')];
    const head = [
      source('disabled', other, 'other'),
      source('resolved', [changed, table('new', 'disabled')]),
    ];
    const result = compare(base, head);
    expect(result.findings).toMatchObject([{ source_id: 'source.other.raw.orders' }]);
    expect(result.diagnostics).toEqual([]);
    expect(compare(base.toReversed(), head.toReversed())).toEqual(result);
  });

  it('rejects duplicate, mismatched or malformed records even outside the intersection', () => {
    const orders = table('orders');
    const group = source('resolved', [orders]);
    for (const sources of [
      [group, group],
      [source('resolved', [orders, orders])],
      [{ ...group, package_name: 'another' }],
      [{ ...group, source_name: 'other' }],
      [source('resolved', [table('bad.id')])],
      [source('resolved', [table('x'.repeat(512))])],
      [{ ...group, freshness: 'private data' }],
      [{ ...group, tables: [{ ...orders, freshness: null }] }],
      [{ ...group, tables: null }],
      [null],
    ]) {
      expect(() => compare([], sources as DbtFreshnessSource[])).toThrow(
        /^invalid dbt source freshness disablement input$/,
      );
    }
  });

  it('bounds source groups and total tables per inventory', () => {
    const tables = Array.from({ length: 5000 }, (_, i) => table(`t${i}`));
    const full = source('resolved', tables);
    expect(compare([full], [source('disabled', tables)]).findings).toHaveLength(5000);
    expect(() =>
      compare([full, source('resolved', [table('orders', 'omitted', 'other')], 'other')], []),
    ).toThrow();
    expect(() =>
      compare(
        [],
        Array.from({ length: 5001 }, (_, i) => source('omitted', [], `pkg${i}`)),
      ),
    ).toThrow();
  });
});

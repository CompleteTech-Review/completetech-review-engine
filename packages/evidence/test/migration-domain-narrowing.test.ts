import { describe, expect, it } from 'vitest';
import {
  compareMigrationDomainNarrowing,
  type MigrationDomainBinding,
  type MigrationDomainDefinition,
} from '../src/migration-domain-narrowing.js';

const ds = (line: number) => ({ path: 'migrations/domains.sql', line });
const bs = (line: number) => ({ path: 'migrations/tables.sql', line });
const def = (
  schema: string,
  name: string,
  length: number,
  line: number,
): MigrationDomainDefinition => ({
  schema,
  name,
  shape: { kind: 'character', family: 'character', length, unit: 'characters' },
  source: ds(line),
});
const bind = (
  schema: string,
  table: string,
  column: string,
  domainSchema: string,
  domainName: string,
  line: number,
): MigrationDomainBinding => ({
  schema,
  table,
  column,
  domainSchema,
  domainName,
  source: bs(line),
});
const snapshot = (domains: MigrationDomainDefinition[], bindings: MigrationDomainBinding[]) => ({
  complete: true,
  domains,
  bindings,
});

describe('migration domain narrowing', () => {
  it('attributes a shared domain narrowing to its definition and every bound column location', () => {
    const result = compareMigrationDomainNarrowing({
      before: snapshot(
        [def('types', 'short_text', 80, 2)],
        [
          bind('app', 'customers', 'name', 'types', 'short_text', 10),
          bind('app', 'orders', 'label', 'types', 'short_text', 20),
        ],
      ),
      after: snapshot(
        [def('types', 'short_text', 24, 3)],
        [
          bind('app', 'customers', 'name', 'types', 'short_text', 11),
          bind('app', 'orders', 'label', 'types', 'short_text', 21),
        ],
      ),
    });
    expect(
      result.diagnostics.map((d) =>
        d.code === 'reduced-domain-character-capacity'
          ? [d.code, d.column.table, d.domainSources, d.columnSources]
          : [d.code],
      ),
    ).toEqual([
      ['reduced-domain-character-capacity', 'customers', [ds(2), ds(3)], [bs(10), bs(11)]],
      ['reduced-domain-character-capacity', 'orders', [ds(2), ds(3)], [bs(20), bs(21)]],
    ]);
    expect(result.provenance.maxEvidenceLevel).toBe('static_tool');
  });

  it('keeps same-name domains in different schemas separate and ignores widening or equality', () => {
    const result = compareMigrationDomainNarrowing({
      before: snapshot(
        [def('a', 'text', 40, 1), def('b', 'text', 40, 2)],
        [bind('app', 't', 'a', 'a', 'text', 3), bind('app', 't', 'b', 'b', 'text', 4)],
      ),
      after: snapshot(
        [def('a', 'text', 20, 5), def('b', 'text', 60, 6)],
        [bind('app', 't', 'a', 'a', 'text', 7), bind('app', 't', 'b', 'b', 'text', 8)],
      ),
    });
    expect(result.diagnostics.map((d) => d.domain.schema)).toEqual(['a']);
  });

  it('detects decimal scale and integral capacity losses through a shared domain', () => {
    const decimal = (
      precision: number,
      scale: number,
      line: number,
    ): MigrationDomainDefinition => ({
      schema: 'types',
      name: 'money',
      shape: { kind: 'decimal', precision, scale },
      source: ds(line),
    });
    const binding = bind('app', 'invoice', 'amount', 'types', 'money', 10);
    const result = compareMigrationDomainNarrowing({
      before: snapshot([decimal(10, 2, 1)], [binding]),
      after: snapshot([decimal(9, 4, 2)], [binding]),
    });
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'reduced-domain-decimal-integral-capacity',
    ]);
    const scaleLoss = compareMigrationDomainNarrowing({
      before: snapshot([decimal(10, 4, 1)], [binding]),
      after: snapshot([decimal(12, 2, 2)], [binding]),
    });
    expect(scaleLoss.diagnostics.map((d) => d.code)).toEqual(['reduced-domain-decimal-scale']);
  });

  it('distinguishes unresolved references from a resolved unchanged capacity', () => {
    const binding = bind('app', 't', 'c', 'types', 'missing', 4);
    const unresolved = compareMigrationDomainNarrowing({
      before: snapshot([], [binding]),
      after: snapshot([], [binding]),
    });
    expect(unresolved.diagnostics).toEqual([
      {
        code: 'domain-reference-unresolved',
        domain: { schema: 'types', name: 'missing' },
        column: { schema: 'app', table: 't', column: 'c' },
        side: 'both',
        columnSources: [bs(4), bs(4)],
      },
    ]);
    const safe = compareMigrationDomainNarrowing({
      before: snapshot([def('types', 'missing', 12, 1)], [binding]),
      after: snapshot([def('types', 'missing', 12, 2)], [binding]),
    });
    expect(safe.diagnostics).toEqual([]);
  });

  it('rejects incomplete, duplicate, oversized and unsupported nested domain inventories', () => {
    const d = def('types', 'text', 10, 1);
    const b = bind('app', 't', 'c', 'types', 'text', 2);
    expect(() =>
      compareMigrationDomainNarrowing({
        before: { ...snapshot([d], [b]), complete: false },
        after: snapshot([d], [b]),
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationDomainNarrowing({ before: snapshot([d, d], [b]), after: snapshot([d], [b]) }),
    ).toThrow('invalid domain inventory');
    expect(() =>
      compareMigrationDomainNarrowing({
        before: snapshot([{ ...d, shape: { kind: 'nested-domain' } as never }], [b]),
        after: snapshot([d], [b]),
      }),
    ).toThrow('unsupported nested domain');
    expect(() =>
      compareMigrationDomainNarrowing({
        before: snapshot(
          Array.from({ length: 10001 }, (_, i) => def('types', `d${i}`, 10, 1)),
          [],
        ),
        after: snapshot([], []),
      }),
    ).toThrow('invalid inventory');
  });
});

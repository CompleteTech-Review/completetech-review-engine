import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationListPartitionDelta,
  type ListPartitionInventory,
  type MigrationListPartitionDeltaInput,
} from '../src/migration-list-partition-delta.js';

const source = { path: 'migrations/041_list.sql', line: 18 };
const child = (table: string) => ({ schema: 'app', table });
const value = (value: string | number | boolean) => ({ kind: 'value' as const, value });
const sqlNull = { kind: 'sql-null' as const };
const inv = (
  partitions: ListPartitionInventory['partitions'],
  overrides: Partial<ListPartitionInventory> = {},
): ListPartitionInventory => ({
  complete: true,
  schema: 'app',
  table: 'events',
  partitionKey: 'tenant_code',
  keyType: 'text',
  partitions,
  ...overrides,
});
const input = (
  before: ListPartitionInventory,
  after: ListPartitionInventory,
): MigrationListPartitionDeltaInput => ({ before, after, sources: [source] });

describe('migration list partition delta', () => {
  it('tracks explicit values, SQL NULL, text "null", and moves to and from default independently', () => {
    const result = compareMigrationListPartitionDelta(
      input(
        inv([
          { child: child('p_a'), values: [value('null'), value('a'), sqlNull] },
          { child: child('p_d'), default: true },
        ]),
        inv([
          { child: child('p_b'), values: [value('null'), value('a')] },
          { child: child('p_d'), default: true },
        ]),
      ),
    );
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'list-value-reassigned',
        witness: sqlNull,
        previousRoute: { kind: 'child', child: child('p_a') },
        nextRoute: { kind: 'default' },
        sources: [source],
      }),
      expect.objectContaining({
        code: 'list-value-reassigned',
        witness: value('a'),
        previousRoute: { kind: 'child', child: child('p_a') },
        nextRoute: { kind: 'child', child: child('p_b') },
      }),
      expect.objectContaining({
        code: 'list-value-reassigned',
        witness: value('null'),
        previousRoute: { kind: 'child', child: child('p_a') },
        nextRoute: { kind: 'child', child: child('p_b') },
      }),
    ]);
  });

  it('reports lost coverage, a newly catching default and values leaving default', () => {
    const result = compareMigrationListPartitionDelta(
      input(
        inv([
          { child: child('p_a'), values: [value('lost')] },
          { child: child('p_d'), default: true },
        ]),
        inv([{ child: child('p_new_default'), default: true }]),
      ),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'list-value-reassigned',
        witness: value('lost'),
        previousRoute: { kind: 'child', child: child('p_a') },
        nextRoute: { kind: 'default' },
      }),
    ]);
  });

  it('reports actual coverage loss when neither an explicit member nor default catches a value', () => {
    const result = compareMigrationListPartitionDelta(
      input(
        inv([{ child: child('p_a'), values: [value('gone')] }]),
        inv([{ child: child('p_a'), values: [] }]),
      ),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'list-value-lost', witness: value('gone') }),
    ]);
  });

  it('ignores list ordering and returns inconclusive for conflicting membership or incomplete inventory', () => {
    const ordered = compareMigrationListPartitionDelta(
      input(
        inv([{ child: child('p1'), values: [value('a'), value('b')] }]),
        inv([{ child: child('p1'), values: [value('b'), value('a')] }]),
      ),
    );
    expect(ordered.diagnostics).toEqual([]);
    const conflict = compareMigrationListPartitionDelta(
      input(
        inv([
          { child: child('p1'), values: [value('a')] },
          { child: child('p2'), values: [value('a')] },
        ]),
        inv([]),
      ),
    );
    expect(conflict.diagnostics).toEqual([]);
    expect(conflict.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'conflicting-value-membership',
        side: 'before',
        witness: value('a'),
      }),
    ]);
    expect(
      compareMigrationListPartitionDelta(input(inv([], { complete: false }), inv([]))).inconclusive,
    ).toEqual([{ code: 'inconclusive', reason: 'incomplete-inventory' }]);
  });

  it('rejects a value duplicated across members of one child and catches changed key identity', () => {
    const duplicate = compareMigrationListPartitionDelta(
      input(
        inv([
          { child: child('p1'), values: [value(1)] },
          { child: child('p1'), values: [value(2)] },
        ]),
        inv([]),
      ),
    );
    expect(duplicate.inconclusive).toEqual([
      expect.objectContaining({ reason: 'ambiguous-child-identity' }),
    ]);
    expect(
      compareMigrationListPartitionDelta(input(inv([]), inv([], { keyType: 'integer' })))
        .inconclusive,
    ).toEqual([expect.objectContaining({ reason: 'changed-key-type' })]);
  });

  it('replays the local corpus and scores exact witnesses with unknowns kept separate', () => {
    const corpus = JSON.parse(
      readFileSync(
        new URL(
          '../../../fixtures/evaluation/migration-list-partition-delta-v1/corpus.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      version: number;
      cases: (MigrationListPartitionDeltaInput & {
        id: string;
        label: 'clean' | 'defect' | 'unknown';
        expected: unknown[];
      })[];
    };
    expect(corpus.version).toBe(1);
    let tp = 0,
      fp = 0,
      fn = 0;
    const unknown: string[] = [];
    for (const example of corpus.cases) {
      const result = compareMigrationListPartitionDelta(example);
      if (example.label === 'unknown') {
        unknown.push(example.id);
        expect(result.diagnostics).toEqual([]);
        expect(result.inconclusive.length).toBeGreaterThan(0);
        continue;
      }
      const exact = (x: unknown) => JSON.stringify(x);
      const remaining = new Map(
        example.expected.map((w) => [
          exact(w),
          example.expected.filter((v) => exact(v) === exact(w)).length,
        ]),
      );
      for (const actual of result.diagnostics) {
        const k = exact(actual.witness);
        const count = remaining.get(k) ?? 0;
        if (count) {
          tp++;
          remaining.set(k, count - 1);
        } else fp++;
      }
      fn += [...remaining.values()].reduce((n, count) => n + count, 0);
      expect(result.provenance.maxEvidenceLevel).toBe('static_tool');
      if (example.label === 'clean') expect(result.diagnostics).toEqual([]);
    }
    expect({ tp, fp, fn, unknown }).toEqual({
      tp: 6,
      fp: 0,
      fn: 0,
      unknown: ['incomplete-inventory'],
    });
  });
});

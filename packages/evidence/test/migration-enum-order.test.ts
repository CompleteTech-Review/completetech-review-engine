import { describe, expect, it } from 'vitest';
import {
  compareMigrationEnumOrder,
  type EnumOrderDefinition,
  type MigrationEnumOrderInput,
} from '../src/migration-enum-order.js';

const ref = { path: 'migrations/003.sql', line: 12 };
const ref2 = { path: 'migrations/001.sql', line: 4 };

const enumType = (
  schema: string,
  type: string,
  labels: string[],
  ordering: EnumOrderDefinition['ordering'] = 'ordered',
): EnumOrderDefinition => ({ schema, type, ordering, labels });

const base = (): MigrationEnumOrderInput => ({
  before: {
    complete: true,
    enums: [enumType('app', 'priority', ['low', 'medium', 'high'])],
  },
  after: {
    complete: true,
    enums: [enumType('app', 'priority', ['low', 'high', 'medium'])],
  },
  sources: [ref],
});

describe('migration enum order', () => {
  it('detects swapped surviving labels with a single deterministic witness pair and provenance', () => {
    const input = base();
    const copy = structuredClone(input);

    expect(compareMigrationEnumOrder(input)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'reordered-enum-labels',
          enum: { schema: 'app', type: 'priority' },
          witness: { first: 'medium', second: 'high' },
          sources: [ref],
        },
      ],
    });
    expect(input).toEqual(copy);
  });

  it('ignores insertion at the front, middle, or end when surviving order is preserved', () => {
    const input: MigrationEnumOrderInput = {
      before: {
        complete: true,
        enums: [enumType('app', 'priority', ['zeta', 'alpha', 'middle'])],
      },
      after: {
        complete: true,
        enums: [
          enumType('app', 'priority', ['front', 'zeta', 'between', 'alpha', 'middle', 'end']),
        ],
      },
      sources: [ref],
    };

    expect(compareMigrationEnumOrder(input).diagnostics).toEqual([]);
  });

  it('does not treat text sorting as enum order', () => {
    const unchanged: MigrationEnumOrderInput = {
      before: {
        complete: true,
        enums: [enumType('app', 'tier', ['zeta', 'Beta', 'alpha'])],
      },
      after: {
        complete: true,
        enums: [enumType('app', 'tier', ['zeta', 'Beta', 'alpha'])],
      },
      sources: [ref],
    };
    expect(compareMigrationEnumOrder(unchanged).diagnostics).toEqual([]);

    const sortedAlphabetically: MigrationEnumOrderInput = {
      before: {
        complete: true,
        enums: [enumType('app', 'tier', ['zeta', 'Beta', 'alpha'])],
      },
      after: {
        complete: true,
        enums: [enumType('app', 'tier', ['Beta', 'alpha', 'zeta'])],
      },
      sources: [ref],
    };
    expect(compareMigrationEnumOrder(sortedAlphabetically).diagnostics).toEqual([
      {
        code: 'reordered-enum-labels',
        enum: { schema: 'app', type: 'tier' },
        witness: { first: 'zeta', second: 'alpha' },
        sources: [ref],
      },
    ]);
  });

  it('handles simultaneous deletion and reordering using only surviving labels', () => {
    const input: MigrationEnumOrderInput = {
      before: {
        complete: true,
        enums: [enumType('app', 'state', ['draft', 'queued', 'running', 'done'])],
      },
      after: {
        complete: true,
        enums: [enumType('app', 'state', ['done', 'queued', 'archived'])],
      },
      sources: [ref, ref2],
    };

    expect(compareMigrationEnumOrder(input).diagnostics).toEqual([
      {
        code: 'reordered-enum-labels',
        enum: { schema: 'app', type: 'state' },
        witness: { first: 'queued', second: 'done' },
        sources: [ref2, ref],
      },
    ]);
  });

  it('ignores deletion when remaining labels keep their relative order', () => {
    const input: MigrationEnumOrderInput = {
      before: {
        complete: true,
        enums: [enumType('app', 'state', ['draft', 'queued', 'running', 'done'])],
      },
      after: {
        complete: true,
        enums: [enumType('app', 'state', ['draft', 'done'])],
      },
      sources: [ref],
    };

    expect(compareMigrationEnumOrder(input).diagnostics).toEqual([]);
  });

  it('matches exact schema and type names independently across schemas', () => {
    const input: MigrationEnumOrderInput = {
      before: {
        complete: true,
        enums: [
          enumType('b', 'status', ['one', 'two', 'three']),
          enumType('a', 'status', ['one', 'two', 'three']),
          enumType('a', 'Status', ['one', 'two']),
        ],
      },
      after: {
        complete: true,
        enums: [
          enumType('b', 'status', ['two', 'one', 'three']),
          enumType('a', 'status', ['one', 'two', 'three']),
          enumType('a', 'Status', ['two', 'one']),
        ],
      },
      sources: [ref],
    };

    expect(compareMigrationEnumOrder(input).diagnostics).toEqual([
      {
        code: 'reordered-enum-labels',
        enum: { schema: 'a', type: 'Status' },
        witness: { first: 'one', second: 'two' },
        sources: [ref],
      },
      {
        code: 'reordered-enum-labels',
        enum: { schema: 'b', type: 'status' },
        witness: { first: 'one', second: 'two' },
        sources: [ref],
      },
    ]);
  });

  it('emits only one witness pair even when many inversions exist', () => {
    const reversed = ['l0', 'l1', 'l2', 'l3', 'l4', 'l5'];
    const input: MigrationEnumOrderInput = {
      before: {
        complete: true,
        enums: [enumType('app', 'many', reversed)],
      },
      after: {
        complete: true,
        enums: [enumType('app', 'many', [...reversed].reverse())],
      },
      sources: [ref],
    };

    expect(compareMigrationEnumOrder(input).diagnostics).toEqual([
      {
        code: 'reordered-enum-labels',
        enum: { schema: 'app', type: 'many' },
        witness: { first: 'l4', second: 'l5' },
        sources: [ref],
      },
    ]);
  });

  it('ignores types added or removed entirely', () => {
    const input: MigrationEnumOrderInput = {
      before: { complete: true, enums: [enumType('app', 'gone', ['a', 'b'])] },
      after: { complete: true, enums: [enumType('app', 'added', ['b', 'a'])] },
      sources: [ref],
    };

    expect(compareMigrationEnumOrder(input).diagnostics).toEqual([]);
  });

  it('rejects repeated labels, duplicate types, malformed values, and oversized inventories', () => {
    const input = base();
    expect(() =>
      compareMigrationEnumOrder({
        ...input,
        before: { complete: true, enums: [enumType('app', 'priority', ['dup', 'dup'])] },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationEnumOrder({
        ...input,
        after: { complete: true, enums: [enumType('app', 'priority', ['a', 'b', 'a'])] },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationEnumOrder({
        ...input,
        before: { complete: true, enums: [input.before.enums[0]!, input.before.enums[0]!] },
      }),
    ).toThrow('invalid inventory');
    for (const labels of [[''], ['   '], ['x\n'], ['x'.repeat(257)]]) {
      expect(() =>
        compareMigrationEnumOrder({
          ...input,
          before: { complete: true, enums: [enumType('app', 'priority', labels)] },
        }),
      ).toThrow('invalid inventory');
    }
    expect(() =>
      compareMigrationEnumOrder({
        ...input,
        before: { complete: true, enums: Array(10001).fill(enumType('app', 'priority', [])) },
      }),
    ).toThrow('invalid inventory');
  });

  it('rejects unknown ordering semantics and incomplete inventories', () => {
    const input = base();
    expect(() =>
      compareMigrationEnumOrder({
        ...input,
        before: {
          complete: true,
          enums: [enumType('app', 'priority', ['low', 'high'], 'unknown')],
        },
      }),
    ).toThrow('unknown ordering semantics');
    expect(() =>
      compareMigrationEnumOrder({
        ...input,
        after: {
          complete: true,
          enums: [enumType('app', 'priority', ['low', 'high'], 'unknown')],
        },
      }),
    ).toThrow('unknown ordering semantics');
    expect(() =>
      compareMigrationEnumOrder({
        ...input,
        before: { ...input.before, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationEnumOrder({
        ...input,
        after: { ...input.after, complete: false },
      }),
    ).toThrow('incomplete inventory');
  });

  it('validates and preserves source references without duplicates', () => {
    const input = base();
    expect(() => compareMigrationEnumOrder({ ...input, sources: [] })).toThrow('invalid input');
    expect(() => compareMigrationEnumOrder({ ...input, sources: [ref, ref] })).toThrow(
      'invalid source',
    );
    expect(() =>
      compareMigrationEnumOrder({
        ...input,
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationEnumOrder({
        ...input,
        sources: [{ path: 'migrations/001.sql', line: 0 }],
      }),
    ).toThrow('invalid source');
  });
});

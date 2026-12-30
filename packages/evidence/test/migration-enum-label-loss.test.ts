import { describe, expect, it } from 'vitest';
import {
  compareMigrationEnumLabels,
  type MigrationEnumInput,
} from '../src/migration-enum-label-loss.js';

const ref = { path: 'migrations/002.sql', line: 8 };
const enumType = (schema: string, type: string, labels: string[]) => ({ schema, type, labels });
const base = (): MigrationEnumInput => ({
  before: {
    complete: true,
    enums: [enumType('app', 'state', ['new', 'ready', 'closed'])],
  },
  after: {
    complete: true,
    enums: [enumType('app', 'state', ['new', 'ready'])],
  },
  sources: [ref],
});

describe('migration enum label loss', () => {
  it('reports removed labels on retained types with deterministic provenance', () => {
    const input = base();
    const copy = structuredClone(input);
    expect(compareMigrationEnumLabels(input)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'removed-enum-label',
          enum: { schema: 'app', type: 'state' },
          label: 'closed',
          sources: [ref],
        },
      ],
    });
    expect(input).toEqual(copy);
  });

  it('preserves case-sensitive label identity and ignores additions and label order', () => {
    const input: MigrationEnumInput = {
      ...base(),
      before: { complete: true, enums: [enumType('app', 'state', ['ready', 'Ready', 'old'])] },
      after: { complete: true, enums: [enumType('app', 'state', ['added', 'ready'])] },
    };
    expect(compareMigrationEnumLabels(input).diagnostics).toEqual([
      {
        code: 'removed-enum-label',
        enum: { schema: 'app', type: 'state' },
        label: 'Ready',
        sources: [ref],
      },
      {
        code: 'removed-enum-label',
        enum: { schema: 'app', type: 'state' },
        label: 'old',
        sources: [ref],
      },
    ]);
  });

  it('matches exact schema and type names, including same type names in two schemas', () => {
    const input: MigrationEnumInput = {
      ...base(),
      before: {
        complete: true,
        enums: [enumType('a', 'status', ['gone']), enumType('b', 'status', ['kept'])],
      },
      after: {
        complete: true,
        enums: [enumType('a', 'status', []), enumType('b', 'status', ['kept'])],
      },
    };
    expect(compareMigrationEnumLabels(input).diagnostics).toEqual([
      {
        code: 'removed-enum-label',
        enum: { schema: 'a', type: 'status' },
        label: 'gone',
        sources: [ref],
      },
    ]);
  });

  it('does not report disappearance of a whole type or labels on a new type', () => {
    const input: MigrationEnumInput = {
      ...base(),
      before: { complete: true, enums: [enumType('app', 'gone', ['old'])] },
      after: { complete: true, enums: [enumType('app', 'new', ['fresh'])] },
    };
    expect(compareMigrationEnumLabels(input).diagnostics).toEqual([]);
  });

  it('rejects incomplete, duplicate, malformed, and oversized inventories', () => {
    const input = base();
    expect(() =>
      compareMigrationEnumLabels({ ...input, before: { ...input.before, complete: false } }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationEnumLabels({
        ...input,
        before: { complete: true, enums: [input.before.enums[0]!, input.before.enums[0]!] },
      }),
    ).toThrow('invalid inventory');
    for (const labels of [['dup', 'dup'], [''], ['   '], ['x\n'], ['x'.repeat(257)]]) {
      expect(() =>
        compareMigrationEnumLabels({
          ...input,
          before: { complete: true, enums: [enumType('app', 'state', labels)] },
        }),
      ).toThrow();
    }
    expect(() =>
      compareMigrationEnumLabels({
        ...input,
        before: { complete: true, enums: Array(10001).fill(enumType('app', 'state', [])) },
      }),
    ).toThrow('invalid inventory');
    expect(() => compareMigrationEnumLabels({ ...input, sources: [] })).toThrow('invalid input');
  });
});

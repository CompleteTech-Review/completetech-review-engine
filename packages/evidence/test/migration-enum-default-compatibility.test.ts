import { describe, expect, it } from 'vitest';
import {
  compareMigrationEnumDefaults,
  type MigrationEnumDefaultInput,
} from '../src/migration-enum-default-compatibility.js';

const source = { path: 'migrations/010.sql', line: 12 };
const enumDef = (schema: string, type: string, labels: string[], complete = true) => ({
  schema,
  type,
  labels,
  complete,
});
const column = (
  schema: string,
  table: string,
  name: string,
  enumSchema: string,
  enumType: string,
  defaultValue:
    { readonly kind: 'literal'; readonly value: string | null } | { readonly kind: 'unknown' },
) => ({
  schema,
  table,
  column: name,
  enum: { schema: enumSchema, type: enumType },
  default: defaultValue,
});
const literal = (value: string | null) => ({ kind: 'literal' as const, value });
const base = (): MigrationEnumDefaultInput => ({
  before: {
    complete: true,
    enums: [enumDef('app', 'state', ['new', 'ready', 'closed'])],
    columns: [column('app', 'jobs', 'state', 'app', 'state', literal('closed'))],
  },
  after: {
    complete: true,
    enums: [enumDef('app', 'state', ['new', 'ready'])],
    columns: [column('app', 'jobs', 'state', 'app', 'state', literal('closed'))],
  },
  sources: [source],
});

describe('migration enum default compatibility', () => {
  it('reports a formerly valid default left outside the retained enum domain', () => {
    expect(compareMigrationEnumDefaults(base())).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'default-outside-enum-domain',
          column: { schema: 'app', table: 'jobs', column: 'state' },
          enum: { schema: 'app', type: 'state' },
          default: 'closed',
          sources: [source],
        },
      ],
      unassessable: [],
    });
  });

  it('accepts a simultaneous default repair and ignores label ordering', () => {
    const input: MigrationEnumDefaultInput = {
      ...base(),
      after: {
        complete: true,
        enums: [enumDef('app', 'state', ['ready', 'new'])],
        columns: [column('app', 'jobs', 'state', 'app', 'state', literal('ready'))],
      },
    };
    expect(compareMigrationEnumDefaults(input).diagnostics).toEqual([]);
  });

  it('does not treat a reordered but unchanged label inventory as a regression', () => {
    const input: MigrationEnumDefaultInput = {
      ...base(),
      before: {
        ...base().before,
        enums: [enumDef('app', 'state', ['new', 'ready', 'closed'])],
      },
      after: {
        ...base().after,
        enums: [enumDef('app', 'state', ['closed', 'new', 'ready'])],
      },
    };
    expect(compareMigrationEnumDefaults(input)).toMatchObject({
      diagnostics: [],
      unassessable: [],
    });
  });

  it('checks a switched enum type using its own fully qualified labels', () => {
    const input: MigrationEnumDefaultInput = {
      ...base(),
      before: {
        complete: true,
        enums: [enumDef('app', 'old_state', ['closed']), enumDef('app', 'new_state', ['open'])],
        columns: [column('app', 'jobs', 'state', 'app', 'old_state', literal('closed'))],
      },
      after: {
        complete: true,
        enums: [enumDef('app', 'old_state', ['closed']), enumDef('app', 'new_state', ['open'])],
        columns: [column('app', 'jobs', 'state', 'app', 'new_state', literal('closed'))],
      },
    };
    expect(compareMigrationEnumDefaults(input).diagnostics[0]).toMatchObject({
      code: 'default-outside-enum-domain',
      enum: { schema: 'app', type: 'new_state' },
      default: 'closed',
    });
  });

  it('matches fully qualified columns and enum identities across schemas', () => {
    const input: MigrationEnumDefaultInput = {
      ...base(),
      before: {
        complete: true,
        enums: [enumDef('a', 'state', ['old']), enumDef('b', 'state', ['keep'])],
        columns: [
          column('a', 'jobs', 'state', 'a', 'state', literal('old')),
          column('b', 'jobs', 'state', 'b', 'state', literal('keep')),
        ],
      },
      after: {
        complete: true,
        enums: [enumDef('a', 'state', []), enumDef('b', 'state', ['keep'])],
        columns: [
          column('a', 'jobs', 'state', 'a', 'state', literal('old')),
          column('b', 'jobs', 'state', 'b', 'state', literal('keep')),
        ],
      },
    };
    expect(compareMigrationEnumDefaults(input).diagnostics).toHaveLength(1);
    expect(compareMigrationEnumDefaults(input).diagnostics[0]?.column.schema).toBe('a');
  });

  it('treats explicit null as resolved and unknown expressions as unassessable', () => {
    const input: MigrationEnumDefaultInput = {
      ...base(),
      before: {
        ...base().before,
        columns: [column('app', 'jobs', 'state', 'app', 'state', literal(null))],
      },
      after: {
        ...base().after,
        columns: [column('app', 'jobs', 'state', 'app', 'state', literal(null))],
      },
    };
    expect(compareMigrationEnumDefaults(input)).toMatchObject({
      diagnostics: [],
      unassessable: [],
    });
    const unknownDefault: MigrationEnumDefaultInput = {
      ...input,
      after: {
        ...input.after,
        columns: [column('app', 'jobs', 'state', 'app', 'state', { kind: 'unknown' })],
      },
    };
    expect(compareMigrationEnumDefaults(unknownDefault)).toMatchObject({
      diagnostics: [],
      unassessable: [{ code: 'unresolved-default' }],
    });
  });

  it('distinguishes incomplete inventories from a clean comparison', () => {
    const input: MigrationEnumDefaultInput = {
      ...base(),
      after: {
        ...base().after,
        enums: [enumDef('app', 'state', ['new'], false)],
      },
    };
    expect(compareMigrationEnumDefaults(input)).toMatchObject({
      diagnostics: [],
      unassessable: [{ code: 'incomplete-enum-labels' }],
    });
    const incomplete: MigrationEnumDefaultInput = {
      ...input,
      after: { ...input.after, complete: false },
    };
    expect(compareMigrationEnumDefaults(incomplete)).toMatchObject({
      diagnostics: [],
      unassessable: [{ code: 'incomplete-inventory', side: 'after' }],
    });
  });
});

import { describe, expect, it } from 'vitest';
import type { MigrationSource } from '../src/migration-column-delta.js';
import {
  analyzeRequiredColumnAdditions,
  type AdditionSafeguardObservation,
} from '../src/migration-required-additions.js';

const col = (schema: string, table: string, column: string, nullable = true) => ({
  schema,
  table,
  column,
  nullable,
});
const ref = { path: 'migrations/002.sql', line: 7 };
const obs = (
  schema: string,
  table: string,
  column: string,
  hasDefault: AdditionSafeguardObservation['hasDefault'],
  hasBackfill: AdditionSafeguardObservation['hasBackfill'],
): AdditionSafeguardObservation => ({
  column: { schema, table, column },
  hasDefault,
  hasBackfill,
});

const base = () => ({
  before: {
    complete: true,
    columns: [col('public', 'users', 'id', false), col('audit', 'users', 'id', false)],
  },
  after: {
    complete: true,
    columns: [col('public', 'users', 'id', false), col('audit', 'users', 'id', false)],
  },
  renames: [],
  observations: [],
  sources: [ref],
});

describe('migration required column additions', () => {
  it('flags a new non-nullable column on an existing table only when both safeguards are explicitly absent', () => {
    const input = {
      ...base(),
      after: {
        complete: true,
        columns: [
          col('public', 'users', 'id', false),
          col('audit', 'users', 'id', false),
          col('public', 'users', 'tenant_id', false),
        ],
      },
      observations: [obs('public', 'users', 'tenant_id', 'absent', 'absent')],
    };
    const copy = structuredClone(input);
    const result = analyzeRequiredColumnAdditions(input);
    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'required-column-without-safeguard',
          column: { schema: 'public', table: 'users', column: 'tenant_id' },
          hasDefault: 'absent',
          hasBackfill: 'absent',
          sources: [ref],
        },
      ],
    });
    expect(input).toEqual(copy);
  });

  it('ignores nullable column additions', () => {
    const result = analyzeRequiredColumnAdditions({
      ...base(),
      after: {
        complete: true,
        columns: [...base().after.columns, col('public', 'users', 'nickname', true)],
      },
      observations: [obs('public', 'users', 'nickname', 'absent', 'absent')],
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
  });

  it('does not flag a non-nullable addition with an explicit default', () => {
    const result = analyzeRequiredColumnAdditions({
      ...base(),
      after: {
        complete: true,
        columns: [...base().after.columns, col('public', 'users', 'status', false)],
      },
      observations: [obs('public', 'users', 'status', 'present', 'absent')],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('does not flag a non-nullable addition with an explicit backfill', () => {
    const result = analyzeRequiredColumnAdditions({
      ...base(),
      after: {
        complete: true,
        columns: [...base().after.columns, col('public', 'users', 'org_id', false)],
      },
      observations: [obs('public', 'users', 'org_id', 'absent', 'present')],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps missing or unknown safeguard evidence inconclusive', () => {
    const result = analyzeRequiredColumnAdditions({
      ...base(),
      after: {
        complete: true,
        columns: [
          ...base().after.columns,
          col('public', 'users', 'missing_obs', false),
          col('public', 'users', 'unknown_default', false),
          col('public', 'users', 'unknown_backfill', false),
          col('public', 'users', 'present_with_unknown', false),
        ],
      },
      observations: [
        obs('public', 'users', 'unknown_default', 'unknown', 'absent'),
        obs('public', 'users', 'unknown_backfill', 'absent', 'unknown'),
        obs('public', 'users', 'present_with_unknown', 'present', 'unknown'),
      ],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'required-column-inconclusive',
        column: { schema: 'public', table: 'users', column: 'missing_obs' },
        hasDefault: 'unknown',
        hasBackfill: 'unknown',
        sources: [ref],
      },
      {
        code: 'required-column-inconclusive',
        column: { schema: 'public', table: 'users', column: 'unknown_backfill' },
        hasDefault: 'absent',
        hasBackfill: 'unknown',
        sources: [ref],
      },
      {
        code: 'required-column-inconclusive',
        column: { schema: 'public', table: 'users', column: 'unknown_default' },
        hasDefault: 'unknown',
        hasBackfill: 'absent',
        sources: [ref],
      },
    ]);
  });

  it('distinguishes different schemas and excludes newly created tables', () => {
    const result = analyzeRequiredColumnAdditions({
      before: {
        complete: true,
        columns: [col('public', 'users', 'id', false)],
      },
      after: {
        complete: true,
        columns: [
          col('public', 'users', 'id', false),
          col('public', 'users', 'email', false),
          col('other', 'users', 'email', false),
          col('public', 'sessions', 'token', false),
        ],
      },
      renames: [],
      observations: [
        obs('public', 'users', 'email', 'absent', 'absent'),
        obs('other', 'users', 'email', 'absent', 'absent'),
        obs('public', 'sessions', 'token', 'absent', 'absent'),
      ],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'required-column-without-safeguard',
        column: { schema: 'public', table: 'users', column: 'email' },
        hasDefault: 'absent',
        hasBackfill: 'absent',
        sources: [ref],
      },
    ]);
  });

  it('respects explicit renames and does not treat renamed targets as additions', () => {
    const result = analyzeRequiredColumnAdditions({
      before: {
        complete: true,
        columns: [col('public', 'users', 'old_name', false)],
      },
      after: {
        complete: true,
        columns: [col('public', 'users', 'new_name', false)],
      },
      renames: [
        {
          from: { schema: 'public', table: 'users', column: 'old_name' },
          to: { schema: 'public', table: 'users', column: 'new_name' },
        },
      ],
      observations: [obs('public', 'users', 'new_name', 'absent', 'absent')],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('treats a newly added column reusing a renamed-away name as an addition', () => {
    const result = analyzeRequiredColumnAdditions({
      before: {
        complete: true,
        columns: [col('public', 'users', 'old_name', false)],
      },
      after: {
        complete: true,
        columns: [
          col('public', 'users', 'new_name', false),
          col('public', 'users', 'old_name', false),
        ],
      },
      renames: [
        {
          from: { schema: 'public', table: 'users', column: 'old_name' },
          to: { schema: 'public', table: 'users', column: 'new_name' },
        },
      ],
      observations: [obs('public', 'users', 'old_name', 'absent', 'absent')],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'required-column-without-safeguard',
        column: { schema: 'public', table: 'users', column: 'old_name' },
        hasDefault: 'absent',
        hasBackfill: 'absent',
        sources: [ref],
      },
    ]);
  });

  it('allows explicit column swaps without reporting additions', () => {
    const result = analyzeRequiredColumnAdditions({
      before: {
        complete: true,
        columns: [col('public', 'users', 'a', false), col('public', 'users', 'b', false)],
      },
      after: {
        complete: true,
        columns: [col('public', 'users', 'a', false), col('public', 'users', 'b', false)],
      },
      renames: [
        {
          from: { schema: 'public', table: 'users', column: 'a' },
          to: { schema: 'public', table: 'users', column: 'b' },
        },
        {
          from: { schema: 'public', table: 'users', column: 'b' },
          to: { schema: 'public', table: 'users', column: 'a' },
        },
      ],
      observations: [
        obs('public', 'users', 'a', 'absent', 'absent'),
        obs('public', 'users', 'b', 'absent', 'absent'),
      ],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects conflicting or malformed safeguard observations', () => {
    const input = base();
    expect(() =>
      analyzeRequiredColumnAdditions({
        ...input,
        observations: [
          obs('public', 'users', 'email', 'absent', 'absent'),
          obs('public', 'users', 'email', 'present', 'absent'),
        ],
      }),
    ).toThrow('conflicting observation');
    expect(() =>
      analyzeRequiredColumnAdditions({
        ...input,
        observations: [
          obs('public', 'users', 'email', 'absent', 'absent'),
          obs('public', 'users', 'email', 'absent', 'absent'),
        ],
      }),
    ).toThrow('conflicting observation');
    expect(() =>
      analyzeRequiredColumnAdditions({
        ...input,
        observations: [
          {
            column: { schema: 'public', table: 'users', column: 'email' },
            hasDefault: 'yes',
            hasBackfill: 'absent',
          },
        ],
      } as never),
    ).toThrow('invalid observation');
  });

  it('rejects incomplete inventories', () => {
    const input = base();
    expect(() =>
      analyzeRequiredColumnAdditions({ ...input, before: { ...input.before, complete: false } }),
    ).toThrow('incomplete inventory');
    expect(() =>
      analyzeRequiredColumnAdditions({ ...input, after: { ...input.after, complete: false } }),
    ).toThrow('incomplete inventory');
  });

  it('sorts diagnostics and source locations deterministically regardless of input order', () => {
    const otherRef = { path: 'migrations/001.sql', line: 3 };
    const forward = analyzeRequiredColumnAdditions({
      ...base(),
      after: {
        complete: true,
        columns: [
          ...base().after.columns,
          col('public', 'users', 'z_col', false),
          col('audit', 'users', 'a_col', false),
        ],
      },
      observations: [
        obs('public', 'users', 'z_col', 'absent', 'absent'),
        obs('audit', 'users', 'a_col', 'unknown', 'absent'),
      ],
      sources: [ref, otherRef],
    });
    const reversed = analyzeRequiredColumnAdditions({
      ...base(),
      after: {
        complete: true,
        columns: [
          col('audit', 'users', 'a_col', false),
          col('public', 'users', 'z_col', false),
          ...base().after.columns,
        ],
      },
      observations: [
        obs('audit', 'users', 'a_col', 'unknown', 'absent'),
        obs('public', 'users', 'z_col', 'absent', 'absent'),
      ],
      sources: [otherRef, ref],
    });
    expect(forward).toEqual(reversed);
    expect(forward.diagnostics.map((d) => `${d.column.schema}.${d.column.column}`)).toEqual([
      'audit.a_col',
      'public.z_col',
    ]);
    expect(forward.diagnostics[0]?.sources).toEqual([otherRef, ref]);
  });

  it('rejects malformed sources, duplicate sources, conflicting renames and oversized inputs', () => {
    const input = base();
    expect(() =>
      analyzeRequiredColumnAdditions({ ...input, sources: new Array<MigrationSource>(1) }),
    ).toThrow('invalid source');
    expect(() => analyzeRequiredColumnAdditions({ ...input, sources: [ref, { ...ref }] })).toThrow(
      'invalid source',
    );
    expect(() =>
      analyzeRequiredColumnAdditions({
        ...input,
        renames: [
          {
            from: { schema: 'public', table: 'users', column: 'id' },
            to: { schema: 'audit', table: 'users', column: 'id' },
          },
        ],
      }),
    ).toThrow('conflicting rename');
    expect(() =>
      analyzeRequiredColumnAdditions({
        ...input,
        observations: Array(10001).fill(obs('public', 'users', 'x', 'absent', 'absent')),
      }),
    ).toThrow('invalid input');
  });
});

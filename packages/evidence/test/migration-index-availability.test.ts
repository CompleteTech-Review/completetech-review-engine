import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexAvailability,
  type IndexAvailabilityDefinition,
  type IndexAvailabilityInventory,
  type MigrationIndexAvailabilityInput,
} from '../src/migration-index-availability.js';

const source = { path: 'migrations/004_indexes.sql', line: 12 };
const idx = (
  schema: string,
  table: string,
  name: string,
  valid: boolean,
  ready = true,
): IndexAvailabilityDefinition => ({ schema, table, name, valid, ready });
const inv = (
  indexes: readonly IndexAvailabilityDefinition[],
  complete = true,
): IndexAvailabilityInventory => ({ complete, indexes });
const inputOf = (
  before: readonly IndexAvailabilityDefinition[],
  after: readonly IndexAvailabilityDefinition[],
  options: { beforeComplete?: boolean; afterComplete?: boolean } = {},
): MigrationIndexAvailabilityInput => ({
  before: inv(before, options.beforeComplete ?? true),
  after: inv(after, options.afterComplete ?? true),
  sources: [source],
});

describe('migration index availability', () => {
  it('detects valid to invalid and ready to unready transitions distinctly and together', () => {
    const invalidOnly = compareMigrationIndexAvailability(
      inputOf(
        [idx('app', 'accounts', 'idx_accounts_email', true, true)],
        [idx('app', 'accounts', 'idx_accounts_email', false, true)],
      ),
    );
    expect(invalidOnly.diagnostics).toEqual([
      {
        code: 'index-became-invalid',
        schema: 'app',
        table: 'accounts',
        name: 'idx_accounts_email',
        sources: [source],
      },
    ]);

    const unreadyOnly = compareMigrationIndexAvailability(
      inputOf(
        [idx('app', 'accounts', 'idx_accounts_email', true, true)],
        [idx('app', 'accounts', 'idx_accounts_email', true, false)],
      ),
    );
    expect(unreadyOnly.diagnostics).toEqual([
      {
        code: 'index-became-unready',
        schema: 'app',
        table: 'accounts',
        name: 'idx_accounts_email',
        sources: [source],
      },
    ]);

    const both = compareMigrationIndexAvailability(
      inputOf(
        [idx('app', 'accounts', 'idx_accounts_email', true, true)],
        [idx('app', 'accounts', 'idx_accounts_email', false, false)],
      ),
    );
    expect(both.diagnostics).toEqual([
      {
        code: 'index-became-invalid',
        schema: 'app',
        table: 'accounts',
        name: 'idx_accounts_email',
        sources: [source],
      },
      {
        code: 'index-became-unready',
        schema: 'app',
        table: 'accounts',
        name: 'idx_accounts_email',
        sources: [source],
      },
    ]);
  });

  it('ignores recovery, unchanged pre-existing problems, and missing or added indexes', () => {
    const result = compareMigrationIndexAvailability(
      inputOf(
        [
          idx('app', 'accounts', 'recovered_valid', false, true),
          idx('app', 'accounts', 'recovered_both', false, false),
          idx('app', 'accounts', 'still_invalid', false, true),
          idx('app', 'accounts', 'still_unready', true, false),
          idx('app', 'accounts', 'still_both', false, false),
          idx('app', 'accounts', 'removed_index', true, true),
        ],
        [
          idx('app', 'accounts', 'recovered_valid', true, true),
          idx('app', 'accounts', 'recovered_both', true, true),
          idx('app', 'accounts', 'still_invalid', false, true),
          idx('app', 'accounts', 'still_unready', true, false),
          idx('app', 'accounts', 'still_both', false, false),
          idx('app', 'accounts', 'added_invalid', false, false),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('reports only newly lost flag when one problem was pre-existing', () => {
    const result = compareMigrationIndexAvailability(
      inputOf(
        [
          idx('app', 'accounts', 'was_invalid', false, true),
          idx('app', 'accounts', 'was_unready', true, false),
        ],
        [
          idx('app', 'accounts', 'was_invalid', false, false),
          idx('app', 'accounts', 'was_unready', false, false),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-became-unready',
        schema: 'app',
        table: 'accounts',
        name: 'was_invalid',
        sources: [source],
      },
      {
        code: 'index-became-invalid',
        schema: 'app',
        table: 'accounts',
        name: 'was_unready',
        sources: [source],
      },
    ]);
  });

  it('isolates identical table and index names across different schemas', () => {
    const result = compareMigrationIndexAvailability(
      inputOf(
        [
          idx('alpha', 'accounts', 'idx_email', true, true),
          idx('beta', 'accounts', 'idx_email', true, true),
        ],
        [
          idx('alpha', 'accounts', 'idx_email', false, true),
          idx('beta', 'accounts', 'idx_email', true, true),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-became-invalid',
        schema: 'alpha',
        table: 'accounts',
        name: 'idx_email',
        sources: [source],
      },
    ]);
  });

  it('suppresses transitions for ambiguous duplicates and missing flags while keeping unrelated entries', () => {
    const result = compareMigrationIndexAvailability(
      inputOf(
        [
          idx('app', 'accounts', 'dup_conflict', true, true),
          idx('app', 'accounts', 'dup_conflict', false, true),
          idx('app', 'accounts', 'dup_identical', true, true),
          idx('app', 'accounts', 'dup_identical', true, true),
          { schema: 'app', table: 'accounts', name: 'missing_flag', valid: true },
          idx('app', 'accounts', 'healthy_to_bad', true, true),
        ],
        [
          idx('app', 'accounts', 'dup_conflict', false, false),
          idx('app', 'accounts', 'dup_identical', false, true),
          idx('app', 'accounts', 'missing_flag', false, false),
          idx('app', 'accounts', 'healthy_to_bad', false, true),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-availability-inconclusive',
        side: 'before',
        reason: 'ambiguous-duplicate',
        schema: 'app',
        table: 'accounts',
        name: 'dup_conflict',
        sources: [source],
      },
      {
        code: 'index-availability-inconclusive',
        side: 'before',
        reason: 'missing-availability-flags',
        schema: 'app',
        table: 'accounts',
        name: 'missing_flag',
        sources: [source],
      },
      {
        code: 'index-became-invalid',
        schema: 'app',
        table: 'accounts',
        name: 'dup_identical',
        sources: [source],
      },
      {
        code: 'index-became-invalid',
        schema: 'app',
        table: 'accounts',
        name: 'healthy_to_bad',
        sources: [source],
      },
    ]);
  });

  it('scopes unresolved identity suppression and handles partial inventories', () => {
    const partial = compareMigrationIndexAvailability(
      inputOf(
        [idx('app', 'accounts', 'idx_email', true, true)],
        [idx('app', 'accounts', 'idx_email', false, false)],
        { afterComplete: false },
      ),
    );
    expect(partial.diagnostics).toEqual([
      { code: 'index-availability-inventory-incomplete', side: 'after', sources: [source] },
    ]);

    const unresolvedScoped = compareMigrationIndexAvailability(
      inputOf(
        [
          idx('app', 'accounts', 'idx_email', true, true),
          idx('other', 'orders', 'idx_status', true, true),
        ],
        [
          idx('app', 'accounts', 'idx_email', false, true),
          idx('other', 'orders', 'idx_status', false, true),
          { schema: 'other', table: 'orders', valid: false, ready: true },
        ],
      ),
    );
    expect(unresolvedScoped.diagnostics).toEqual([
      {
        code: 'index-availability-inconclusive',
        side: 'after',
        reason: 'unresolved-identity',
        schema: 'other',
        table: 'orders',
        sources: [source],
      },
      {
        code: 'index-became-invalid',
        schema: 'app',
        table: 'accounts',
        name: 'idx_email',
        sources: [source],
      },
    ]);
  });

  it('returns stable static_tool provenance with no SQL text and enforces input bounds', () => {
    const ok = compareMigrationIndexAvailability({
      before: inv([idx('app', 'accounts', 'idx_email', true, true)]),
      after: inv([idx('app', 'accounts', 'idx_email', false, true)]),
      sources: [
        { path: 'migrations/004_indexes.sql', line: 20 },
        { path: 'migrations/002_init.sql', line: 5 },
      ],
    });
    expect(ok.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(ok.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/002_init.sql', line: 5 },
      { path: 'migrations/004_indexes.sql', line: 20 },
    ]);
    expect(JSON.stringify(ok)).not.toMatch(/\b(CREATE|DROP|ALTER|SELECT)\b/i);

    const oversized = Array.from({ length: 10001 }, (_, i) =>
      idx('app', 'accounts', `idx_${i}`, true, true),
    );
    expect(() => compareMigrationIndexAvailability(inputOf(oversized, []))).toThrow(
      'invalid inventory',
    );
    expect(() =>
      compareMigrationIndexAvailability({
        before: inv([]),
        after: inv([]),
        sources: [{ path: '../secret.sql', line: 1 }],
      }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationIndexAvailability({
        before: inv([]),
        after: inv([]),
        sources: [source, source],
      }),
    ).toThrow('invalid source');
  });
});

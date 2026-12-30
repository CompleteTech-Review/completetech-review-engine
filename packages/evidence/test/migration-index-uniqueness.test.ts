import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexUniqueness,
  type IndexUniquenessDefinition,
  type IndexUniquenessInventory,
  type MigrationIndexUniquenessInput,
} from '../src/migration-index-uniqueness.js';

const beforeSource = { path: 'migrations/001_before.sql', line: 10 };
const afterSource = { path: 'migrations/002_after.sql', line: 24 };

const idx = (
  overrides: Partial<IndexUniquenessDefinition> & {
    schema?: string;
    table?: string;
    name?: string;
  } = {},
): IndexUniquenessDefinition => ({
  schema: 'app',
  table: 'accounts',
  name: 'idx_accounts_email',
  keyDefinitions: ['lower(email)'],
  predicate: null,
  unique: true,
  constraintBacked: false,
  valid: true,
  source: beforeSource,
  ...overrides,
});

const inv = (
  indexes: readonly IndexUniquenessDefinition[],
  complete = true,
): IndexUniquenessInventory => ({ complete, indexes });

const inputOf = (
  before: readonly IndexUniquenessDefinition[],
  after: readonly IndexUniquenessDefinition[],
  options: { beforeComplete?: boolean; afterComplete?: boolean } = {},
): MigrationIndexUniquenessInput => ({
  before: inv(before, options.beforeComplete ?? true),
  after: inv(after, options.afterComplete ?? true),
});

describe('migration index uniqueness', () => {
  it('detects uniqueness loss on a retained standalone index and preserves both sources without raw expressions', () => {
    const result = compareMigrationIndexUniqueness(
      inputOf(
        [
          idx({
            keyDefinitions: ["lower((payload ->> 'email'))"],
            predicate: "deleted_at IS NULL AND status = 'active'",
            unique: true,
            source: beforeSource,
          }),
        ],
        [
          idx({
            keyDefinitions: ["lower((payload ->> 'email'))"],
            predicate: "deleted_at IS NULL AND status = 'active'",
            unique: false,
            source: afterSource,
          }),
        ],
      ),
    );

    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'index-uniqueness-lost',
        schema: 'app',
        table: 'accounts',
        name: 'idx_accounts_email',
        beforeSource,
        afterSource,
      },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('payload');
    expect(serialized).not.toContain('deleted_at');
    expect(serialized).not.toContain('status');
    expect(serialized).not.toMatch(/duplicate row/i);
  });

  it('detects uniqueness loss on a retained partial index while treating changed predicates separately', () => {
    const result = compareMigrationIndexUniqueness(
      inputOf(
        [
          idx({
            name: 'idx_retained_partial',
            predicate: 'deleted_at IS NULL',
            unique: true,
            source: beforeSource,
          }),
          idx({
            name: 'idx_changed_predicate',
            predicate: 'deleted_at IS NULL',
            unique: true,
            source: beforeSource,
          }),
          idx({
            name: 'idx_predicate_added',
            predicate: null,
            unique: true,
            source: beforeSource,
          }),
          idx({
            name: 'idx_predicate_removed',
            predicate: 'active = true',
            unique: true,
            source: beforeSource,
          }),
        ],
        [
          idx({
            name: 'idx_retained_partial',
            predicate: 'deleted_at IS NULL',
            unique: false,
            source: afterSource,
          }),
          idx({
            name: 'idx_changed_predicate',
            predicate: 'archived_at IS NULL',
            unique: false,
            source: afterSource,
          }),
          idx({
            name: 'idx_predicate_added',
            predicate: 'active = true',
            unique: false,
            source: afterSource,
          }),
          idx({
            name: 'idx_predicate_removed',
            predicate: null,
            unique: false,
            source: afterSource,
          }),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-uniqueness-lost',
        schema: 'app',
        table: 'accounts',
        name: 'idx_retained_partial',
        beforeSource,
        afterSource,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('deleted_at');
  });

  it('isolates identical index names across different tables and schemas', () => {
    const result = compareMigrationIndexUniqueness(
      inputOf(
        [
          idx({ schema: 'app', table: 'accounts', name: 'idx_email', unique: true }),
          idx({ schema: 'app', table: 'members', name: 'idx_email', unique: true }),
          idx({ schema: 'billing', table: 'accounts', name: 'idx_email', unique: true }),
        ],
        [
          idx({
            schema: 'app',
            table: 'accounts',
            name: 'idx_email',
            unique: false,
            source: afterSource,
          }),
          idx({
            schema: 'app',
            table: 'members',
            name: 'idx_email',
            unique: true,
            source: afterSource,
          }),
          idx({
            schema: 'billing',
            table: 'accounts',
            name: 'idx_email',
            unique: true,
            source: afterSource,
          }),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-uniqueness-lost',
        schema: 'app',
        table: 'accounts',
        name: 'idx_email',
        beforeSource,
        afterSource,
      },
    ]);
  });

  it('separates uniqueness loss from removal, key replacement, invalid state, constraint-backed indexes, and restored uniqueness', () => {
    const result = compareMigrationIndexUniqueness(
      inputOf(
        [
          idx({ name: 'removed_index', unique: true }),
          idx({ name: 'key_reordered', keyDefinitions: ['a', 'b'], unique: true }),
          idx({ name: 'key_replaced', keyDefinitions: ['a', 'b'], unique: true }),
          idx({ name: 'key_shortened', keyDefinitions: ['a', 'b'], unique: true }),
          idx({ name: 'became_invalid', unique: true, valid: true }),
          idx({ name: 'was_invalid', unique: true, valid: false }),
          idx({ name: 'constraint_both', unique: true, constraintBacked: true }),
          idx({ name: 'constraint_before', unique: true, constraintBacked: true }),
          idx({ name: 'constraint_after', unique: true, constraintBacked: false }),
          idx({ name: 'restored_unique', unique: false }),
          idx({ name: 'still_unique', unique: true }),
          idx({ name: 'still_nonunique', unique: false }),
        ],
        [
          idx({ name: 'added_nonunique', unique: false, source: afterSource }),
          idx({
            name: 'key_reordered',
            keyDefinitions: ['b', 'a'],
            unique: false,
            source: afterSource,
          }),
          idx({
            name: 'key_replaced',
            keyDefinitions: ['a', 'c'],
            unique: false,
            source: afterSource,
          }),
          idx({
            name: 'key_shortened',
            keyDefinitions: ['a'],
            unique: false,
            source: afterSource,
          }),
          idx({ name: 'became_invalid', unique: false, valid: false, source: afterSource }),
          idx({ name: 'was_invalid', unique: false, valid: true, source: afterSource }),
          idx({
            name: 'constraint_both',
            unique: false,
            constraintBacked: true,
            source: afterSource,
          }),
          idx({
            name: 'constraint_before',
            unique: false,
            constraintBacked: false,
            source: afterSource,
          }),
          idx({
            name: 'constraint_after',
            unique: false,
            constraintBacked: true,
            source: afterSource,
          }),
          idx({ name: 'restored_unique', unique: true, source: afterSource }),
          idx({ name: 'still_unique', unique: true, source: afterSource }),
          idx({ name: 'still_nonunique', unique: false, source: afterSource }),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('suppresses transition diagnostics for incomplete inventories on either or both sides', () => {
    const beforeIncomplete = compareMigrationIndexUniqueness(
      inputOf(
        [idx({ unique: true, source: beforeSource })],
        [idx({ unique: false, source: afterSource })],
        { beforeComplete: false },
      ),
    );
    expect(beforeIncomplete.diagnostics).toEqual([
      { code: 'index-uniqueness-inventory-incomplete', side: 'before' },
    ]);

    const afterIncomplete = compareMigrationIndexUniqueness(
      inputOf(
        [idx({ unique: true, source: beforeSource })],
        [idx({ unique: false, source: afterSource })],
        { afterComplete: false },
      ),
    );
    expect(afterIncomplete.diagnostics).toEqual([
      { code: 'index-uniqueness-inventory-incomplete', side: 'after' },
    ]);

    const bothIncomplete = compareMigrationIndexUniqueness(
      inputOf(
        [idx({ unique: true, source: beforeSource })],
        [idx({ unique: false, source: afterSource })],
        { beforeComplete: false, afterComplete: false },
      ),
    );
    expect(bothIncomplete.diagnostics).toEqual([
      { code: 'index-uniqueness-inventory-incomplete', side: 'both' },
    ]);
  });

  it('handles conflicting duplicate identities, identical duplicates, and missing metadata without blocking unrelated indexes', () => {
    const result = compareMigrationIndexUniqueness(
      inputOf(
        [
          idx({ name: 'dup_conflict', unique: true, source: beforeSource }),
          idx({ name: 'dup_conflict', unique: false, source: beforeSource }),
          idx({ name: 'dup_identical', unique: true, source: beforeSource }),
          idx({ name: 'dup_identical', unique: true, source: beforeSource }),
          {
            schema: 'app',
            table: 'accounts',
            name: 'missing_unique',
            keyDefinitions: ['email'],
            source: beforeSource,
          },
          {
            schema: 'app',
            table: 'accounts',
            name: 'missing_source',
            keyDefinitions: ['email'],
            unique: true,
          },
          idx({ name: 'healthy_loss', unique: true, source: beforeSource }),
        ],
        [
          idx({ name: 'dup_conflict', unique: false, source: afterSource }),
          idx({ name: 'dup_identical', unique: false, source: afterSource }),
          idx({ name: 'missing_unique', unique: false, source: afterSource }),
          idx({ name: 'missing_source', unique: false, source: afterSource }),
          idx({ name: 'healthy_loss', unique: false, source: afterSource }),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-uniqueness-inconclusive',
        side: 'before',
        reason: 'ambiguous-duplicate',
        schema: 'app',
        table: 'accounts',
        name: 'dup_conflict',
        source: beforeSource,
      },
      {
        code: 'index-uniqueness-inconclusive',
        side: 'before',
        reason: 'missing-metadata',
        schema: 'app',
        table: 'accounts',
        name: 'missing_source',
      },
      {
        code: 'index-uniqueness-inconclusive',
        side: 'before',
        reason: 'missing-metadata',
        schema: 'app',
        table: 'accounts',
        name: 'missing_unique',
        source: beforeSource,
      },
      {
        code: 'index-uniqueness-lost',
        schema: 'app',
        table: 'accounts',
        name: 'dup_identical',
        beforeSource,
        afterSource,
      },
      {
        code: 'index-uniqueness-lost',
        schema: 'app',
        table: 'accounts',
        name: 'healthy_loss',
        beforeSource,
        afterSource,
      },
    ]);
  });

  it('scopes unresolved identity suppression without hiding unrelated indexes', () => {
    const result = compareMigrationIndexUniqueness(
      inputOf(
        [
          idx({ schema: 'app', table: 'accounts', name: 'idx_email', unique: true }),
          idx({ schema: 'other', table: 'orders', name: 'idx_code', unique: true }),
        ],
        [
          idx({
            schema: 'app',
            table: 'accounts',
            name: 'idx_email',
            unique: false,
            source: afterSource,
          }),
          idx({
            schema: 'other',
            table: 'orders',
            name: 'idx_code',
            unique: false,
            source: afterSource,
          }),
          {
            schema: 'other',
            table: 'orders',
            keyDefinitions: ['code'],
            unique: false,
            source: afterSource,
          },
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-uniqueness-inconclusive',
        side: 'after',
        reason: 'missing-metadata',
        schema: 'other',
        table: 'orders',
        source: afterSource,
      },
      {
        code: 'index-uniqueness-lost',
        schema: 'app',
        table: 'accounts',
        name: 'idx_email',
        beforeSource,
        afterSource,
      },
    ]);
  });

  it('produces identical diagnostics under input permutations', () => {
    const a = idx({ name: 'idx_a', unique: true, source: beforeSource });
    const b = idx({ name: 'idx_b', unique: true, source: beforeSource });
    const c1 = idx({ name: 'idx_c', unique: true, source: beforeSource });
    const c2 = idx({ name: 'idx_c', unique: false, source: beforeSource });

    const aAfter = idx({ name: 'idx_a', unique: false, source: afterSource });
    const bAfter = idx({ name: 'idx_b', unique: false, source: afterSource });
    const cAfter = idx({ name: 'idx_c', unique: false, source: afterSource });

    const first = compareMigrationIndexUniqueness(
      inputOf([a, b, c1, c2], [aAfter, bAfter, cAfter]),
    );
    const second = compareMigrationIndexUniqueness(
      inputOf([c2, b, c1, a], [cAfter, aAfter, bAfter]),
    );

    expect(second).toEqual(first);
    expect(first.diagnostics).toEqual([
      {
        code: 'index-uniqueness-inconclusive',
        side: 'before',
        reason: 'ambiguous-duplicate',
        schema: 'app',
        table: 'accounts',
        name: 'idx_c',
        source: beforeSource,
      },
      {
        code: 'index-uniqueness-lost',
        schema: 'app',
        table: 'accounts',
        name: 'idx_a',
        beforeSource,
        afterSource,
      },
      {
        code: 'index-uniqueness-lost',
        schema: 'app',
        table: 'accounts',
        name: 'idx_b',
        beforeSource,
        afterSource,
      },
    ]);
  });

  it('enforces bounded inventory sizes and rejects malformed containers', () => {
    const oversized = Array.from({ length: 10001 }, (_, i) =>
      idx({ name: `idx_${i}`, unique: true }),
    );
    expect(() => compareMigrationIndexUniqueness(inputOf(oversized, []))).toThrow(
      'invalid inventory',
    );
    expect(() =>
      compareMigrationIndexUniqueness({
        before: { complete: true, indexes: [] },
        after: { complete: true, indexes: [null as unknown as IndexUniquenessDefinition] },
      }),
    ).toThrow('invalid index');
  });
});

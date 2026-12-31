import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationPrimaryKeyDelta,
  type MigrationPrimaryKeyDeltaDiagnostic,
  type MigrationPrimaryKeyDeltaInput,
  type PrimaryKeyDefinition,
  type PrimaryKeyInventory,
} from '../src/migration-primary-key-delta.js';

type Actionable = Extract<
  MigrationPrimaryKeyDeltaDiagnostic,
  { code: 'primary-key-removed' | 'primary-key-membership-changed' }
>;
type CorpusCase = MigrationPrimaryKeyDeltaInput & {
  id: string;
  description: string;
  revisions: { base: string; head: string };
  labels: {
    diagnostics: readonly Record<string, unknown>[];
    uncertain: boolean;
    sourceAttribution: MigrationPrimaryKeyDeltaInput['sources'];
  };
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/migration-primary-membership-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function diagnosticKey(value: Record<string, unknown>): string {
  const { sources: _sources, ...identity } = value;
  return JSON.stringify(identity);
}

function oneToOneMatch(
  expected: readonly Record<string, unknown>[],
  observed: readonly Record<string, unknown>[],
) {
  if (expected.length !== observed.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = diagnosticKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const item of observed) {
    const key = diagnosticKey(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

const expectedCaseIds = [
  'seeded-composite-member-loss',
  'seeded-same-name-other-schema-substitution',
  'corrected-seeded-revision',
  'independent-clean-constraint-rename-and-reorder',
  'independent-clean-removed-table',
  'retained-table-key-removal',
  'unresolved-identity-inconclusive',
  'conflicting-declarations-inconclusive',
];

describe('migration primary key membership fictional corpus', () => {
  it('covers fixed revisions and matches independently labeled diagnostics and attribution', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());
    expect(new Set(corpus.cases.map(({ revisions }) => revisions.base)).size).toBe(2);
    expect(corpus.cases.every(({ revisions }) => revisions.base && revisions.head)).toBe(true);

    for (const example of corpus.cases) {
      const result = compareMigrationPrimaryKeyDelta(example);
      for (const diagnostic of result.diagnostics)
        expect(diagnostic.sources).toEqual(example.labels.sourceAttribution);
      const observed = result.diagnostics.map((diagnostic) => {
        const { sources: _sources, ...identity } = diagnostic;
        return identity;
      });
      expect(
        oneToOneMatch(example.labels.diagnostics, observed),
        `${example.id}: independently labeled diagnostics must match one to one`,
      ).toBe(true);
      expect(
        result.diagnostics.some((diagnostic) => diagnostic.code === 'primary-key-inconclusive'),
        `${example.id}: inconclusive labels must remain visible`,
      ).toBe(example.labels.uncertain);
    }
  });

  it('rejects a perturbed label and measures only conclusive cases', () => {
    const positive = corpus.cases.find(({ id }) => id === 'seeded-composite-member-loss')!;
    const result = compareMigrationPrimaryKeyDelta(positive);
    const observation = result.diagnostics.filter(
      (item): item is Actionable =>
        item.code === 'primary-key-removed' || item.code === 'primary-key-membership-changed',
    );
    const wrongLabel = positive.labels.diagnostics.map((label) => ({
      ...label,
      table: 'wrong_table',
    }));
    expect(oneToOneMatch(wrongLabel, observation)).toBe(false);

    const measured = corpus.cases.filter(({ labels }) => !labels.uncertain);
    const uncertain = corpus.cases.filter(({ labels }) => labels.uncertain);
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const example of measured) {
      const observed = compareMigrationPrimaryKeyDelta(example).diagnostics.filter(
        (item): item is Actionable =>
          item.code === 'primary-key-removed' || item.code === 'primary-key-membership-changed',
      );
      const expected = new Map<string, number>();
      for (const label of example.labels.diagnostics) {
        const key = diagnosticKey(label);
        expected.set(key, (expected.get(key) ?? 0) + 1);
      }
      for (const item of observed) {
        const key = diagnosticKey(item);
        const count = expected.get(key) ?? 0;
        if (count > 0) {
          truePositives++;
          if (count === 1) expected.delete(key);
          else expected.set(key, count - 1);
        } else falsePositives++;
      }
      falseNegatives += [...expected.values()].reduce((sum, count) => sum + count, 0);
    }

    expect({
      truePositives,
      falsePositives,
      falseNegatives,
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      unscoredCases: uncertain.map(({ id }) => id),
    }).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unscoredCases: ['unresolved-identity-inconclusive', 'conflicting-declarations-inconclusive'],
    });
  });
});

const source = { path: 'migrations/003.sql', line: 18 };
const table = (schema: string, name: string) => ({ schema, table: name });
const key = (
  schema: string,
  tableName: string,
  name: string,
  columns: readonly string[],
): PrimaryKeyDefinition => ({ schema, table: tableName, name, columns });
const inv = (
  tables: PrimaryKeyInventory['tables'],
  primaryKeys: readonly PrimaryKeyDefinition[],
  complete = true,
): PrimaryKeyInventory => ({ complete, tables, primaryKeys });
const base = (): MigrationPrimaryKeyDeltaInput => ({
  before: inv([table('app', 'accounts')], [key('app', 'accounts', 'accounts_pkey', ['id'])]),
  after: inv([table('app', 'accounts')], [key('app', 'accounts', 'accounts_pkey', ['id'])]),
  sources: [source],
});

describe('migration primary key delta', () => {
  it('ignores constraint renames and column reordering', () => {
    const input = {
      ...base(),
      before: inv([table('app', 'accounts')], [key('app', 'accounts', 'old', ['tenant_id', 'id'])]),
      after: inv([table('app', 'accounts')], [key('app', 'accounts', 'new', ['id', 'tenant_id'])]),
    };
    expect(compareMigrationPrimaryKeyDelta(input).diagnostics).toEqual([]);
  });

  it('compares same-named tables by exact schema and detects composite membership changes', () => {
    const input = {
      ...base(),
      before: inv(
        [table('one', 'items'), table('two', 'items')],
        [key('one', 'items', 'one_pk', ['id']), key('two', 'items', 'two_pk', ['tenant', 'id'])],
      ),
      after: inv(
        [table('one', 'items'), table('two', 'items')],
        [
          key('one', 'items', 'one_pk', ['id']),
          key('two', 'items', 'renamed', ['tenant', 'external_id']),
        ],
      ),
    };
    expect(compareMigrationPrimaryKeyDelta(input).diagnostics).toEqual([
      {
        code: 'primary-key-membership-changed',
        schema: 'two',
        table: 'items',
        beforeColumns: ['id', 'tenant'],
        afterColumns: ['external_id', 'tenant'],
        sources: [source],
      },
    ]);
  });

  it('reports a removed key on a retained table and ignores a removed table', () => {
    const input = {
      ...base(),
      before: inv(
        [table('app', 'accounts'), table('app', 'old')],
        [key('app', 'accounts', 'pk', ['id']), key('app', 'old', 'pk_old', ['id'])],
      ),
      after: inv([table('app', 'accounts')], []),
    };
    expect(compareMigrationPrimaryKeyDelta(input).diagnostics).toEqual([
      {
        code: 'primary-key-removed',
        schema: 'app',
        table: 'accounts',
        columns: ['id'],
        sources: [source],
      },
    ]);
  });

  it('does not conclude membership changes when a key has an unresolved table identity', () => {
    const input = {
      ...base(),
      after: inv([table('app', 'accounts')], [key('app', 'acounts', 'accounts_pkey', ['id'])]),
    };
    expect(compareMigrationPrimaryKeyDelta(input).diagnostics).toEqual([
      {
        code: 'primary-key-inconclusive',
        side: 'after',
        reason: 'unresolved-identity',
        schema: 'app',
        table: 'acounts',
        sources: [source],
      },
    ]);
  });

  it('keeps incomplete inventories inconclusive and does not compare them', () => {
    const input = {
      ...base(),
      before: inv([table('app', 'accounts')], [key('app', 'accounts', 'pk', ['id'])], false),
      after: inv([table('app', 'accounts')], []),
    };
    expect(compareMigrationPrimaryKeyDelta(input).diagnostics).toEqual([
      { code: 'primary-key-inventory-incomplete', side: 'before', sources: [source] },
    ]);
  });

  it('marks unsupported expressions and conflicting declarations inconclusive', () => {
    const input = {
      ...base(),
      before: inv([table('app', 'accounts'), table('app', 'conflicted')], []),
      after: inv(
        [table('app', 'accounts'), table('app', 'conflicted')],
        [
          { ...key('app', 'accounts', 'expression_pk', ['id']), expressions: ['unsupported'] },
          key('app', 'conflicted', 'pk_a', ['a']),
          key('app', 'conflicted', 'pk_b', ['b']),
        ],
      ),
    };
    expect(
      compareMigrationPrimaryKeyDelta(input).diagnostics.map((diagnostic) =>
        diagnostic.code === 'primary-key-inconclusive'
          ? [diagnostic.code, diagnostic.reason, diagnostic.table]
          : [diagnostic.code],
      ),
    ).toEqual([
      ['primary-key-inconclusive', 'unsupported-expression', 'accounts'],
      ['primary-key-inconclusive', 'conflicting-declarations', 'conflicted'],
    ]);
  });

  it('rejects malformed sources and returns deterministic ordering and static_tool provenance', () => {
    expect(() =>
      compareMigrationPrimaryKeyDelta({ ...base(), sources: [{ path: '../secret', line: 0 }] }),
    ).toThrow('invalid source');
    const input = {
      ...base(),
      before: inv(
        [table('z', 't'), table('a', 't')],
        [key('z', 't', 'z_pk', ['id']), key('a', 't', 'a_pk', ['id'])],
      ),
      after: inv([table('z', 't'), table('a', 't')], []),
    };
    const result = compareMigrationPrimaryKeyDelta(input);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(
      result.diagnostics.map((item) => (item.code === 'primary-key-removed' ? item.schema : '')),
    ).toEqual(['a', 'z']);
    expect(compareMigrationPrimaryKeyDelta(input)).toEqual(result);
  });
});

it('rejects traversal paths and zero source lines independently', () => {
  for (const source of [
    { path: 'migrations/../outside.sql', line: 1 },
    { path: 'migrations/valid.sql', line: 0 },
  ]) {
    expect(() => compareMigrationPrimaryKeyDelta({ ...base(), sources: [source] })).toThrow(
      'invalid source',
    );
  }
});

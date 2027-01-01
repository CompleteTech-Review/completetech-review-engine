import { describe, expect, it } from 'vitest';
import { compareMigrationIndexAvailability } from '../src/migration-index-availability.js';
import { compareMigrationIndexColumnOrder } from '../src/migration-index-column-order.js';
import type { MigrationSource } from '../src/migration-column-delta.js';

type Index = {
  schema: string;
  table: string;
  name: string;
  keys: readonly string[];
  valid: boolean;
  ready: boolean;
  expressions?: readonly string[];
};
type Label = { schema: string; table: string; name: string; category: string };
type Case = {
  id: string;
  before: readonly Index[];
  after: readonly Index[];
  renames?: readonly { schema: string; table: string; from: string; to: string }[];
  expected: readonly Label[];
};

const source: MigrationSource = { path: 'migrations/020_indexes.sql', line: 8 };
const idx = (
  schema: string,
  name: string,
  keys: readonly string[],
  extra: Partial<Index> = {},
): Index => ({
  schema,
  table: 'accounts',
  name,
  keys,
  valid: true,
  ready: true,
  ...extra,
});

// Labels describe only definite diagnostic events. Expression evidence is tracked
// separately because a partial inventory cannot establish a key-order outcome.
const cases: readonly Case[] = [
  {
    id: 'reordered-keys-with-schema-local-name',
    before: [
      idx('north', 'idx_lookup', ['tenant_id', 'created_at']),
      idx('south', 'idx_lookup', ['tenant_id', 'created_at']),
    ],
    after: [
      idx('north', 'idx_lookup', ['tenant_id', 'created_at']),
      idx('south', 'idx_lookup', ['created_at', 'tenant_id']),
    ],
    expected: [
      {
        schema: 'south',
        table: 'accounts',
        name: 'idx_lookup',
        category: 'index-leading-prefix-lost:reordered',
      },
    ],
  },
  {
    id: 'retained-index-invalid-and-unready',
    before: [idx('app', 'idx_accounts_email', ['email'])],
    after: [idx('app', 'idx_accounts_email', ['email'], { valid: false, ready: false })],
    expected: [
      {
        schema: 'app',
        table: 'accounts',
        name: 'idx_accounts_email',
        category: 'index-became-invalid',
      },
      {
        schema: 'app',
        table: 'accounts',
        name: 'idx_accounts_email',
        category: 'index-became-unready',
      },
    ],
  },
  {
    id: 'rename-with-stable-keys',
    before: [idx('app', 'idx_accounts_old', ['tenant_id', 'email'])],
    after: [idx('app', 'idx_accounts_new', ['tenant_id', 'email'])],
    renames: [
      { schema: 'app', table: 'accounts', from: 'idx_accounts_old', to: 'idx_accounts_new' },
    ],
    expected: [],
  },
  {
    id: 'partially-observed-expression-index',
    before: [idx('app', 'idx_accounts_search', ['email'])],
    after: [idx('app', 'idx_accounts_search', [], { expressions: ['lower(email)'] })],
    expected: [],
  },
  {
    id: 'corrected-migration',
    before: [
      idx('app', 'idx_accounts_tenant_created', ['tenant_id', 'created_at'], {
        valid: false,
        ready: false,
      }),
    ],
    after: [idx('app', 'idx_accounts_tenant_created', ['tenant_id', 'created_at'])],
    expected: [],
  },
];

function identity(item: Label): string {
  return JSON.stringify([item.schema, item.table, item.name, item.category]);
}

function replay(item: Case): { predictions: Label[]; inconclusive: number } {
  const availability = compareMigrationIndexAvailability({
    before: {
      complete: true,
      indexes: item.before.map(({ schema, table, name, valid, ready }) => ({
        schema,
        table,
        name,
        valid,
        ready,
      })),
    },
    after: {
      complete: true,
      indexes: item.after.map(({ schema, table, name, valid, ready }) => ({
        schema,
        table,
        name,
        valid,
        ready,
      })),
    },
    sources: [source],
  });
  const order = compareMigrationIndexColumnOrder({
    before: {
      complete: true,
      indexes: item.before.map(({ schema, table, name, keys, expressions }) => ({
        schema,
        table,
        name,
        keyColumns: keys,
        ...(expressions ? { expressions } : {}),
      })),
    },
    after: {
      complete: true,
      indexes: item.after.map(({ schema, table, name, keys, expressions }) => ({
        schema,
        table,
        name,
        keyColumns: keys,
        ...(expressions ? { expressions } : {}),
      })),
    },
    ...(item.renames ? { renames: item.renames } : {}),
    sources: [source],
  });
  const availabilityFindings = availability.diagnostics.flatMap((diagnostic) =>
    diagnostic.code === 'index-became-invalid' || diagnostic.code === 'index-became-unready'
      ? [
          {
            schema: diagnostic.schema,
            table: diagnostic.table,
            name: diagnostic.name,
            category: diagnostic.code,
          },
        ]
      : [],
  );
  const orderFindings = order.diagnostics.flatMap((diagnostic) =>
    diagnostic.code === 'index-leading-prefix-lost'
      ? [
          {
            schema: diagnostic.schema,
            table: diagnostic.table,
            name: diagnostic.name,
            category: `${diagnostic.code}:${diagnostic.change}`,
          },
        ]
      : [],
  );
  return {
    predictions: [...availabilityFindings, ...orderFindings],
    inconclusive:
      availability.diagnostics.filter((diagnostic) => diagnostic.code.endsWith('inconclusive'))
        .length +
      order.diagnostics.filter((diagnostic) => diagnostic.code.endsWith('inconclusive')).length,
  };
}

function score(observed: readonly Label[], labeled: readonly Label[]) {
  // Set semantics ensure duplicate predictions can match once; duplicates beyond
  // the first are counted as false positives by the raw prediction count.
  const gold = new Set(labeled.map(identity));
  const predictedSet = new Set(observed.map(identity));
  const truePositives = [...predictedSet].filter((key) => gold.has(key)).length;
  const falsePositives = observed.length - truePositives;
  const falseNegatives = [...gold].filter((key) => !predictedSet.has(key)).length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: observed.length ? truePositives / observed.length : 0,
    recall: gold.size ? truePositives / gold.size : 0,
  };
}

describe('DataGuard migration index paired corpus', () => {
  const runs = cases.map((item) => ({ item, result: replay(item) }));
  const observed = runs.flatMap(({ result }) => result.predictions);
  const labeled = cases.flatMap((item) => item.expected);

  it('replays paired normalized availability and key-order scenarios with exact labels', () => {
    for (const { item, result } of runs) {
      expect(result.predictions, item.id).toEqual(item.expected);
    }
    expect(
      runs.find(({ item }) => item.id === 'partially-observed-expression-index')?.result
        .inconclusive,
    ).toBeGreaterThan(0);
    expect(score(observed, labeled)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('detects a schema swap and a dropped labeled case in the score', () => {
    const schemaSwapped = observed.map((item) =>
      item.name === 'idx_lookup' ? { ...item, schema: 'north' } : item,
    );
    expect(score(schemaSwapped, labeled).recall).toBeLessThan(1);
    const droppedCase = runs
      .filter(({ item }) => item.id !== 'retained-index-invalid-and-unready')
      .flatMap(({ result }) => result.predictions);
    expect(score(droppedCase, labeled).recall).toBeLessThan(1);
  });

  it('counts repeated predictions once as matches and as extra false positives', () => {
    const duplicate = [...observed, observed[0]!];
    expect(score(duplicate, labeled)).toMatchObject({
      truePositives: 3,
      falsePositives: 1,
      precision: 0.75,
      recall: 1,
    });
  });
});

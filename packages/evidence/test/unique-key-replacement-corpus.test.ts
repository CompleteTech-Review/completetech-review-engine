import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareMigrationUniqueConstraints } from '../src/migration-unique-constraints.js';
import { compareMigrationUniqueLoss } from '../src/migration-unique-loss.js';
import type {
  MigrationUniqueConstraintsInput,
  UniqueConstraintInventory,
} from '../src/migration-unique-constraints.js';

type AddedDiagnostic = ReturnType<typeof compareMigrationUniqueConstraints>['diagnostics'][number];
type WeakenedDiagnostic = ReturnType<typeof compareMigrationUniqueLoss>['diagnostics'][number];
interface Case {
  id: string;
  head: 'seeded' | 'clean';
  before: UniqueConstraintInventory;
  after: UniqueConstraintInventory;
  expectedAdded: AddedDiagnostic[];
  expectedWeakened: WeakenedDiagnostic[];
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/unique-key-replacement-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'wider-replacement-addition-and-weakening',
  'narrower-key-addition-preserves-old-guarantee',
  'candidate-keys-one-preserves-old-guarantee',
  'pure-column-reorder-is-unchanged',
  'schema-qualified-retained-and-removed-tables',
  'partial-inventory-withholds-confirmation',
];
const sourcesByCase: Record<string, MigrationUniqueConstraintsInput['sources']> = {
  'wider-replacement-addition-and-weakening': [
    { path: 'migrations/014_replace_membership_key.sql', line: 8 },
  ],
  'narrower-key-addition-preserves-old-guarantee': [
    { path: 'migrations/015_narrow_membership_key.sql', line: 11 },
  ],
  'candidate-keys-one-preserves-old-guarantee': [
    { path: 'migrations/016_candidate_keys.sql', line: 20 },
  ],
  'pure-column-reorder-is-unchanged': [{ path: 'migrations/016a_reorder_key.sql', line: 4 }],
  'schema-qualified-retained-and-removed-tables': [
    { path: 'migrations/017_account_keys.sql', line: 5 },
  ],
  'partial-inventory-withholds-confirmation': [
    { path: 'migrations/018_partial_inventory.sql', line: 3 },
  ],
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score<T>(actual: readonly T[], expected: readonly T[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function inputFor(item: Case): MigrationUniqueConstraintsInput {
  return { before: item.before, after: item.after, sources: sourcesByCase[item.id]! };
}

describe('DataGuard unique key replacement corpus v1', () => {
  it('replays both analyzers against identical inventories and scores labels one to one', () => {
    const corpus = loadCorpus();
    let addedTotals = { truePositives: 0, extras: 0, misses: 0 };
    let weakenedTotals = { truePositives: 0, extras: 0, misses: 0 };

    for (const item of corpus.cases) {
      const input = inputFor(item);
      const actualAdded = compareMigrationUniqueConstraints(input).diagnostics;
      const actualWeakened = compareMigrationUniqueLoss(input).diagnostics;
      const added = score(actualAdded, item.expectedAdded);
      const weakened = score(actualWeakened, item.expectedWeakened);
      expect(added.extras, `${item.id}: extra addition diagnostics`).toBe(0);
      expect(added.misses, `${item.id}: missing addition diagnostics`).toBe(0);
      expect(weakened.extras, `${item.id}: extra weakening diagnostics`).toBe(0);
      expect(weakened.misses, `${item.id}: missing weakening diagnostics`).toBe(0);
      addedTotals = {
        truePositives: addedTotals.truePositives + added.truePositives,
        extras: addedTotals.extras + added.extras,
        misses: addedTotals.misses + added.misses,
      };
      weakenedTotals = {
        truePositives: weakenedTotals.truePositives + weakened.truePositives,
        extras: weakenedTotals.extras + weakened.extras,
        misses: weakenedTotals.misses + weakened.misses,
      };
    }

    const addedPrecision =
      addedTotals.truePositives / (addedTotals.truePositives + addedTotals.extras);
    const addedRecall =
      addedTotals.truePositives / (addedTotals.truePositives + addedTotals.misses);
    const weakenedPrecision =
      weakenedTotals.truePositives / (weakenedTotals.truePositives + weakenedTotals.extras);
    const weakenedRecall =
      weakenedTotals.truePositives / (weakenedTotals.truePositives + weakenedTotals.misses);
    console.info('DataGuard unique key replacement fixture scores', {
      added: { ...addedTotals, precision: addedPrecision, recall: addedRecall },
      weakened: { ...weakenedTotals, precision: weakenedPrecision, recall: weakenedRecall },
    });
    expect(addedTotals).toEqual({ truePositives: 6, extras: 0, misses: 0 });
    expect(weakenedTotals).toEqual({ truePositives: 3, extras: 0, misses: 0 });
    expect(addedPrecision).toBe(1);
    expect(addedRecall).toBe(1);
    expect(weakenedPrecision).toBe(1);
    expect(weakenedRecall).toBe(1);
  });

  it('keeps a genuine addition alongside a weakening on the same comparison', () => {
    const seeded = loadCorpus().cases.find(
      ({ id }) => id === 'wider-replacement-addition-and-weakening',
    )!;
    const input = inputFor(seeded);
    expect(compareMigrationUniqueConstraints(input).diagnostics).toEqual(seeded.expectedAdded);
    expect(compareMigrationUniqueLoss(input).diagnostics).toEqual(seeded.expectedWeakened);
  });

  it('counts a spurious or missed label as a precision and recall failure', () => {
    const seeded = loadCorpus().cases.find(
      ({ id }) => id === 'wider-replacement-addition-and-weakening',
    )!;
    const actual = compareMigrationUniqueLoss(inputFor(seeded)).diagnostics;
    const spurious = [
      { ...seeded.expectedWeakened[0]!, table: 'wrong_table' } as WeakenedDiagnostic,
    ];
    expect(score(actual, spurious)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score(actual, [])).toMatchObject({ extras: 1, misses: 0, precision: 0, recall: null });
    expect(score([], seeded.expectedWeakened)).toMatchObject({
      extras: 0,
      misses: 1,
      precision: null,
      recall: 0,
    });
  });
});

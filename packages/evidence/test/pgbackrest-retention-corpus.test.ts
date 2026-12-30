import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareBackupRetention } from '../src/pgbackrest-retention-changes.js';
import type {
  BackupRetentionAssessmentChange,
  BackupRetentionChangesReport,
} from '../src/pgbackrest-retention-changes.js';
import type { BackupRetentionReviewInput } from '../src/backup-retention-review.js';

type Group = 'newlyUnmet' | 'persistentShortfalls' | 'recoveredCoverage' | 'newlyUnknown';
type Diagnostic = BackupRetentionAssessmentChange;
interface CorpusCase {
  id: string;
  before: BackupRetentionReviewInput;
  after: BackupRetentionReviewInput;
  expected: Record<Group, Diagnostic[]>;
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}
const groups: Group[] = ['newlyUnmet', 'persistentShortfalls', 'recoveredCoverage', 'newlyUnknown'];
const requiredIds = [
  'retention-transitions-with-explicit-requirements',
  'retention-transitions-with-reordered-inputs',
];
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/pgbackrest-retention-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(item));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  for (const item of corpus.cases)
    expect(Object.keys(item.expected).sort()).toEqual([...groups].sort());
  return corpus;
}

function evaluate(item: CorpusCase): BackupRetentionChangesReport {
  return compareBackupRetention({ before: item.before, after: item.after });
}

describe('pgBackRest retention corpus v1', () => {
  it('replays each fictional comparison with exact one-to-one labels', () => {
    const corpus = loadCorpus();
    const totals = Object.fromEntries(
      groups.map((group) => [group, { truePositives: 0, extras: 0, misses: 0 }]),
    ) as Record<Group, ReturnType<typeof score>>;
    for (const item of corpus.cases) {
      const report = evaluate(item);
      expect(report.evidenceLevel, item.id).toBe('model_inferred');
      for (const group of groups) {
        const actual = report[group];
        expect(
          actual.every(
            ({ before, after }) =>
              before.evidenceLevel === 'model_inferred' && after.evidenceLevel === 'model_inferred',
          ),
          `${item.id}/${group}: evidence`,
        ).toBe(true);
        const measured = score(actual, item.expected[group]);
        expect(measured, `${item.id}/${group}: diagnostics`).toEqual({
          truePositives: item.expected[group].length,
          extras: 0,
          misses: 0,
        });
        totals[group].truePositives += measured.truePositives;
        totals[group].extras += measured.extras;
        totals[group].misses += measured.misses;
      }
    }
    console.info('pgBackRest retention complete-comparison counts', totals, {
      inconclusiveCases: 0,
    });
    expect(totals).toEqual({
      newlyUnmet: { truePositives: 2, extras: 0, misses: 0 },
      persistentShortfalls: { truePositives: 4, extras: 0, misses: 0 },
      recoveredCoverage: { truePositives: 2, extras: 0, misses: 0 },
      newlyUnknown: { truePositives: 2, extras: 0, misses: 0 },
    });
  });

  it('scores an altered expected identity as both a miss and an extra', () => {
    const item = loadCorpus().cases[0]!;
    const actual = evaluate(item).newlyUnmet;
    const changed = item.expected.newlyUnmet.map((label, index) =>
      index === 0 ? { ...label, after: { ...label.after, stanza: 'wrong-resource' } } : label,
    );
    expect(score(actual, changed)).toEqual({ truePositives: 0, extras: 1, misses: 1 });
  });
});

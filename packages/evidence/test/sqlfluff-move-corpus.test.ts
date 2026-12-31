import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { indexChangedLines } from '../src/changed-lines.js';
import {
  SQLFLUFF_PINNED_VERSION,
  type SqlfluffFileReport,
} from '../src/sqlfluff-change-evidence.js';
import {
  compareSqlfluffViolationRegressions,
  type SqlfluffFileMapping,
} from '../src/sqlfluff-violation-regressions.js';

type Label = { path: string; line: number; position: number; code: string };
type CorpusCase = {
  id: string;
  beforeReports: SqlfluffFileReport[];
  headReports: SqlfluffFileReport[];
  fileMappings: SqlfluffFileMapping[];
  changedHeadLines: Array<{ path: string; lines: Array<{ start: number; end: number }> }>;
  expected: Label[];
  unavailable?: Array<{ path: string; reason: string }>;
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  toolVersion: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/sqlfluff-move-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'renamed-migration-multiplicity-and-correction',
  'failed-comparison-with-supported-new-finding',
] as const;

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('sqlfluff-move-corpus-v1');
  expect(corpus.toolVersion).toBe(SQLFLUFF_PINNED_VERSION);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function key(label: Label): string {
  return JSON.stringify([label.path, label.line, label.position, label.code]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(key(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function replay(item: CorpusCase, toolVersion: string = SQLFLUFF_PINNED_VERSION) {
  return compareSqlfluffViolationRegressions({
    beforeToolVersion: toolVersion,
    headToolVersion: toolVersion,
    beforeReports: item.beforeReports,
    headReports: item.headReports,
    fileMappings: item.fileMappings,
    changedHeadLines: indexChangedLines(item.changedHeadLines),
  });
}

function labels(files: ReturnType<typeof compareSqlfluffViolationRegressions>['files']): Label[] {
  return files.flatMap((file) =>
    file.status === 'available'
      ? file.newViolations.map(({ path, line, position, code }) => ({ path, line, position, code }))
      : [],
  );
}

describe('SQLFluff migration move corpus v1', () => {
  it('matches hand-authored path, coordinate, code, and multiplicity labels one to one', () => {
    const corpus = loadCorpus();
    const expected = corpus.cases.flatMap((item) => item.expected);
    const actual: Label[] = [];

    for (const item of corpus.cases) {
      const result = replay(item);
      const observed = labels(result.files);
      expect(score(item.expected, observed), `${item.id}: labels`).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      actual.push(...observed);
      if (item.unavailable) {
        expect(
          result.files
            .filter((file) => file.status === 'unavailable')
            .map(({ path, reason }) => ({ path, reason })),
        ).toEqual(item.unavailable);
      }
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects missing report coverage separately and rejects a wrong tool pin', () => {
    const item = loadCorpus().cases[0]!;
    expect(() =>
      compareSqlfluffViolationRegressions({
        beforeToolVersion: SQLFLUFF_PINNED_VERSION,
        headToolVersion: SQLFLUFF_PINNED_VERSION,
        beforeReports: item.beforeReports,
        headReports: [],
        fileMappings: item.fileMappings,
        changedHeadLines: indexChangedLines(item.changedHeadLines),
      }),
    ).toThrow();
    expect(() => replay(item, '3.4.1')).toThrow();
  });

  it('detects drift when a hand-authored label changes and consumes duplicates once', () => {
    const item = loadCorpus().cases[0]!;
    const actual = labels(replay(item).files);
    expect(score([{ ...item.expected[0]!, position: 9 }], actual)).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
    expect(score(item.expected, [...actual, ...actual])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
    });
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildTestpilotHunkAttribution } from '../src/testpilot-hunk-attribution.js';
import type { TestCoverageReport } from '../src/testpilot-line-map.js';

type Label = {
  path: string;
  id: string;
  tests: string[];
  coveredLines: number;
  changedLines: number;
};
type Case = {
  id: string;
  classification: 'seeded' | 'clean';
  reports: { testId: string; lcov: string }[];
  edits: { path: string; id: string; start: number; end: number }[];
  expected: Label[];
  expectedChildren: Label[];
};
type Corpus = {
  version: number;
  binding: { repository: string; head: string };
  cases: Case[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/hunk-boundary-invariance-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };

function readCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
    'clean-boundary-handoff',
    'seeded-boundary-handoff',
  ]);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function replay(corpus: Corpus, item: Case, split: boolean) {
  const reports: TestCoverageReport[] = item.reports.map(({ testId, lcov }) => ({
    binding: corpus.binding,
    testId,
    attribution: 'per-test',
    format: 'lcov',
    provenance,
    bytes: Buffer.from(lcov),
  }));
  const byPath = new Map<string, { id: string; start: number; end: number }[]>();
  for (const { path, id, start, end } of item.edits) {
    const hunks = byPath.get(path) ?? [];
    hunks.push(
      ...(split
        ? [
            { id: `${id}:left`, start, end: start + 2 },
            { id: `${id}:right`, start: start + 3, end },
          ]
        : [{ id, start, end }]),
    );
    byPath.set(path, hunks);
  }
  const changedFiles = [...byPath].map(([path, hunks]) => ({ path, hunks }));
  return buildTestpilotHunkAttribution(corpus.binding, changedFiles, reports);
}

function labelsFrom(result: ReturnType<typeof buildTestpilotHunkAttribution>): Label[] {
  return result.files.flatMap(({ path, hunks }) =>
    hunks.map(({ id, testIds, coveredLines, changedLines }) => ({
      path,
      id,
      tests: [...testIds],
      coveredLines,
      changedLines,
    })),
  );
}

function sortLabels(labels: readonly Label[]): Label[] {
  return [...labels].sort((a, b) => a.path.localeCompare(b.path) || a.id.localeCompare(b.id));
}

function score(actual: readonly string[], expected: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(observation);
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
  };
}

function associationKeys(caseId: string, labels: readonly Label[], child: boolean) {
  return labels.flatMap(({ path, id, tests }) =>
    tests.map(
      (testId) => `${caseId}|${path}|${child ? id.replace(/:(left|right)$/u, '') : id}|${testId}`,
    ),
  );
}

describe('TestPilot hunk boundary invariance corpus v1', () => {
  it('reconciles independently labelled parent and child hunks for seeded and clean cases', () => {
    const corpus = readCorpus();
    const parentAssociations: string[] = [];
    const childAssociations: string[] = [];
    let parentChanged = 0;
    let parentCovered = 0;
    let childChanged = 0;
    let childCovered = 0;

    for (const item of corpus.cases) {
      const parent = replay(corpus, item, false);
      const children = replay(corpus, item, true);
      expect(sortLabels(labelsFrom(parent)), `${item.id}: contiguous hand labels`).toEqual(
        sortLabels(item.expected),
      );
      expect(sortLabels(labelsFrom(children)), `${item.id}: split child hand labels`).toEqual(
        sortLabels(item.expectedChildren),
      );

      for (const parentLabel of item.expected) {
        const siblings = item.expectedChildren.filter(
          ({ path, id }) => path === parentLabel.path && id.startsWith(`${parentLabel.id}:`),
        );
        expect(
          siblings
            .flatMap(({ tests }) => tests)
            .filter((test, index, all) => all.indexOf(test) === index)
            .sort(),
        ).toEqual(parentLabel.tests);
        expect(siblings.reduce((sum, { changedLines }) => sum + changedLines, 0)).toBe(
          parentLabel.changedLines,
        );
        expect(siblings.reduce((sum, { coveredLines }) => sum + coveredLines, 0)).toBe(
          parentLabel.coveredLines,
        );
      }

      expect(parent.summary).toEqual({
        changedLines: item.expected.reduce((sum, label) => sum + label.changedLines, 0),
        coveredLines: item.expected.reduce((sum, label) => sum + label.coveredLines, 0),
      });
      expect(children.summary).toEqual({
        changedLines: item.expectedChildren.reduce((sum, label) => sum + label.changedLines, 0),
        coveredLines: item.expectedChildren.reduce((sum, label) => sum + label.coveredLines, 0),
      });
      parentChanged += parent.summary.changedLines;
      parentCovered += parent.summary.coveredLines;
      childChanged += children.summary.changedLines;
      childCovered += children.summary.coveredLines;
      parentAssociations.push(...associationKeys(item.id, item.expected, false));
      childAssociations.push(...associationKeys(item.id, item.expectedChildren, true));
    }

    expect({ childChanged, childCovered }).toEqual({
      childChanged: parentChanged,
      childCovered: parentCovered,
    });
    expect(score([...new Set(childAssociations)], parentAssociations)).toEqual({
      truePositives: parentAssociations.length,
      extras: 0,
      misses: 0,
    });
    const precisionDenominator = parentAssociations.length;
    const recallDenominator = parentAssociations.length;
    expect({ precisionDenominator, recallDenominator }).toEqual({
      precisionDenominator: 17,
      recallDenominator: 17,
    });
  });

  it('scores each case one to one and detects a perturbed hand label', () => {
    const corpus = readCorpus();
    const actual = [
      ...new Set(
        corpus.cases.flatMap((item) =>
          associationKeys(item.id, labelsFrom(replay(corpus, item, true)), true),
        ),
      ),
    ];
    const expected = corpus.cases.flatMap((item) => associationKeys(item.id, item.expected, false));
    expect(score(actual, expected)).toEqual({ truePositives: 17, extras: 0, misses: 0 });
    const wrong = [...expected];
    wrong[0] = wrong[0]!.replace(/\|[^|]+$/u, '|wrong-test');
    expect(score(actual, wrong)).toEqual({ truePositives: 16, extras: 1, misses: 1 });
  });

  it('rejects overlapping partitions independently of the replay labels', () => {
    const corpus = readCorpus();
    const item = corpus.cases[0]!;
    const report: TestCoverageReport = {
      binding: corpus.binding,
      testId: item.reports[0]!.testId,
      attribution: 'per-test',
      format: 'lcov',
      provenance,
      bytes: Buffer.from(item.reports[0]!.lcov),
    };
    expect(() =>
      buildTestpilotHunkAttribution(
        corpus.binding,
        [
          {
            path: 'src/alpha.ts',
            hunks: [
              { id: 'one', start: 10, end: 13 },
              { id: 'two', start: 13, end: 15 },
            ],
          },
        ],
        [report],
      ),
    ).toThrow('invalid_changed_lines');
  });
});

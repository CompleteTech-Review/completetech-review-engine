import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  projectCloneReportFileCoverage,
  type CloneReportFileCoverageInput,
} from '../src/clone-report-file-coverage.js';

type CorpusCase = {
  id: string;
  description: string;
  input: CloneReportFileCoverageInput;
  expected?: ReturnType<typeof projectCloneReportFileCoverage>;
  omissionLabels?: string[];
  inconclusive?: string;
  rejected?: string;
};
type Corpus = { version: number; scope: string; cases: CorpusCase[] };
type Observation = { caseId: string; path: string };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/clone-scan-omissions-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = [
  'partial-scan-omitted-changed-files-and-cross-file-pair',
  'complete-empty-scan-is-clean',
  'complete-scan-with-normalized-pairs',
  'absent-inventory-inconclusive',
  'mismatched-revision-rejected-control',
];

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  const ids = corpus.cases.map(({ id }) => id);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(ids).size).toBe(ids.length);
  return corpus;
}

function score(labels: readonly Observation[], observations: readonly Observation[]) {
  const remaining = [...labels];
  let truePositives = 0;
  for (const observation of observations) {
    const index = remaining.findIndex(
      (label) => label.caseId === observation.caseId && label.path === observation.path,
    );
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  const falsePositives = observations.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: observations.length ? truePositives / observations.length : null,
    recall: labels.length ? truePositives / labels.length : null,
  };
}

function reversedEquivalent(input: CloneReportFileCoverageInput): CloneReportFileCoverageInput {
  return {
    ...input,
    changedFiles: [...input.changedFiles].reverse(),
    ...(input.inventory
      ? { inventory: { ...input.inventory, files: [...input.inventory.files].reverse() } }
      : {}),
    pairs: [...input.pairs].reverse().map((pair) => ({ first: pair.second, second: pair.first })),
  };
}

describe('clone scan omissions corpus v1', () => {
  it('replays exact partitions and normalized pairs with independently authored omission labels', () => {
    const corpus = loadCorpus();
    const labels: Observation[] = [];
    const observations: Observation[] = [];
    const inconclusive: string[] = [];
    const clean: string[] = [];
    const rejected: string[] = [];

    for (const item of corpus.cases) {
      if (item.rejected) {
        expect(() => projectCloneReportFileCoverage(item.input), item.id).toThrow(item.rejected);
        rejected.push(item.id);
        continue;
      }
      const projection = projectCloneReportFileCoverage(item.input);
      if (item.inconclusive) {
        expect(projection, item.id).toEqual(item.expected);
        expect(projection.status).toBe('incomplete');
        inconclusive.push(item.id);
        continue;
      }

      expect(projection, `${item.id}: exact file partitions and normalized pair inventory`).toEqual(
        item.expected,
      );
      const gold = item.omissionLabels!.map((path) => ({ caseId: item.id, path }));
      const seen = projection.omittedFiles!.map((path) => ({ caseId: item.id, path }));
      labels.push(...gold);
      observations.push(...seen);
      if (gold.length === 0 && seen.length === 0) clean.push(item.id);

      expect(
        projectCloneReportFileCoverage(reversedEquivalent(item.input)),
        `${item.id}: reordered inputs`,
      ).toEqual(projection);
    }

    const measured = score(labels, observations);
    console.info('clone scan omissions local score', measured, { clean, inconclusive, rejected });
    expect(measured).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(clean).toEqual(['complete-empty-scan-is-clean', 'complete-scan-with-normalized-pairs']);
    expect(inconclusive).toEqual(['absent-inventory-inconclusive']);
    expect(rejected).toEqual(['mismatched-revision-rejected-control']);
  });

  it('does not match a deliberately wrong omission label', () => {
    const item = loadCorpus().cases.find(({ id }) => id.startsWith('partial-scan'))!;
    const result = projectCloneReportFileCoverage(item.input);
    const actual = result.omittedFiles!.map((path) => ({ caseId: item.id, path }));
    const wrong = item.omissionLabels!.map((path) => ({ caseId: item.id, path: `${path}.wrong` }));
    expect(score(wrong, actual)).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 2,
      precision: 0,
      recall: 0,
    });
  });
});

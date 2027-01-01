import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validateDocLinkLineRanges } from '../src/doc-link-line-ranges.js';
import type {
  DocLineFile,
  DocLineLink,
  DocLineRangeDiagnosticCode,
} from '../src/doc-link-line-ranges.js';

type Observation = {
  caseId: string;
  code: DocLineRangeDiagnosticCode;
  linkIndex: number;
  sourcePath: string;
  sourceLine: number;
  targetPath?: string;
};
type CorpusCase = {
  id: string;
  description: string;
  inventoryComplete: boolean;
  files: DocLineFile[];
  links: DocLineLink[];
  expected: Omit<Observation, 'caseId'>[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  validator: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/source-line-range-corpus-v1/corpus.json', import.meta.url),
);
const REQUIRED_CASE_IDS = [
  'final-valid-line-after-shortening',
  'partially-out-of-range-span',
  'reversed-coordinates',
  'known-empty-target',
  'missing-line-count',
  'missing-file-complete-inventory',
  'missing-file-partial-inventory',
  'relative-query-repeated-and-heading-links',
] as const;
const UNAVAILABLE_CODES = new Set<DocLineRangeDiagnosticCode>([
  'line-count-unavailable',
  'inventory-incomplete',
]);

function identity(observation: Observation): string {
  return JSON.stringify([
    observation.caseId,
    observation.code,
    observation.linkIndex,
    observation.sourcePath,
    observation.sourceLine,
    observation.targetPath ?? null,
  ]);
}

function scoreOneToOne(expected: readonly Observation[], actual: readonly Observation[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(identity(observation));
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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('source-line-range-corpus-v1');
  expect(corpus.validator).toBe('validateDocLinkLineRanges');
  expect(corpus.scope).toMatch(/offline/i);
  expect(corpus.scope).toMatch(/no filesystem lookup or link requests/i);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

function replay(entry: CorpusCase): Observation[] {
  const result = validateDocLinkLineRanges({
    files: entry.files,
    links: entry.links,
    inventoryComplete: entry.inventoryComplete,
  });
  expect(result.validatorVersion).toBe('1.0.0');
  expect(result.evidenceLevel).toBe('static_tool');
  return result.diagnostics.map((diagnostic) => ({ caseId: entry.id, ...diagnostic }));
}

function labels(entry: CorpusCase): Observation[] {
  return entry.expected.map((observation) => ({ caseId: entry.id, ...observation }));
}

describe('source line range synthetic corpus v1', () => {
  it('replays each case against one-to-one labels and scores unavailable evidence separately', () => {
    const corpus = loadCorpus();
    const expectedScored: Observation[] = [];
    const actualScored: Observation[] = [];
    const expectedUnavailable: Observation[] = [];
    const actualUnavailable: Observation[] = [];

    for (const entry of corpus.cases) {
      const expected = labels(entry);
      const actual = replay(entry);
      expect(actual, `${entry.id}: exact diagnostic observations`).toEqual(expected);

      expectedScored.push(...expected.filter(({ code }) => !UNAVAILABLE_CODES.has(code)));
      actualScored.push(...actual.filter(({ code }) => !UNAVAILABLE_CODES.has(code)));
      expectedUnavailable.push(...expected.filter(({ code }) => UNAVAILABLE_CODES.has(code)));
      actualUnavailable.push(...actual.filter(({ code }) => UNAVAILABLE_CODES.has(code)));
    }

    expect(scoreOneToOne(expectedScored, actualScored)).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 6,
      recallDenominator: 6,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expectedUnavailable, actualUnavailable)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
  });

  it('scores a dropped repeated label as an extra occurrence', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(({ id }) => id === 'relative-query-repeated-and-heading-links');
    expect(entry).toBeDefined();
    const expected = labels(entry!);
    const actual = replay(entry!);
    const droppedRepeatedLabel = expected.filter((observation) => observation.linkIndex !== 1);

    expect(scoreOneToOne(droppedRepeatedLabel, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 1,
      precision: 0.5,
      recall: 1,
    });
  });
});

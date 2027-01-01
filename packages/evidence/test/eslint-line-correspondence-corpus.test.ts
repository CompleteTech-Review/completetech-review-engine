import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareEslintCleanCodeDelta,
  type EslintCleanCodeDeltaInput,
} from '../src/eslint-clean-code-delta.js';
import type { NormalizedJsonResult } from '../src/json-normalizer.js';

type Label = {
  classification: 'existing' | 'newlyObserved';
  path: string;
  ruleId: string;
  startLine: number;
  endLine: number;
  change: NormalizedJsonResult['change'];
};
type ReportFile = {
  path: string;
  messages: Array<{
    ruleId: string;
    severity: 1 | 2;
    message: string;
    line: number;
    endLine?: number;
  }>;
  errorCount: number;
  warningCount: number;
};
type Case = {
  id: string;
  beforeRevision: string;
  afterRevision: string;
  beforeRoot: string;
  afterRoot: string;
  afterConfiguration?: EslintCleanCodeDeltaInput['afterConfiguration'];
  changedFiles: EslintCleanCodeDeltaInput['changedFiles'];
  lineCorrespondence: EslintCleanCodeDeltaInput['lineCorrespondence'];
  before: ReportFile[];
  after: ReportFile[];
  expected: Label[];
  unavailable?: string;
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  tool: EslintCleanCodeDeltaInput['before']['provenance'];
  configuration: {
    before: EslintCleanCodeDeltaInput['beforeConfiguration'];
    after: EslintCleanCodeDeltaInput['afterConfiguration'];
  };
  cases: Case[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/eslint-line-correspondence-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-shift-plus-new-same-rule',
  'corrected-revision-old-violation-persists',
  'independent-clean-revision',
  'incompatible-configuration-unavailable',
] as const;

function report(files: ReportFile[], root: string): Buffer {
  return Buffer.from(
    JSON.stringify(
      files.map((file) => ({
        ...file,
        filePath: `${root}/${file.path}`,
      })),
    ),
  );
}

function label(classification: Label['classification'], result: NormalizedJsonResult): Label {
  if (
    result.ruleId === null ||
    result.ruleId === undefined ||
    result.startLine === null ||
    result.endLine === null
  )
    throw new Error('Corpus result is missing rule or coordinates');
  return {
    classification,
    path: result.path,
    ruleId: result.ruleId,
    startLine: result.startLine,
    endLine: result.endLine,
    change: result.change,
  };
}

function key(value: Label): string {
  return JSON.stringify([
    value.classification,
    value.path,
    value.ruleId,
    value.startLine,
    value.endLine,
    value.change,
  ]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const unmatched = expected.map(key);
  let truePositives = 0;
  for (const observed of actual) {
    const index = unmatched.indexOf(key(observed));
    if (index < 0) continue;
    truePositives++;
    unmatched.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('eslint-line-correspondence-corpus-v1');
  expect(corpus.tool).toEqual({ toolName: 'eslint', toolVersion: '10.0.0', tier: 0 });
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredIds].sort());
  expect(
    new Set(
      corpus.cases.flatMap(({ beforeRevision, afterRevision }) => [beforeRevision, afterRevision]),
    ).size,
  ).toBe(corpus.cases.length * 2);
  return corpus;
}

function replay(item: Case, corpus: Corpus) {
  return compareEslintCleanCodeDelta({
    beforeConfiguration: corpus.configuration.before,
    afterConfiguration: item.afterConfiguration ?? corpus.configuration.after,
    before: {
      report: report(item.before, item.beforeRoot),
      provenance: corpus.tool,
      repositoryRoot: item.beforeRoot,
    },
    after: {
      report: report(item.after, item.afterRoot),
      provenance: corpus.tool,
      repositoryRoot: item.afterRoot,
    },
    changedFiles: item.changedFiles,
    lineCorrespondence: item.lineCorrespondence,
  });
}

function observations(result: Extract<ReturnType<typeof replay>, { status: 'compared' }>): Label[] {
  return [
    ...result.existing.map((item) => label('existing', item)),
    ...result.newlyObserved.map((item) => label('newlyObserved', item)),
  ];
}

describe('ESLint line correspondence corpus v1', () => {
  it('replays fixed seeded, corrected, and independent clean revisions against independent labels', () => {
    const corpus = loadCorpus();
    const scoreable = corpus.cases.filter((item) => !item.unavailable);
    const expected = scoreable.flatMap(({ expected: entries }) => entries);
    const actual: Label[] = [];

    for (const item of scoreable) {
      const result = replay(item, corpus);
      expect(result.status, item.id).toBe('compared');
      if (result.status !== 'compared') continue;
      const observed = observations(result);
      expect(score(item.expected, observed), item.id).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      actual.push(...observed);
      if (item.id === 'seeded-shift-plus-new-same-rule') {
        expect(observed).toContainEqual({
          classification: 'existing',
          path: 'src/a.ts',
          ruleId: 'no-console',
          startLine: 14,
          endLine: 14,
          change: 'changed_file',
        });
        expect(observed).toContainEqual({
          classification: 'newlyObserved',
          path: 'src/a.ts',
          ruleId: 'no-console',
          startLine: 30,
          endLine: 30,
          change: 'changed_line',
        });
      }
      if (item.id === 'corrected-revision-old-violation-persists') {
        expect(
          observed.map(({ ruleId, classification }) => [ruleId, classification]),
        ).toContainEqual(['no-alert', 'existing']);
      }
      if (item.id === 'independent-clean-revision') expect(observed).toEqual([]);
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    const perturbed = actual.map((entry, index) =>
      index === 0 ? { ...entry, startLine: entry.startLine + 1 } : entry,
    );
    expect(score(expected, perturbed)).toMatchObject({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });

  it('keeps incompatible configuration comparisons unscored', () => {
    const corpus = loadCorpus();
    const unavailable = corpus.cases.filter((item) => item.unavailable);
    expect(unavailable.map(({ id }) => id)).toEqual(['incompatible-configuration-unavailable']);
    for (const item of unavailable) {
      expect(replay(item, corpus)).toEqual({ status: 'unavailable', reason: item.unavailable });
    }
    expect(unavailable.flatMap(({ expected }) => expected)).toHaveLength(0);
  });
});

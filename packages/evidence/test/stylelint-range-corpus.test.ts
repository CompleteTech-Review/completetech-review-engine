import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  indexChangedLines,
  matchChange,
  type ChangedFile,
  type ChangeMatch,
} from '../src/changed-lines.js';
import {
  mapStylelintChangeEvidence,
  type StylelintDiagnostic,
  type StylelintExecution,
  type StylelintFileInventory,
  type StylelintReport,
} from '../src/stylelint-change-evidence.js';

type ExpectedDiagnostic = Pick<StylelintDiagnostic, 'rule' | 'location' | 'change'>;

type CorpusCase = {
  id: string;
  description: string;
  startLineCheck?: {
    path: string;
    line: number;
    expectedStartLineMatch: ChangeMatch;
  };
  inventory: StylelintFileInventory;
  changedFiles: ChangedFile[];
  report: StylelintReport;
  expectedStatus: 'complete' | 'incomplete' | 'parse_failure';
  state?: 'unreviewed' | 'incomplete' | 'parse_failure';
  expected: ExpectedDiagnostic[];
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  synthetic: boolean;
  execution: StylelintExecution;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/stylelint-range-corpus-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'overlapping-changed-ranges',
  'exact-duplicate-observations',
  'distinct-rules-same-position',
  'corrected-clean-stylesheet',
  'unreviewed-inventory-file',
  'incomplete-report',
  'incomplete-inventory',
  'parse-failure-report',
] as const;

function diagnosticLabel(diagnostic: StylelintDiagnostic): ExpectedDiagnostic {
  return {
    rule: diagnostic.rule,
    location: diagnostic.location,
    change: diagnostic.change,
  };
}

function key(label: ExpectedDiagnostic): string {
  return JSON.stringify([
    label.location.path,
    label.location.line,
    label.location.column ?? null,
    label.location.endLine ?? null,
    label.location.endColumn ?? null,
    label.rule,
    label.change,
  ]);
}

function score(expected: readonly ExpectedDiagnostic[], actual: readonly ExpectedDiagnostic[]) {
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
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function reverseInputs(item: CorpusCase) {
  return {
    inventory: {
      complete: item.inventory.complete,
      files: [...item.inventory.files].reverse(),
    },
    changedFiles: [...item.changedFiles].reverse().map((file) => ({
      path: file.path,
      lines: [...file.lines].reverse(),
    })),
    report: {
      status: item.report.status,
      warnings: [...item.report.warnings].reverse(),
    },
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('stylelint-range-corpus-v1');
  expect(corpus.synthetic).toBe(true);
  expect(corpus.execution).toEqual({
    status: 'executed',
    tier: 0,
    tool: 'stylelint',
    toolVersion: '16.14.1',
  });
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

describe('VisualGuard Stylelint changed-range corpus v1', () => {
  it('scores overlapping ranges, duplicates, and co-located distinct rules one to one', () => {
    const corpus = loadCorpus();
    const scoredCases = corpus.cases.filter((item) => !item.state && item.expected.length > 0);
    const expected = scoredCases.flatMap((item) => item.expected);
    const actual: ExpectedDiagnostic[] = [];

    for (const item of scoredCases) {
      const result = mapStylelintChangeEvidence(
        corpus.execution,
        item.inventory,
        item.changedFiles,
        item.report,
      );
      expect(result.status).toBe(item.expectedStatus);
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.evidenceLevel).toBe('static_tool');
        expect(diagnostic.evidence).toEqual({ source: 'static_tool', tier: 0 });
      }

      const observed = result.diagnostics.map(diagnosticLabel);
      expect(score(item.expected, observed), `${item.id}: labels`).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      actual.push(...observed);

      if (item.startLineCheck) {
        expect(
          matchChange(
            indexChangedLines(item.changedFiles),
            item.startLineCheck.path,
            item.startLineCheck.line,
          ),
        ).toBe(item.startLineCheck.expectedStartLineMatch);
      }
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 7,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 7,
      recallDenominator: 7,
      precision: 1,
      recall: 1,
    });
  });

  it('checks clean, unreviewed, incomplete, and parse-failure states independently', () => {
    const corpus = loadCorpus();

    const clean = corpus.cases.find(({ id }) => id === 'corrected-clean-stylesheet')!;
    const cleanResult = mapStylelintChangeEvidence(
      corpus.execution,
      clean.inventory,
      clean.changedFiles,
      clean.report,
    );
    expect(cleanResult.status).toBe('complete');
    expect(score(clean.expected, cleanResult.diagnostics.map(diagnosticLabel))).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 0,
      recallDenominator: 0,
      precision: null,
      recall: null,
    });

    const unreviewed = corpus.cases.find(({ id }) => id === 'unreviewed-inventory-file')!;
    const unreviewedResult = mapStylelintChangeEvidence(
      corpus.execution,
      unreviewed.inventory,
      unreviewed.changedFiles,
      unreviewed.report,
    );
    expect(unreviewedResult.status).toBe('complete');
    expect(score(unreviewed.expected, unreviewedResult.diagnostics.map(diagnosticLabel))).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });

    const nonComplete = corpus.cases.filter(
      (item) => item.state === 'incomplete' || item.state === 'parse_failure',
    );
    expect(nonComplete.map(({ id }) => id).sort()).toEqual([
      'incomplete-inventory',
      'incomplete-report',
      'parse-failure-report',
    ]);
    for (const item of nonComplete) {
      const result = mapStylelintChangeEvidence(
        corpus.execution,
        item.inventory,
        item.changedFiles,
        item.report,
      );
      expect(result.status, `${item.id}: status`).toBe(item.expectedStatus);
      expect(result.diagnostics, `${item.id}: diagnostics`).toEqual([]);
    }
  });

  it('keeps outputs and scores identical under reversed input ordering', () => {
    const corpus = loadCorpus();
    for (const item of corpus.cases) {
      const forward = mapStylelintChangeEvidence(
        corpus.execution,
        item.inventory,
        item.changedFiles,
        item.report,
      );
      const reversedInput = reverseInputs(item);
      const reversed = mapStylelintChangeEvidence(
        corpus.execution,
        reversedInput.inventory,
        reversedInput.changedFiles,
        reversedInput.report,
      );
      expect(reversed, `${item.id}: reversed output`).toEqual(forward);
      expect(
        score(item.expected, reversed.diagnostics.map(diagnosticLabel)),
        `${item.id}: reversed score`,
      ).toEqual(score(item.expected, forward.diagnostics.map(diagnosticLabel)));
    }
  });

  it('reports a miss and an extra when a label changes and consumes labels once', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'exact-duplicate-observations')!;
    const result = mapStylelintChangeEvidence(
      corpus.execution,
      item.inventory,
      item.changedFiles,
      item.report,
    );
    const actual = result.diagnostics.map(diagnosticLabel);

    expect(score(item.expected, [...actual, ...actual])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 1,
      precision: 0.5,
      recall: 1,
    });

    const changedRuleLabel = [{ ...item.expected[0]!, rule: 'length-zero-no-unit' }];
    expect(score(changedRuleLabel, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
  });
});

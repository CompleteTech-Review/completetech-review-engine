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
  normalizeRuffChangeEvidence,
  type RuffDiagnosticObservation,
} from '../src/ruff-change-evidence.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';

type ExpectedObservation = Pick<
  RuffDiagnosticObservation,
  'ruleId' | 'path' | 'startLine' | 'endLine' | 'changeMatch' | 'overlapsChangedLines'
>;

type CorpusCase = {
  id: string;
  startLineMatch?: ChangeMatch;
  tool?: TrustedToolProvenance;
  changedFiles: ChangedFile[];
  results: Array<{
    ruleId: string;
    message: string;
    level: 'error' | 'warning' | 'note' | 'none';
    path?: string;
    startLine?: number;
    endLine?: number;
  }>;
  expected: ExpectedObservation[];
  unavailable?: string;
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  tool: TrustedToolProvenance;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/ruff-range-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'overlap-from-before-first-range',
  'second-range-and-changed-file-outside-ranges',
  'unchanged-file',
  'unmapped-location-unavailable',
  'empty-valid-report',
  'wrong-tool-identity',
] as const;

function sarifFor(item: CorpusCase, corpus: Corpus) {
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: item.tool?.toolName ?? corpus.tool.toolName,
              version: item.tool?.toolVersion ?? corpus.tool.toolVersion,
            },
          },
          results: item.results.map((result) => ({
            ruleId: result.ruleId,
            message: { text: result.message },
            level: result.level,
            locations:
              result.path === undefined
                ? []
                : [
                    {
                      physicalLocation: {
                        artifactLocation: { uri: result.path },
                        region: {
                          startLine: result.startLine,
                          ...(result.endLine === undefined ? {} : { endLine: result.endLine }),
                        },
                      },
                    },
                  ],
          })),
        },
      ],
    }),
  );
}

function observationLabel(observation: RuffDiagnosticObservation): ExpectedObservation {
  return {
    ruleId: observation.ruleId,
    path: observation.path,
    startLine: observation.startLine,
    endLine: observation.endLine,
    changeMatch: observation.changeMatch,
    overlapsChangedLines: observation.overlapsChangedLines,
  };
}

function key(label: ExpectedObservation): string {
  return JSON.stringify([
    label.ruleId,
    label.path,
    label.startLine,
    label.endLine,
    label.changeMatch,
    label.overlapsChangedLines,
  ]);
}

function score(expected: readonly ExpectedObservation[], actual: readonly ExpectedObservation[]) {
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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('ruff-range-corpus-v1');
  expect(corpus.tool).toEqual({ toolName: 'ruff', toolVersion: '0.11.4', tier: 0 });
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

describe('Ruff changed-range corpus v1', () => {
  it('matches independently authored rule and coordinate labels one to one', () => {
    const corpus = loadCorpus();
    const scoreable = corpus.cases.filter((item) => !item.unavailable);
    const expected = scoreable.flatMap((item) => item.expected);
    const actual: ExpectedObservation[] = [];

    for (const item of scoreable) {
      const normalized = normalizeRuffChangeEvidence(
        sarifFor(item, corpus),
        corpus.tool,
        item.changedFiles,
      );
      const observed = normalized.observations.map(observationLabel);
      expect(score(item.expected, observed), `${item.id}: range labels`).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      actual.push(...observed);

      if (item.id === 'overlap-from-before-first-range') {
        expect(item.startLineMatch).toBe('changed_file');
        expect(
          matchChange(
            indexChangedLines(item.changedFiles),
            observed[0]!.path,
            observed[0]!.startLine,
          ),
        ).toBe(item.startLineMatch);
        expect(observed[0]).toMatchObject({
          startLine: 8,
          changeMatch: 'changed_line',
          overlapsChangedLines: true,
        });
      }
      if (item.id === 'empty-valid-report') {
        expect(normalized.counts).toEqual({
          changedLine: 0,
          changedFile: 0,
          unchangedFile: 0,
          unmapped: 0,
        });
      }
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
  });

  it('reports unavailable inputs separately and does not count an empty report as a clean finding', () => {
    const corpus = loadCorpus();
    const unavailable = corpus.cases.filter((item) => item.unavailable);
    expect(unavailable.map(({ id }) => id).sort()).toEqual([
      'unmapped-location-unavailable',
      'wrong-tool-identity',
    ]);

    for (const item of unavailable) {
      try {
        normalizeRuffChangeEvidence(sarifFor(item, corpus), corpus.tool, item.changedFiles);
        expect.fail(`${item.id}: expected unavailable normalization`);
      } catch (error) {
        expect(error).toBeInstanceOf(NormalizationError);
        expect((error as NormalizationError).reason).toBe(
          item.id === 'wrong-tool-identity' ? 'invalid_provenance' : 'invalid_sarif',
        );
      }
    }

    const empty = corpus.cases.find(({ id }) => id === 'empty-valid-report')!;
    const normalized = normalizeRuffChangeEvidence(
      sarifFor(empty, corpus),
      corpus.tool,
      empty.changedFiles,
    );
    expect(score([], normalized.observations.map(observationLabel))).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 0,
      recallDenominator: 0,
      precision: null,
      recall: null,
    });
  });

  it('fails on a changed coordinate label and consumes an expected label only once', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'overlap-from-before-first-range')!;
    const report = normalizeRuffChangeEvidence(
      sarifFor(item, corpus),
      corpus.tool,
      item.changedFiles,
    );
    const actual = report.observations.map(observationLabel);
    expect(score(item.expected, [...actual, ...actual])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
    });
    const wrongLabel = [{ ...item.expected[0]!, ruleId: 'F401' }];
    expect(score(wrongLabel, actual)).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});

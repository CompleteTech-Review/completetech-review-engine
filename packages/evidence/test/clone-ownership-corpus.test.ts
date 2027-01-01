import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import {
  detectCloneComponentSpread,
  type CloneComponentPairDiagnostic,
  type CloneComponentSnapshot,
  type CloneComponentSpreadResult,
} from '../src/clone-component-spread.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';

interface ExpectedDiagnostic extends CloneComponentPairDiagnostic {
  readonly changedLines: readonly ChangedFile[];
}

interface DeterminateCase {
  readonly id: string;
  readonly description: string;
  readonly determinate: true;
  readonly base: CloneComponentSnapshot;
  readonly head: CloneComponentSnapshot;
  readonly changedFiles: readonly ChangedFile[];
  readonly expectedEvidence: Pick<CloneComponentSpreadResult, 'source' | 'evidenceLevel' | 'tool'>;
  readonly expected: readonly ExpectedDiagnostic[];
}

interface RejectedCase {
  readonly id: string;
  readonly description: string;
  readonly determinate: false;
  readonly rejectionReason: NormalizationError['reason'];
  readonly base: CloneComponentSnapshot;
  readonly head: CloneComponentSnapshot;
  readonly changedFiles: readonly ChangedFile[];
  readonly expected: readonly [];
}

type CorpusCase = DeterminateCase | RejectedCase;

interface Corpus {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly tool: TrustedToolProvenance;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/clone-ownership-corpus-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'newly-connected-reversed-and-repeated',
  'expanded-existing-pair',
  'same-component-duplication',
  'unchanged-cross-component-outside-diff',
  'existing-pair-unchanged-count',
  'missing-ownership-rejected',
  'mismatched-jscpd-version-rejected',
] as const;

interface LabelKeyInput {
  readonly code: CloneComponentPairDiagnostic['code'];
  readonly status: CloneComponentPairDiagnostic['status'];
  readonly components: CloneComponentPairDiagnostic['components'];
  readonly basePairCount: number;
  readonly headPairCount: number;
  readonly baseFileCount: number;
  readonly headFileCount: number;
  readonly affectedFiles: readonly string[];
  readonly example: CloneComponentPairDiagnostic['example'];
}

function diagnosticFromAnswerKey(entry: ExpectedDiagnostic): CloneComponentPairDiagnostic {
  return {
    code: entry.code,
    status: entry.status,
    components: entry.components,
    basePairCount: entry.basePairCount,
    headPairCount: entry.headPairCount,
    baseFileCount: entry.baseFileCount,
    headFileCount: entry.headFileCount,
    affectedFiles: entry.affectedFiles,
    example: entry.example,
  };
}

function labelKey(value: LabelKeyInput): string {
  return JSON.stringify([
    value.code,
    value.status,
    value.components,
    value.basePairCount,
    value.headPairCount,
    value.baseFileCount,
    value.headFileCount,
    value.affectedFiles,
    value.example,
  ]);
}

function score(expected: readonly LabelKeyInput[], actual: readonly LabelKeyInput[]) {
  const remaining = expected.map(labelKey);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(labelKey(item));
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
  expect(corpus.corpusId).toBe('clone-ownership-corpus-v1');
  expect(corpus.tool).toEqual({ toolName: 'jscpd', toolVersion: '4.0.5', tier: 0 });
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

describe('clone ownership corpus v1', () => {
  it('replays determinate cases through detectCloneComponentSpread with exact labels and attribution', () => {
    const corpus = loadCorpus();
    const determinateCases = corpus.cases.filter(
      (item): item is DeterminateCase => item.determinate,
    );
    const expectedAll: CloneComponentPairDiagnostic[] = [];
    const actualAll: CloneComponentPairDiagnostic[] = [];

    for (const item of determinateCases) {
      const result = detectCloneComponentSpread(item.base, item.head, item.changedFiles);
      expect(
        { source: result.source, evidenceLevel: result.evidenceLevel, tool: result.tool },
        `${item.id}: evidence attribution`,
      ).toEqual(item.expectedEvidence);

      const expectedDiagnostics = item.expected.map(diagnosticFromAnswerKey);
      expect(result.diagnostics, `${item.id}: exact diagnostics`).toEqual(expectedDiagnostics);
      for (const answer of item.expected) {
        expect(answer.changedLines, `${item.id}: answer key changedLines`).toEqual(
          item.changedFiles,
        );
      }

      expectedAll.push(...expectedDiagnostics);
      actualAll.push(...result.diagnostics);
    }

    const metrics = score(expectedAll, actualAll);
    expect(metrics).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
  });

  it('reports rejected unknown cases separately without counting them in precision or recall', () => {
    const corpus = loadCorpus();
    const rejectedCases = corpus.cases.filter((item): item is RejectedCase => !item.determinate);
    const unknownIds: string[] = [];

    for (const item of rejectedCases) {
      try {
        detectCloneComponentSpread(item.base, item.head, item.changedFiles);
        expect.fail(`${item.id}: expected NormalizationError(${item.rejectionReason})`);
      } catch (error) {
        expect(error, `${item.id}: error class`).toBeInstanceOf(NormalizationError);
        expect((error as NormalizationError).reason, `${item.id}: rejection reason`).toBe(
          item.rejectionReason,
        );
        unknownIds.push(item.id);
      }
    }

    expect(unknownIds.sort()).toEqual([
      'mismatched-jscpd-version-rejected',
      'missing-ownership-rejected',
    ]);
  });

  it('fails the score check on a missed positive, a spurious result, or a wrong component attribution', () => {
    const corpus = loadCorpus();
    const determinateCases = corpus.cases.filter(
      (item): item is DeterminateCase => item.determinate,
    );
    const expectedAll = determinateCases.flatMap((item) =>
      item.expected.map(diagnosticFromAnswerKey),
    );
    const actualAll = determinateCases.flatMap(
      (item) => detectCloneComponentSpread(item.base, item.head, item.changedFiles).diagnostics,
    );

    // Missed positive (false negative) drops recall below 1.
    const missedPositive = actualAll.slice(1);
    expect(score(expectedAll, missedPositive)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 2,
      precision: 1,
      recall: 0.5,
    });

    // Spurious duplicate result (false positive) drops precision below 1.
    const spuriousResult = [...actualAll, actualAll[0]!];
    expect(score(expectedAll, spuriousResult)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 2,
      precision: 2 / 3,
      recall: 1,
    });

    // Wrong component identity produces both a false positive and a false negative.
    const wrongComponent = [
      { ...actualAll[0]!, components: ['billing', 'other'] as const },
      actualAll[1]!,
    ];
    expect(score(expectedAll, wrongComponent)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 0.5,
      recall: 0.5,
    });
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareFormatJsPlaceholders,
  type FormatJsArgument,
  type FormatJsDiagnostic,
  type FormatJsMessageObservation,
} from '../src/formatjs-placeholder-parity.js';
import {
  compareIcuArgumentMultiplicity,
  type IcuArgumentMultiplicityDiagnostic,
} from '../src/icu-argument-multiplicity.js';
import {
  compareIcuBranchArguments,
  type IcuBranchArgumentDiagnostic,
} from '../src/icu-branch-arguments.js';

interface CorpusCase {
  id: string;
  description: string;
  determinate: boolean;
  requiresBranchEvidence: boolean;
  expectMessageWideCountsEqual: boolean | null;
  source: FormatJsMessageObservation;
  target: FormatJsMessageObservation;
  expected: {
    branchArgumentsStatus: 'checked' | 'inconclusive';
    branchArguments: IcuBranchArgumentDiagnostic[];
    argumentMultiplicityStatus: 'checked' | 'inconclusive';
    argumentMultiplicity: IcuArgumentMultiplicityDiagnostic[];
    placeholderParity: FormatJsDiagnostic[];
  };
}

interface Corpus {
  version: string;
  corpusId: string;
  targetLocale: string;
  description: string;
  cases: CorpusCase[];
}

interface Score {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number | null;
  recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/translation-formatter-branch-scope-v1/corpus.json',
    import.meta.url,
  ),
);

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.corpusId).toBe('translation-formatter-branch-scope-v1');
  expect(corpus.cases.length).toBeGreaterThan(0);
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus;
}

// Local message-wide aggregate baseline that ignores select branch paths.
function messageWideCounts(args: readonly FormatJsArgument[]): Record<string, number> {
  const counts = new Map<string, number>();
  const walk = (list: readonly FormatJsArgument[]): void => {
    for (const arg of list) {
      const key = `${arg.name}:${arg.kind}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      for (const branch of arg.branches ?? []) walk(branch.arguments);
    }
  };
  walk(args);
  return Object.fromEntries([...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function canonicalize(value: object): string {
  return JSON.stringify(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

// Match complete diagnostics one to one using exact paths and argument identities.
function score<T extends object>(actual: readonly T[], expected: readonly T[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const serialized = canonicalize(diagnostic);
    const index = remaining.findIndex((label) => canonicalize(label) === serialized);
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

describe('translation-formatter branch-scope corpus v1', () => {
  it('compares branch arguments, multiplicity, and placeholder parity on determinate labels', () => {
    const corpus = loadCorpus();
    const actualBranch: IcuBranchArgumentDiagnostic[] = [];
    const expectedBranch: IcuBranchArgumentDiagnostic[] = [];
    const actualMultiplicity: IcuArgumentMultiplicityDiagnostic[] = [];
    const expectedMultiplicity: IcuArgumentMultiplicityDiagnostic[] = [];
    const branchEvidenceOnlyCases: string[] = [];

    for (const item of corpus.cases) {
      const branchResult = compareIcuBranchArguments({ source: item.source, target: item.target });
      const multiplicityResult = compareIcuArgumentMultiplicity({
        source: item.source,
        target: item.target,
      });
      const parityResult = compareFormatJsPlaceholders({
        targetLocale: corpus.targetLocale,
        source: [item.source],
        target: [item.target],
        requiredMessageIds: [item.source.id],
        sourceComplete: true,
        targetComplete: true,
      });

      expect(branchResult.status, `${item.id}: branch status`).toBe(
        item.expected.branchArgumentsStatus,
      );
      expect(multiplicityResult.status, `${item.id}: multiplicity status`).toBe(
        item.expected.argumentMultiplicityStatus,
      );
      expect(score(branchResult.diagnostics, item.expected.branchArguments)).toMatchObject({
        falsePositives: 0,
        misses: 0,
      });
      expect(
        score(multiplicityResult.diagnostics, item.expected.argumentMultiplicity),
      ).toMatchObject({
        falsePositives: 0,
        misses: 0,
      });
      expect(score(parityResult.diagnostics, item.expected.placeholderParity)).toMatchObject({
        falsePositives: 0,
        misses: 0,
      });

      if (item.source.status === 'parsed' && item.target.status === 'parsed') {
        const equalCounts =
          JSON.stringify(messageWideCounts(item.source.arguments ?? [])) ===
          JSON.stringify(messageWideCounts(item.target.arguments ?? []));
        expect(equalCounts, `${item.id}: message-wide counts`).toBe(
          item.expectMessageWideCountsEqual,
        );
        const aggregateClean = equalCounts && parityResult.diagnostics.length === 0;
        const branchDetected =
          branchResult.diagnostics.length > 0 || multiplicityResult.diagnostics.length > 0;
        if (item.requiresBranchEvidence) {
          expect(aggregateClean, `${item.id}: aggregate checks must be clean`).toBe(true);
          expect(branchDetected, `${item.id}: branch evidence must detect defect`).toBe(true);
          branchEvidenceOnlyCases.push(item.id);
        }
      } else {
        expect(item.expectMessageWideCountsEqual, `${item.id}: non-parsed count check`).toBeNull();
      }

      // Score only determinate branch labels.
      if (!item.determinate) continue;
      actualBranch.push(...branchResult.diagnostics);
      expectedBranch.push(...item.expected.branchArguments);
      actualMultiplicity.push(...multiplicityResult.diagnostics);
      expectedMultiplicity.push(...item.expected.argumentMultiplicity);
    }

    const branchScore = score(actualBranch, expectedBranch);
    const multiplicityScore = score(actualMultiplicity, expectedMultiplicity);
    console.info(`branch-arguments (determinate): ${JSON.stringify(branchScore)}`);
    console.info(`argument-multiplicity (determinate): ${JSON.stringify(multiplicityScore)}`);
    console.info(`requires-branch-evidence: ${JSON.stringify(branchEvidenceOnlyCases)}`);

    expect(branchScore).toMatchObject({ precision: 1, recall: 1 });
    expect(branchScore.truePositives).toBeGreaterThan(0);
    expect(multiplicityScore).toMatchObject({ precision: 1, recall: 1 });
    expect(multiplicityScore.truePositives).toBeGreaterThan(0);
    expect(branchEvidenceOnlyCases).toEqual([
      'numeric-date-branch-move',
      'numeric-date-same-name-branch-swap',
      'nested-select-arm-move',
      'balanced-branch-loss-and-duplicate',
    ]);
  });

  it('catches a balanced branch loss with multiplicity even when branch placement is clean', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(
      (candidate) => candidate.id === 'balanced-branch-loss-and-duplicate',
    );
    expect(item).toBeDefined();
    expect(
      compareIcuBranchArguments({ source: item!.source, target: item!.target }).diagnostics,
    ).toEqual([]);
    expect(
      compareFormatJsPlaceholders({
        targetLocale: corpus.targetLocale,
        source: [item!.source],
        target: [item!.target],
        requiredMessageIds: [item!.source.id],
        sourceComplete: true,
        targetComplete: true,
      }).diagnostics,
    ).toEqual([]);
    expect(
      compareIcuArgumentMultiplicity({ source: item!.source, target: item!.target }).diagnostics,
    ).toEqual(item!.expected.argumentMultiplicity);
  });

  it('scores a deliberately wrong label as one false positive and one miss', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find((candidate) => candidate.id === 'numeric-date-branch-move');
    expect(item).toBeDefined();
    const observed = compareIcuBranchArguments({
      source: item!.source,
      target: item!.target,
    }).diagnostics;
    expect(observed).toHaveLength(1);
    const wrongLabel = [{ ...item!.expected.branchArguments[0]!, targetSelector: 'detail' }];
    const wrongScore = score(observed, wrongLabel);
    console.info(`scorer-check (wrong label): ${JSON.stringify(wrongScore)}`);
    expect(wrongScore).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([...observed, ...observed], item!.expected.branchArguments)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('keeps unavailable syntax inconclusive and out of determinate branch scores', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find((candidate) => candidate.id === 'unavailable-syntax');
    expect(item).toBeDefined();
    expect(item!.determinate).toBe(false);
    expect(compareIcuBranchArguments({ source: item!.source, target: item!.target })).toMatchObject(
      { status: 'inconclusive', diagnostics: [{ code: 'syntax-unavailable' }] },
    );
    expect(
      compareIcuArgumentMultiplicity({ source: item!.source, target: item!.target }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'syntax-unavailable' }] });
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  RACEWATCH_SPLIT_CRITICAL_SECTIONS_VERSION,
  compareSplitCriticalSections,
  type SplitCriticalSectionDiagnostic,
  type SplitCriticalSectionRevision,
} from '../src/racewatch-split-critical-sections.js';

type CaseOutcome = 'window' | 'no-window' | 'unknown';

type CorpusCase = {
  id: string;
  outcome: CaseOutcome;
  description: string;
  before: SplitCriticalSectionRevision;
  after: SplitCriticalSectionRevision;
  expectedStatus: 'complete' | 'inconclusive';
  expectedEvidenceLevel: 'model_inferred';
  expectedDiagnostics: SplitCriticalSectionDiagnostic[];
};

type CorpusResult = ReturnType<typeof compareSplitCriticalSections>;

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/split-lock-window-corpus-v1/corpus.json', import.meta.url),
);

const expectedCaseIds = [
  'intervening-concurrent-writer',
  'relocated-source-positions',
  'outside-writer',
  'previously-split-pair',
  'retained-outer-lock',
  'atomic-access-inconclusive',
  'ambiguous-ordering-inconclusive',
];

const diagnosticKey = (diagnostic: SplitCriticalSectionDiagnostic): string => {
  if (diagnostic.code === 'inconclusive') return JSON.stringify({ code: 'inconclusive' });
  return JSON.stringify({
    code: diagnostic.code,
    pairId: diagnostic.pairId,
    stateId: diagnostic.stateId,
    lockId: diagnostic.lockId,
    checkOperationId: diagnostic.checkOperationId,
    updateOperationId: diagnostic.updateOperationId,
    writerOperationId: diagnostic.writerOperationId,
    check: diagnostic.check,
    update: diagnostic.update,
    writer: diagnostic.writer,
    evidenceLevel: diagnostic.evidenceLevel,
  });
};

function scoreDiagnostics(
  expected: readonly SplitCriticalSectionDiagnostic[],
  actual: readonly SplitCriticalSectionDiagnostic[],
) {
  const unmatched = expected.map(diagnosticKey);
  let truePositives = 0;
  for (const diagnostic of actual) {
    const key = diagnosticKey(diagnostic);
    const index = unmatched.indexOf(key);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives += 1;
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

function assertCaseResult(item: CorpusCase, result: CorpusResult) {
  expect(result.validatorVersion, `${item.id}: validator version`).toBe(
    RACEWATCH_SPLIT_CRITICAL_SECTIONS_VERSION,
  );
  expect(result.evidenceLevel, `${item.id}: evidence level`).toBe(item.expectedEvidenceLevel);
  expect(result.status, `${item.id}: status`).toBe(item.expectedStatus);
  expect(result.diagnostics, `${item.id}: exact diagnostics and attribution`).toEqual(
    item.expectedDiagnostics,
  );
}

function evaluateCorpus(
  cases: readonly CorpusCase[],
  run: (item: CorpusCase) => CorpusResult = (item) =>
    compareSplitCriticalSections({ before: item.before, after: item.after }),
) {
  const determinateExpected: SplitCriticalSectionDiagnostic[] = [];
  const determinateActual: SplitCriticalSectionDiagnostic[] = [];
  const unknownCaseIds: string[] = [];

  for (const item of cases) {
    const result = run(item);
    assertCaseResult(item, result);
    if (item.outcome === 'unknown') {
      unknownCaseIds.push(item.id);
      continue;
    }
    determinateExpected.push(...item.expectedDiagnostics);
    determinateActual.push(...result.diagnostics);
  }

  return {
    metrics: scoreDiagnostics(determinateExpected, determinateActual),
    unknownCaseIds,
  };
}

function loadCorpus(): { version: number; cases: CorpusCase[] } {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: CorpusCase[];
  };
}

describe('split-lock window evaluation corpus v1', () => {
  it('matches independent labels, preserves identities across moves, and separates unknowns', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const { metrics, unknownCaseIds } = evaluateCorpus(corpus.cases);
    console.info('Split-lock window corpus v1 scores', {
      ...metrics,
      unknownCases: unknownCaseIds.length,
      unknownCaseIds,
    });

    expect(metrics).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCaseIds.sort()).toEqual(
      ['ambiguous-ordering-inconclusive', 'atomic-access-inconclusive'].sort(),
    );
  });

  it('fails on a missed positive or a spurious split-lock-window result', () => {
    const corpus = loadCorpus();
    const positiveCase = corpus.cases.find(({ id }) => id === 'intervening-concurrent-writer');
    const negativeCase = corpus.cases.find(({ id }) => id === 'outside-writer');
    if (!positiveCase || !negativeCase) throw new Error('expected corpus cases missing');

    const missedPositiveRun = (item: CorpusCase): CorpusResult => {
      const result = compareSplitCriticalSections({ before: item.before, after: item.after });
      if (item.id === positiveCase.id) {
        return { ...result, diagnostics: [] };
      }
      return result;
    };
    expect(() => evaluateCorpus(corpus.cases, missedPositiveRun)).toThrow();

    const spuriousResult: SplitCriticalSectionDiagnostic = {
      code: 'split-lock-window',
      pairId: 'pair-quota-consume',
      stateId: 'state-quota',
      lockId: 'lock-quota',
      checkOperationId: 'op-check-quota',
      updateOperationId: 'op-update-quota',
      writerOperationId: 'op-writer-reset',
      check: { file: 'src/quota.ts', line: 22 },
      update: { file: 'src/quota.ts', line: 34 },
      writer: { file: 'src/quota.ts', line: 70 },
      evidenceLevel: 'model_inferred',
    };
    const spuriousRun = (item: CorpusCase): CorpusResult => {
      const result = compareSplitCriticalSections({ before: item.before, after: item.after });
      if (item.id === negativeCase.id) {
        return { ...result, diagnostics: [spuriousResult] };
      }
      return result;
    };
    expect(() => evaluateCorpus(corpus.cases, spuriousRun)).toThrow();

    const determinateExpected = corpus.cases
      .filter(({ outcome }) => outcome !== 'unknown')
      .flatMap(({ expectedDiagnostics }) => expectedDiagnostics);

    expect(
      scoreDiagnostics(
        determinateExpected,
        determinateExpected.filter(({ code }) => code === 'split-lock-window').slice(1),
      ),
    ).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
      precision: 1,
      recall: 0.5,
    });

    expect(scoreDiagnostics(determinateExpected, [...determinateExpected, spuriousResult])).toEqual(
      {
        truePositives: 2,
        falsePositives: 1,
        falseNegatives: 0,
        precision: 2 / 3,
        recall: 1,
      },
    );
  });
});

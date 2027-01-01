import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessVeleroRestoreHookBudgets,
  type VeleroRestoreHookBudgetInput,
  type VeleroRestoreHookBudgetAssessment,
} from '../src/velero-restore-hook-budget.js';

type Finding = {
  workload: string;
  hook: string;
  timeoutMs: number;
  remainingBeforeHookMs: number;
  file: string;
  line: number;
  excessMs: number;
};
type Case = {
  id: string;
  status: 'complete' | 'inconclusive';
  input: VeleroRestoreHookBudgetInput;
  expectedStatus: VeleroRestoreHookBudgetAssessment['status'];
  expectedFinding?: Finding;
  expectedUncertainty?: string[];
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/restore-hook-deadline-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'exact-deadline-fit',
  'later-group-first-overrun',
  'same-hook-independent-clean-workload',
  'zero-duration-hooks',
  'missing-timeout-remains-uncertain',
  'parallel-group-remains-uncertain',
  'unresolved-workload-remains-uncertain',
  'unsafe-cumulative-total-remains-uncertain',
];

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function assess(item: Case): VeleroRestoreHookBudgetAssessment {
  return assessVeleroRestoreHookBudgets(item.input).assessments[0]!;
}

function findingKey(finding: Finding): string {
  return JSON.stringify([
    finding.workload,
    finding.hook,
    finding.timeoutMs,
    finding.remainingBeforeHookMs,
    finding.file,
    finding.line,
    finding.excessMs,
  ]);
}

function score(actual: readonly Finding[], expected: readonly Finding[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const finding of actual) {
    const index = remaining.findIndex((label) => findingKey(label) === findingKey(finding));
    if (index !== -1) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
  };
}

function detectedFinding(result: VeleroRestoreHookBudgetAssessment): Finding[] {
  if (result.status !== 'possible-overrun' || !result.firstExceedingHook) return [];
  const hook = result.firstExceedingHook;
  return [
    {
      workload: `${result.kind}/${result.namespace ?? ''}/${result.name}`,
      hook: hook.name,
      timeoutMs: hook.timeoutMs,
      remainingBeforeHookMs: hook.remainingBeforeHookMs,
      file: hook.source.file,
      line: hook.source.line,
      excessMs: result.excessMs!,
    },
  ];
}

describe('Velero restore hook deadline corpus v1', () => {
  it('replays the versioned labels and scores only complete workloads', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let inconclusiveCases = 0;
    let cleanCases = 0;

    for (const item of corpus.cases) {
      const result = assess(item);
      expect(result.status, item.id).toBe(item.expectedStatus);
      expect(result.observedRestoreFailure, item.id).toBe(false);
      expect(result.evidenceLevel, item.id).toBe('static_tool');
      if (item.expectedUncertainty) {
        expect(result.uncertaintyReasons, item.id).toEqual(item.expectedUncertainty);
      }
      if (item.status === 'inconclusive') {
        expect(detectedFinding(result), item.id).toEqual([]);
        inconclusiveCases += 1;
        continue;
      }

      const expected = item.expectedFinding ? [item.expectedFinding] : [];
      const measured = score(detectedFinding(result), expected);
      truePositives += measured.truePositives;
      falsePositives += measured.falsePositives;
      falseNegatives += measured.falseNegatives;
      if (expected.length === 0) cleanCases += 1;
      if (item.expectedFinding) {
        expect(detectedFinding(result), item.id).toEqual([item.expectedFinding]);
      }
    }

    const precisionDenominator = truePositives + falsePositives;
    const recallDenominator = truePositives + falseNegatives;
    const precision = truePositives / precisionDenominator;
    const recall = truePositives / recallDenominator;
    console.info('restore hook deadline corpus scores', {
      truePositives,
      falsePositives,
      falseNegatives,
      precision: `${truePositives}/${precisionDenominator}`,
      recall: `${truePositives}/${recallDenominator}`,
      inconclusiveCases,
      cleanCases,
    });
    expect({ truePositives, falsePositives, falseNegatives }).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
    });
    expect({ precisionDenominator, recallDenominator, precision, recall }).toEqual({
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });
    expect({ inconclusiveCases, cleanCases }).toEqual({ inconclusiveCases: 4, cleanCases: 3 });
  });

  it('scores a later namesake substituted for the first exceeding declaration as a false positive and miss', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'later-group-first-overrun')!;
    const expected = [item.expectedFinding!];
    const substituted = [{ ...item.expectedFinding!, line: 31 }];
    expect(score(substituted, expected)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });
});

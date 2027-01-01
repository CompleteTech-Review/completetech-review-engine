import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareRetryAttemptTimeoutGrowth,
  type RetryAttemptTimeoutGrowth,
  type RetryAttemptTimeoutGrowthInput,
} from '../src/retry-attempt-timeout-growth.js';

type Label = Pick<
  RetryAttemptTimeoutGrowth,
  'status' | 'policyId' | 'operationId' | 'source' | 'beforeTimeoutMs' | 'afterTimeoutMs'
>;
interface CorpusCase extends RetryAttemptTimeoutGrowthInput {
  id: string;
  expected: Label[];
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/attempt-timeout-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'shared-policy-growth-by-operation-and-moved-source',
  'explicit-null-removes-finite-bound',
  'unit-equivalence-shorter-and-mixed-inventory',
  'omitted-and-unsafe-timeout-evidence',
];

function sameDiagnostic(left: RetryAttemptTimeoutGrowth, right: Label): boolean {
  return (
    left.status === right.status &&
    left.policyId === right.policyId &&
    left.operationId === right.operationId &&
    left.source.repository === right.source.repository &&
    left.source.revision === right.source.revision &&
    left.source.path === right.source.path &&
    left.source.line === right.source.line &&
    left.beforeTimeoutMs === right.beforeTimeoutMs &&
    left.afterTimeoutMs === right.afterTimeoutMs
  );
}

function score(expected: readonly Label[], actual: readonly RetryAttemptTimeoutGrowth[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameDiagnostic(observation, label));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('retry attempt timeout corpus v1', () => {
  it('replays hand-labeled policy-operation changes with exact source and duration evidence', () => {
    const expected: Label[] = [];
    const actual: RetryAttemptTimeoutGrowth[] = [];

    for (const item of loadCorpus().cases) {
      const result = compareRetryAttemptTimeoutGrowth(item);
      expect(result.version).toBe('1.0.0');
      expect(result.evidenceLevel).toBe('static_tool');
      const caseScore = score(item.expected, result.diagnostics);
      expect(caseScore.falsePositives, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing diagnostics`).toBe(0);
      expected.push(...item.expected);
      actual.push(...result.diagnostics);
    }

    const measured = score(expected, actual);
    console.info('retry attempt timeout corpus labels', measured);
    expect(measured).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects an independently wrong operation label in one-to-one scoring', () => {
    const item = loadCorpus().cases.find(
      ({ id }) => id === 'shared-policy-growth-by-operation-and-moved-source',
    )!;
    const actual = compareRetryAttemptTimeoutGrowth(item).diagnostics;
    const wrongLabel = [{ ...item.expected[0]!, operationId: 'wrong-operation' }];
    expect(score(wrongLabel, actual)).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});

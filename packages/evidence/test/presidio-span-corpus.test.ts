import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PRESIDIO_OUTPUT_SUMMARY_VERSION,
  summarizePresidioOutput,
  type PresidioEntitySpanCount,
  type PresidioOutputSummary,
  type PresidioOutputSummaryInput,
} from '../src/presidio-output-summary.js';

type EvaluationKind = 'determinate' | 'unknown' | 'rejected';

interface BaseCorpusCase {
  readonly id: string;
  readonly description: string;
  readonly evaluationKind: EvaluationKind;
  readonly input: unknown;
  readonly forbiddenSubstrings: readonly string[];
}

interface SummaryCorpusCase extends BaseCorpusCase {
  readonly evaluationKind: 'determinate' | 'unknown';
  readonly expected: PresidioOutputSummary;
}

interface RejectedCorpusCase extends BaseCorpusCase {
  readonly evaluationKind: 'rejected';
  readonly expectedError: string;
}

type CorpusCase = SummaryCorpusCase | RejectedCorpusCase;

interface Corpus {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly summaryVersion: string;
  readonly cases: readonly CorpusCase[];
}

interface MultiplicityScore {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/presidio-span-corpus-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'duplicate-nested-overlapping-multi-entity',
  'clean-completed-analysis',
  'boundary-utf16-code-unit',
  'boundary-unicode-code-point',
  'boundary-utf8-byte',
  'absent-analysis',
  'incomplete-analysis',
  'rejected-stale-revision',
  'rejected-mismatched-output-id',
  'rejected-invalid-offset-negative-start',
  'rejected-invalid-offset-zero-width',
  'rejected-invalid-offset-reversed',
  'rejected-invalid-offset-beyond-length',
] as const;

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('presidio-span-corpus-v1');
  expect(corpus.summaryVersion).toBe(PRESIDIO_OUTPUT_SUMMARY_VERSION);
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function toMultiplicityMap(
  entries: readonly { readonly caseId: string; readonly entity: string; readonly count: number }[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.caseId, entry.entity]);
    counts.set(key, (counts.get(key) ?? 0) + entry.count);
  }
  return counts;
}

function scoreMultiplicities(
  expected: readonly { readonly caseId: string; readonly entity: string; readonly count: number }[],
  actual: readonly { readonly caseId: string; readonly entity: string; readonly count: number }[],
): MultiplicityScore {
  const expectedMap = toMultiplicityMap(expected);
  const actualMap = toMultiplicityMap(actual);
  const keys = new Set([...expectedMap.keys(), ...actualMap.keys()]);

  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;

  for (const key of keys) {
    const exp = expectedMap.get(key) ?? 0;
    const act = actualMap.get(key) ?? 0;
    truePositives += Math.min(exp, act);
    if (act > exp) falsePositives += act - exp;
    if (exp > act) falseNegatives += exp - act;
  }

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

function flattenCounts(caseId: string, counts: readonly PresidioEntitySpanCount[]) {
  return counts.map((entry) => ({ caseId, entity: entry.entity, count: entry.count }));
}

function runSummary(input: unknown): PresidioOutputSummary {
  return summarizePresidioOutput(input as PresidioOutputSummaryInput);
}

describe('Presidio span summary corpus v1', () => {
  it('replays determinate cases with exact results, evidence attribution and no ignored text leakage', () => {
    const corpus = loadCorpus();
    const determinate = corpus.cases.filter(
      (item): item is SummaryCorpusCase => item.evaluationKind === 'determinate',
    );
    expect(determinate.map((item) => item.id).sort()).toEqual(
      [
        'boundary-unicode-code-point',
        'boundary-utf16-code-unit',
        'boundary-utf8-byte',
        'clean-completed-analysis',
        'duplicate-nested-overlapping-multi-entity',
      ].sort(),
    );

    const expectedMultiplicities: Array<{ caseId: string; entity: string; count: number }> = [];
    const actualMultiplicities: Array<{ caseId: string; entity: string; count: number }> = [];

    for (const item of determinate) {
      const result = runSummary(item.input);
      expect(result, `${item.id}: exact summary`).toEqual(item.expected);
      expect(result.evidenceLevel, `${item.id}: evidenceLevel`).toBe('model_inferred');
      expect(result.evidence, `${item.id}: evidence attribution`).toEqual({
        source: 'model',
        tier: 0,
      });

      const serialized = JSON.stringify(result);
      for (const forbidden of item.forbiddenSubstrings) {
        expect(serialized, `${item.id}: must not leak ignored text`).not.toContain(forbidden);
      }

      expectedMultiplicities.push(...flattenCounts(item.id, item.expected.entityCounts));
      actualMultiplicities.push(...flattenCounts(item.id, result.entityCounts));
    }

    const metrics = scoreMultiplicities(expectedMultiplicities, actualMultiplicities);
    console.info('presidio-span-corpus-v1 determinate', metrics);
    expect(metrics).toEqual({
      truePositives: 15,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 15,
      recallDenominator: 15,
      precision: 1,
      recall: 1,
    });
  });

  it('reports absent and incomplete analyses separately from determinate scoring', () => {
    const corpus = loadCorpus();
    const unknowns = corpus.cases.filter(
      (item): item is SummaryCorpusCase => item.evaluationKind === 'unknown',
    );
    expect(unknowns.map((item) => item.id).sort()).toEqual([
      'absent-analysis',
      'incomplete-analysis',
    ]);

    const unknownStates: Record<string, string> = {};
    for (const item of unknowns) {
      const result = runSummary(item.input);
      expect(result, `${item.id}: exact unknown summary`).toEqual(item.expected);
      expect(result.evidenceLevel, `${item.id}: evidenceLevel`).toBe('model_inferred');
      expect(result.evidence, `${item.id}: evidence attribution`).toEqual({
        source: 'model',
        tier: 0,
      });
      unknownStates[item.id] = result.analysisState;
    }

    console.info('presidio-span-corpus-v1 unknown', unknownStates);
    expect(unknownStates).toEqual({
      'absent-analysis': 'missing',
      'incomplete-analysis': 'incomplete',
    });

    const clean = corpus.cases.find(
      (item): item is SummaryCorpusCase => item.id === 'clean-completed-analysis',
    )!;
    const cleanResult = runSummary(clean.input);
    expect(cleanResult.analysisState).toBe('completed');
    expect(cleanResult.entityCounts).toEqual([]);
    expect(scoreMultiplicities([], flattenCounts(clean.id, cleanResult.entityCounts))).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 0,
      recallDenominator: 0,
      precision: null,
      recall: null,
    });
  });

  it('rejects stale revisions, mismatched output IDs and invalid offsets without echoing input values', () => {
    const corpus = loadCorpus();
    const rejected = corpus.cases.filter(
      (item): item is RejectedCorpusCase => item.evaluationKind === 'rejected',
    );
    expect(rejected.map((item) => item.id).sort()).toEqual(
      [
        'rejected-invalid-offset-beyond-length',
        'rejected-invalid-offset-negative-start',
        'rejected-invalid-offset-reversed',
        'rejected-invalid-offset-zero-width',
        'rejected-mismatched-output-id',
        'rejected-stale-revision',
      ].sort(),
    );

    for (const item of rejected) {
      const snapshot = structuredClone(item.input);
      try {
        runSummary(item.input);
        expect.fail(`${item.id}: expected rejection`);
      } catch (error) {
        expect(error, `${item.id}: error instance`).toBeInstanceOf(Error);
        const message = (error as Error).message;
        expect(message, `${item.id}: fixed error message`).toBe(item.expectedError);
        for (const forbidden of item.forbiddenSubstrings) {
          expect(message, `${item.id}: error must not echo input`).not.toContain(forbidden);
        }
      }
      expect(item.input, `${item.id}: input not mutated`).toEqual(snapshot);
    }
  });

  it('fails scoring on a missed positive or a spurious entity result', () => {
    const corpus = loadCorpus();
    const target = corpus.cases.find(
      (item): item is SummaryCorpusCase => item.id === 'duplicate-nested-overlapping-multi-entity',
    )!;
    const expected = flattenCounts(target.id, target.expected.entityCounts);
    const actual = flattenCounts(target.id, runSummary(target.input).entityCounts);

    const missedPositive = actual.map((entry) =>
      entry.entity === 'SYN_ENTITY_B' ? { ...entry, count: entry.count - 1 } : entry,
    );
    const missedScore = scoreMultiplicities(expected, missedPositive);
    expect(missedScore).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 1,
      precisionDenominator: 5,
      recallDenominator: 6,
      precision: 1,
      recall: 5 / 6,
    });
    expect(() => {
      expect(missedScore.falseNegatives).toBe(0);
    }).toThrow();

    const spuriousResult = [...actual, { caseId: target.id, entity: 'SYN_SPURIOUS', count: 1 }];
    const spuriousScore = scoreMultiplicities(expected, spuriousResult);
    expect(spuriousScore).toEqual({
      truePositives: 6,
      falsePositives: 1,
      falseNegatives: 0,
      precisionDenominator: 7,
      recallDenominator: 6,
      precision: 6 / 7,
      recall: 1,
    });
    expect(() => {
      expect(spuriousScore.falsePositives).toBe(0);
    }).toThrow();
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkNestedRetryAmplification,
  NESTED_RETRY_AMPLIFICATION_VERSION,
  type NestedRetryAmplificationInput,
  type NestedRetryAmplificationResult,
  type NestedRetryDiagnosticCode,
  type NestedRetryStatus,
} from '../src/nested-retry-amplification.js';
import type { RetrySource } from '../src/retry-policy-validation.js';

interface CorpusCase {
  readonly id: string;
  readonly category: string;
  readonly input: NestedRetryAmplificationInput;
}

interface ExpectedDiagnostic {
  readonly code: NestedRetryDiagnosticCode;
  readonly layerIndex?: number;
  readonly maxPossibleAttempts?: string;
  readonly totalAttemptBudget?: string;
  readonly sources: readonly RetrySource[];
}

interface ExpectedLabel {
  readonly id: string;
  readonly scored: boolean;
  readonly status: NestedRetryStatus;
  readonly totalAttemptBudget: string;
  readonly maxPossibleAttempts: string | null;
  readonly firstExceedingLayerIndex: number | null;
  readonly diagnostics: readonly ExpectedDiagnostic[];
}

interface PredictionObservation {
  readonly id: string;
  readonly status: NestedRetryStatus;
  readonly totalAttemptBudget: string;
  readonly maxPossibleAttempts: string | null;
  readonly firstExceedingLayerIndex: number | null;
  readonly diagnostics: readonly ExpectedDiagnostic[];
}

interface ScoreReport {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly trueNegatives: number;
  readonly unscoredCases: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/retry-chain-corpus-v1/corpus.json', import.meta.url),
);
const expectedPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/retry-chain-corpus-v1/expected.json', import.meta.url),
);

function assertUniqueExactCaseIds(
  corpusIds: readonly string[],
  expectedIds: readonly string[],
): void {
  const seenCorpus = new Set<string>();
  for (const id of corpusIds) {
    if (seenCorpus.has(id)) throw new Error(`repeated corpus case id: ${id}`);
    seenCorpus.add(id);
  }

  const seenExpected = new Set<string>();
  for (const id of expectedIds) {
    if (seenExpected.has(id)) throw new Error(`repeated expected case id: ${id}`);
    seenExpected.add(id);
  }

  for (const id of expectedIds) {
    if (!seenCorpus.has(id)) throw new Error(`missing corpus case id: ${id}`);
  }
  for (const id of corpusIds) {
    if (!seenExpected.has(id)) throw new Error(`missing expected case id: ${id}`);
  }
}

function projectDiagnostic(
  diagnostic: NestedRetryAmplificationResult['diagnostics'][number],
): ExpectedDiagnostic {
  return {
    code: diagnostic.code,
    ...(diagnostic.layerIndex !== undefined ? { layerIndex: diagnostic.layerIndex } : {}),
    ...(diagnostic.maxPossibleAttempts !== undefined
      ? { maxPossibleAttempts: diagnostic.maxPossibleAttempts }
      : {}),
    ...(diagnostic.totalAttemptBudget !== undefined
      ? { totalAttemptBudget: diagnostic.totalAttemptBudget }
      : {}),
    sources: diagnostic.sources.map((source) => ({
      repository: source.repository,
      revision: source.revision,
      path: source.path,
      line: source.line,
    })),
  };
}

function toObservation(id: string, result: NestedRetryAmplificationResult): PredictionObservation {
  return {
    id,
    status: result.status,
    totalAttemptBudget: result.totalAttemptBudget,
    maxPossibleAttempts: result.maxPossibleAttempts,
    firstExceedingLayerIndex: result.firstExceedingLayerIndex,
    diagnostics: result.diagnostics.map(projectDiagnostic),
  };
}

function exactKey(entry: {
  readonly id: string;
  readonly status: NestedRetryStatus;
  readonly totalAttemptBudget: string;
  readonly maxPossibleAttempts: string | null;
  readonly firstExceedingLayerIndex: number | null;
  readonly diagnostics: readonly ExpectedDiagnostic[];
}): string {
  return JSON.stringify({
    id: entry.id,
    status: entry.status,
    totalAttemptBudget: entry.totalAttemptBudget,
    maxPossibleAttempts: entry.maxPossibleAttempts,
    firstExceedingLayerIndex: entry.firstExceedingLayerIndex,
    diagnostics: entry.diagnostics.map((d) => ({
      code: d.code,
      layerIndex: d.layerIndex ?? null,
      maxPossibleAttempts: d.maxPossibleAttempts ?? null,
      totalAttemptBudget: d.totalAttemptBudget ?? null,
      sources: d.sources.map((s) => [s.repository, s.revision, s.path, s.line]),
    })),
  });
}

function scorePredictions(
  labels: readonly ExpectedLabel[],
  observations: readonly PredictionObservation[],
): ScoreReport {
  const unscoredIds = new Set(labels.filter((label) => !label.scored).map((label) => label.id));
  const expectedPositives = new Set(
    labels.filter((label) => label.scored && label.status === 'potential-excess').map(exactKey),
  );
  const expectedNegatives = new Set(
    labels.filter((label) => label.scored && label.status === 'within-budget').map(exactKey),
  );

  const matchedPositives = new Set<string>();
  const matchedNegatives = new Set<string>();
  let truePositives = 0;
  let falsePositives = 0;
  let trueNegatives = 0;
  let unscoredCases = 0;

  for (const obs of observations) {
    if (unscoredIds.has(obs.id)) {
      unscoredCases++;
      continue;
    }

    const key = exactKey(obs);
    if (expectedPositives.has(key) && !matchedPositives.has(key)) {
      matchedPositives.add(key);
      truePositives++;
    } else if (expectedNegatives.has(key) && !matchedNegatives.has(key)) {
      matchedNegatives.add(key);
      trueNegatives++;
    } else {
      falsePositives++;
    }
  }

  const falseNegatives = expectedPositives.size - matchedPositives.size;
  const precisionDenom = truePositives + falsePositives;
  const recallDenom = truePositives + falseNegatives;

  return {
    truePositives,
    falsePositives,
    falseNegatives,
    trueNegatives,
    unscoredCases,
    precision: precisionDenom ? truePositives / precisionDenom : null,
    recall: recallDenom ? truePositives / recallDenom : null,
  };
}

describe('ResilienceGuard retry-chain corpus v1', () => {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: CorpusCase[];
  };
  const expectedDoc = JSON.parse(readFileSync(expectedPath, 'utf8')) as {
    version: number;
    labels: ExpectedLabel[];
  };

  it('validates case IDs and scores every versioned fixture without timed execution', () => {
    expect(corpus.version).toBe(1);
    expect(expectedDoc.version).toBe(1);

    assertUniqueExactCaseIds(
      corpus.cases.map((item) => item.id),
      expectedDoc.labels.map((label) => label.id),
    );

    const labelsById = new Map(expectedDoc.labels.map((label) => [label.id, label]));
    const observations: PredictionObservation[] = [];

    for (const item of corpus.cases) {
      const label = labelsById.get(item.id)!;
      const result = checkNestedRetryAmplification(item.input);

      expect(result.evidenceLevel, item.id).toBe('static_tool');
      expect(result.checkerVersion, item.id).toBe(NESTED_RETRY_AMPLIFICATION_VERSION);
      expect(result.status, item.id).toBe(label.status);
      expect(result.totalAttemptBudget, item.id).toBe(label.totalAttemptBudget);
      expect(result.maxPossibleAttempts, item.id).toBe(label.maxPossibleAttempts);
      expect(result.firstExceedingLayerIndex, item.id).toBe(label.firstExceedingLayerIndex);

      if (label.status === 'potential-excess') {
        expect(result.diagnostics.length, item.id).toBeGreaterThan(0);
        for (const diagnostic of result.diagnostics) {
          expect(diagnostic.evidenceLevel, item.id).toBe('static_tool');
          expect(diagnostic.checkerVersion, item.id).toBe(NESTED_RETRY_AMPLIFICATION_VERSION);
          expect(diagnostic.message, item.id).toMatch(/\bmay\b/i);
          expect(diagnostic.message, item.id).not.toMatch(/\b(occurred|happened)\b/i);
        }
      }

      if (label.status === 'indeterminate') {
        expect(label.scored, `${item.id}: indeterminate must stay unscored`).toBe(false);
        expect(result.maxPossibleAttempts, item.id).toBeNull();
        expect(result.firstExceedingLayerIndex, item.id).toBeNull();
      }

      const observation = toObservation(item.id, result);
      expect(observation.diagnostics, item.id).toEqual(label.diagnostics);
      observations.push(observation);
    }

    const report = scorePredictions(expectedDoc.labels, observations);
    console.info('ResilienceGuard retry-chain corpus v1 scores', report);
    expect(report).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      trueNegatives: 4,
      unscoredCases: 2,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects missing and repeated case IDs', () => {
    const ids = expectedDoc.labels.map((label) => label.id);
    expect(() => assertUniqueExactCaseIds(ids.slice(1), ids)).toThrow(/missing corpus case id/);
    expect(() => assertUniqueExactCaseIds(ids, ids.slice(1))).toThrow(/missing expected case id/);
    expect(() => assertUniqueExactCaseIds([ids[0]!, ...ids], ids)).toThrow(
      /repeated corpus case id/,
    );
    expect(() => assertUniqueExactCaseIds(ids, [ids[0]!, ...ids])).toThrow(
      /repeated expected case id/,
    );
  });

  it('detects a wrong label and counts exact matches once each', () => {
    const observations = corpus.cases.map((item) =>
      toObservation(item.id, checkNestedRetryAmplification(item.input)),
    );

    const wrongLabel = observations.map((obs) =>
      obs.id === 'seeded-three-layer-excess' ? { ...obs, firstExceedingLayerIndex: 2 } : obs,
    );
    expect(scorePredictions(expectedDoc.labels, wrongLabel)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
      trueNegatives: 4,
      unscoredCases: 2,
      precision: 2 / 3,
      recall: 2 / 3,
    });

    const duplicatedPositive = [...observations, observations[0]!];
    expect(scorePredictions(expectedDoc.labels, duplicatedPositive)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 0,
      trueNegatives: 4,
      unscoredCases: 2,
      precision: 0.75,
      recall: 1,
    });
  });
});

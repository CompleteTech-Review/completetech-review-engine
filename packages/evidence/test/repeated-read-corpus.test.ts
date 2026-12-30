import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_ROW_LIMITS_VERSION,
  compareLoopQueryRowLimits,
  type LoopQueryRowLimitSnapshot,
} from '../src/loop-query-row-limits.js';

type RegressionCode = 'row-limit-removed' | 'row-limit-increased';

interface ExpectedDiagnosticLabel {
  readonly code: RegressionCode;
  readonly functionIdentity: string;
  readonly siteIdentity: string;
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly before: LoopQueryRowLimitSnapshot;
  readonly after: LoopQueryRowLimitSnapshot;
}

interface CorpusFile {
  readonly version: number;
  readonly corpusId: string;
  readonly cases: readonly CorpusCase[];
}

interface CaseLabel {
  readonly caseId: string;
  readonly status: 'complete' | 'inconclusive';
  readonly expectedDiagnostics: readonly ExpectedDiagnosticLabel[];
}

interface LabelsFile {
  readonly version: number;
  readonly corpusId: string;
  readonly labels: readonly CaseLabel[];
}

interface ComputedCaseResult {
  readonly caseId: string;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ExpectedDiagnosticLabel[];
}

interface ScoreSummary {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly scoreableCases: number;
  readonly unscoredCases: number;
  readonly byCode: Readonly<
    Record<
      RegressionCode,
      { readonly truePositives: number; readonly falsePositives: number; readonly misses: number }
    >
  >;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/repeated-read-corpus-v1/corpus.json', import.meta.url),
);
const labelsPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/repeated-read-corpus-v1/labels.json', import.meta.url),
);

const labelKey = (caseId: string, item: ExpectedDiagnosticLabel): string =>
  JSON.stringify([caseId, item.code, item.functionIdentity, item.siteIdentity]);

function indexByUniqueCaseId<T>(
  items: readonly T[],
  getId: (item: T) => string,
  kind: string,
): Map<string, T> {
  const byId = new Map<string, T>();
  for (const item of items) {
    const id = getId(item);
    if (!id || id.trim() !== id) {
      throw new Error(`missing or invalid ${kind} case ID`);
    }
    if (byId.has(id)) {
      throw new Error(`duplicate ${kind} case ID: ${id}`);
    }
    byId.set(id, item);
  }
  return byId;
}

function scoreCorpus(
  labels: readonly CaseLabel[],
  results: readonly ComputedCaseResult[],
): ScoreSummary {
  const labelsById = indexByUniqueCaseId(labels, (item) => item.caseId, 'label');
  const resultsById = indexByUniqueCaseId(results, (item) => item.caseId, 'result');

  for (const id of labelsById.keys()) {
    if (!resultsById.has(id)) {
      throw new Error(`missing result for case ID: ${id}`);
    }
  }
  for (const id of resultsById.keys()) {
    if (!labelsById.has(id)) {
      throw new Error(`missing label for case ID: ${id}`);
    }
  }

  let truePositives = 0;
  let falsePositives = 0;
  let misses = 0;
  let scoreableCases = 0;
  let unscoredCases = 0;
  const byCode = {
    'row-limit-removed': { truePositives: 0, falsePositives: 0, misses: 0 },
    'row-limit-increased': { truePositives: 0, falsePositives: 0, misses: 0 },
  };

  for (const [caseId, expected] of labelsById.entries()) {
    const actual = resultsById.get(caseId)!;
    if (expected.status === 'inconclusive' || actual.status === 'inconclusive') {
      unscoredCases += 1;
      continue;
    }

    scoreableCases += 1;
    const unmatched = new Map<string, ExpectedDiagnosticLabel[]>();
    for (const item of expected.expectedDiagnostics) {
      const key = labelKey(caseId, item);
      const list = unmatched.get(key) ?? [];
      list.push(item);
      unmatched.set(key, list);
    }

    for (const observation of actual.diagnostics) {
      const key = labelKey(caseId, observation);
      const remaining = unmatched.get(key);
      if (remaining && remaining.length > 0) {
        remaining.pop();
        truePositives += 1;
        byCode[observation.code].truePositives += 1;
      } else {
        falsePositives += 1;
        byCode[observation.code].falsePositives += 1;
      }
    }

    for (const remaining of unmatched.values()) {
      for (const missed of remaining) {
        misses += 1;
        byCode[missed.code].misses += 1;
      }
    }
  }

  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
    scoreableCases,
    unscoredCases,
    byCode,
  };
}

function loadCorpus(): { corpus: CorpusFile; labels: LabelsFile } {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFile;
  const labels = JSON.parse(readFileSync(labelsPath, 'utf8')) as LabelsFile;
  return { corpus, labels };
}

function replayCorpus(corpus: CorpusFile): ComputedCaseResult[] {
  const results: ComputedCaseResult[] = [];
  for (const item of corpus.cases) {
    const compared = compareLoopQueryRowLimits({
      before: item.before,
      after: item.after,
    });
    expect(compared.validatorVersion, item.id).toBe(LOOP_QUERY_ROW_LIMITS_VERSION);
    expect(compared.evidenceLevel, item.id).toBe('model_inferred');

    const serialized = JSON.stringify(compared).toLowerCase();
    expect(serialized, `${item.id}: must not claim measured latency`).not.toMatch(
      /latency|duration|milliseconds|\bp95\b|\bp99\b|measured/,
    );

    if (compared.status === 'inconclusive') {
      expect(compared.diagnostics, item.id).toEqual([{ code: 'inconclusive' }]);
      results.push({ caseId: item.id, status: 'inconclusive', diagnostics: [] });
      continue;
    }

    const diagnostics: ExpectedDiagnosticLabel[] = [];
    for (const diagnostic of compared.diagnostics) {
      if (diagnostic.code === 'inconclusive') {
        throw new Error(`unexpected inconclusive diagnostic in complete case ${item.id}`);
      }
      expect(diagnostic.evidenceLevel, item.id).toBe('model_inferred');
      diagnostics.push({
        code: diagnostic.code,
        functionIdentity: diagnostic.functionIdentity,
        siteIdentity: diagnostic.siteIdentity,
      });
    }
    results.push({ caseId: item.id, status: 'complete', diagnostics });
  }
  return results;
}

describe('repeated-read corpus v1', () => {
  it('replays every versioned fixture and scores exact matches once each', () => {
    const { corpus, labels } = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(labels.version).toBe(1);
    expect(corpus.corpusId).toBe('repeated-read-corpus-v1');
    expect(labels.corpusId).toBe('repeated-read-corpus-v1');

    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'cap-increased-reused-site-name',
        'corrected-revision-clean',
        'decreased-limit-clean',
        'incomplete-after-inconclusive',
        'incomplete-before-inconclusive',
        'independent-clean-changes',
        'limit-removed-reused-site-name',
        'moved-read-limit-removed',
        'no-longer-repeated-clean',
      ].sort(),
    );

    const results = replayCorpus(corpus);
    const labelById = indexByUniqueCaseId(labels.labels, (item) => item.caseId, 'label');
    for (const result of results) {
      const expected = labelById.get(result.caseId);
      expect(expected, result.caseId).toBeDefined();
      expect(result.status, result.caseId).toBe(expected!.status);
    }

    const summary = scoreCorpus(labels.labels, results);
    console.info('Repeated-read corpus exact scores', summary);
    expect(summary).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      scoreableCases: 7,
      unscoredCases: 2,
      byCode: {
        'row-limit-removed': { truePositives: 2, falsePositives: 0, misses: 0 },
        'row-limit-increased': { truePositives: 1, falsePositives: 0, misses: 0 },
      },
    });
  });

  it('rejects missing and repeated case IDs', () => {
    const { corpus, labels } = loadCorpus();
    const results = replayCorpus(corpus);

    expect(() => scoreCorpus(labels.labels, results.slice(1))).toThrow(/missing result/);
    expect(() => scoreCorpus(labels.labels.slice(1), results)).toThrow(/missing label/);
    expect(() => scoreCorpus(labels.labels, [...results, results[0]!])).toThrow(/duplicate result/);
    expect(() => scoreCorpus([...labels.labels, labels.labels[0]!], results)).toThrow(
      /duplicate label/,
    );
  });

  it('detects wrong labels and counts exact matches once each', () => {
    const { corpus, labels } = loadCorpus();
    const results = replayCorpus(corpus);

    const wrongSiteIdentity = results.map((item) =>
      item.caseId === 'limit-removed-reused-site-name'
        ? {
            ...item,
            diagnostics: item.diagnostics.map((d) => ({ ...d, functionIdentity: 'fn-invoices' })),
          }
        : item,
    );
    expect(scoreCorpus(labels.labels, wrongSiteIdentity)).toMatchObject({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
      byCode: {
        'row-limit-removed': { truePositives: 1, falsePositives: 1, misses: 1 },
        'row-limit-increased': { truePositives: 1, falsePositives: 0, misses: 0 },
      },
    });

    const duplicatedDiagnostic = results.map((item) =>
      item.caseId === 'cap-increased-reused-site-name'
        ? {
            ...item,
            diagnostics: [...item.diagnostics, ...item.diagnostics],
          }
        : item,
    );
    expect(scoreCorpus(labels.labels, duplicatedDiagnostic)).toMatchObject({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 3 / 4,
      recall: 1,
      byCode: {
        'row-limit-removed': { truePositives: 2, falsePositives: 0, misses: 0 },
        'row-limit-increased': { truePositives: 1, falsePositives: 1, misses: 0 },
      },
    });
  });
});

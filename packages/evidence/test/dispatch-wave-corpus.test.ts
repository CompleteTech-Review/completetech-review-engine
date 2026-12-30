import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_SERIALIZATION_VERSION,
  compareLoopQuerySerialization,
  type LoopQuerySerializationDiagnostic,
  type LoopQuerySerializationInput,
} from '../src/loop-query-serialization.js';

type CorpusCase = {
  id: string;
  category: 'determinate' | 'unknown';
  rationale: string;
  input: LoopQuerySerializationInput;
  expectedStatus: 'complete' | 'inconclusive';
  expectedDiagnostics: LoopQuerySerializationDiagnostic[];
};

type CorpusFile = {
  version: number;
  description: string;
  cases: CorpusCase[];
};

type LabelledDiagnostic = {
  caseId: string;
  diagnostic: LoopQuerySerializationDiagnostic;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/dispatch-wave-corpus-v1/corpus.json', import.meta.url),
);

function loadCorpus(): CorpusFile {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFile;
}

function diagnosticKey(entry: LabelledDiagnostic): string {
  const { caseId, diagnostic } = entry;
  if (diagnostic.code === 'inconclusive') {
    return JSON.stringify([caseId, diagnostic.code]);
  }
  return JSON.stringify([
    caseId,
    diagnostic.code,
    diagnostic.functionIdentity,
    diagnostic.siteIdentity,
    diagnostic.functionName,
    diagnostic.before.file,
    diagnostic.before.line,
    diagnostic.before.concurrencyLimit,
    diagnostic.before.dispatchWaves,
    diagnostic.after.file,
    diagnostic.after.line,
    diagnostic.after.concurrencyLimit,
    diagnostic.after.dispatchWaves,
    diagnostic.evidenceLevel,
  ]);
}

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(observation);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function assertPerfectScore(expected: readonly string[], actual: readonly string[]) {
  const metrics = score(expected, actual);
  expect(metrics).toEqual({
    truePositives: expected.length,
    falsePositives: 0,
    misses: 0,
    precision: 1,
    recall: 1,
  });
  return metrics;
}

describe('dispatch wave corpus v1', () => {
  it('replays hand-labeled synthetic cases with exact attribution and separate unknown counts', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'complete-serialization',
        'lower-ceiling-unchanged-waves',
        'moved-code-same-identity',
        'one-item-boundary-adds-wave',
        'same-name-distinct-identities',
        'single-dispatch-control',
        'unknown-after-limit',
        'unknown-before-limit',
      ].sort(),
    );

    const expectedDeterminate: string[] = [];
    const actualDeterminate: string[] = [];
    const unknownCases: string[] = [];

    for (const item of corpus.cases) {
      const result = compareLoopQuerySerialization(item.input);
      expect(result.validatorVersion, item.id).toBe(LOOP_QUERY_SERIALIZATION_VERSION);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      expect(result.status, item.id).toBe(item.expectedStatus);
      expect(result.diagnostics, item.id).toEqual(item.expectedDiagnostics);

      if (item.category === 'unknown') {
        expect(result.status, item.id).toBe('inconclusive');
        unknownCases.push(item.id);
        continue;
      }

      expect(result.status, item.id).toBe('complete');
      expectedDeterminate.push(
        ...item.expectedDiagnostics.map((diagnostic) =>
          diagnosticKey({ caseId: item.id, diagnostic }),
        ),
      );
      actualDeterminate.push(
        ...result.diagnostics.map((diagnostic) => diagnosticKey({ caseId: item.id, diagnostic })),
      );
    }

    const metrics = assertPerfectScore(expectedDeterminate, actualDeterminate);
    console.info('Dispatch wave corpus exact-label scores', {
      ...metrics,
      unknownCases: unknownCases.length,
      unknownCaseIds: unknownCases,
    });
    expect(metrics).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCases.sort()).toEqual(['unknown-after-limit', 'unknown-before-limit']);
  });

  it('fails scoring when a positive diagnostic is missed or a spurious diagnostic is emitted', () => {
    const corpus = loadCorpus();
    const expectedDeterminate = corpus.cases
      .filter((item) => item.category === 'determinate')
      .flatMap((item) =>
        item.expectedDiagnostics.map((diagnostic) =>
          diagnosticKey({ caseId: item.id, diagnostic }),
        ),
      );

    const missedPositive = expectedDeterminate.slice(1);
    expect(score(expectedDeterminate, missedPositive)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });
    expect(() => assertPerfectScore(expectedDeterminate, missedPositive)).toThrow();

    const spuriousResult = [
      ...expectedDeterminate,
      diagnosticKey({
        caseId: 'same-name-distinct-identities',
        diagnostic: {
          code: 'dispatch-waves-increased',
          functionIdentity: 'fn-profile-beta',
          siteIdentity: 'site-load-records',
          functionName: 'loadRecords',
          before: { file: 'src/alpha/profile.ts', line: 10, concurrencyLimit: 3, dispatchWaves: 2 },
          after: { file: 'src/beta/profile.ts', line: 15, concurrencyLimit: 1, dispatchWaves: 6 },
          evidenceLevel: 'model_inferred',
        },
      }),
    ];
    expect(score(expectedDeterminate, spuriousResult)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 0.75,
      recall: 1,
    });
    expect(() => assertPerfectScore(expectedDeterminate, spuriousResult)).toThrow();
  });
});

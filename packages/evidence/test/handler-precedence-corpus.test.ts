import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareRetryErrorHandlerShadowing,
  RETRY_ERROR_HANDLER_SHADOWING_VERSION,
  type RetryErrorHandlerShadowingDiagnostic,
} from '../src/retry-error-handler-shadowing.js';

type CompareInput = Parameters<typeof compareRetryErrorHandlerShadowing>[0];
type DiagnosticCode = RetryErrorHandlerShadowingDiagnostic['code'];

interface CorpusCase {
  id: string;
  kind: 'defect' | 'clean' | 'repair';
  description: string;
  input: CompareInput;
  expected: RetryErrorHandlerShadowingDiagnostic[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/handler-precedence-corpus-v1/corpus.json', import.meta.url),
);

const expectedIds = [
  'broad-ahead-of-narrow',
  'joint-consumers-full-shadow',
  'partially-shadowed-handler',
  'unchanged-overlap',
  'default-moved-earlier',
  'repaired-ordering',
  'replacement-retaining-retry-outcome',
  'multi-operation-isolation',
];

const scoredCodes: readonly Exclude<DiagnosticCode, 'inconclusive'>[] = [
  'handler-partially-shadowed',
  'handler-fully-shadowed',
  'effective-handler-changed',
  'effective-outcome-changed',
];

const diagnosticKey = (item: RetryErrorHandlerShadowingDiagnostic) =>
  JSON.stringify({
    code: item.code,
    operationId: item.operationId,
    handlerId: item.handlerId ?? null,
    errorCode: item.errorCode ?? null,
    consumedBy: item.consumedBy ? [...item.consumedBy] : null,
    sources: item.sources.map(({ repository, revision, path, line }) => ({
      repository,
      revision,
      path,
      line,
    })),
    evidenceLevel: item.evidenceLevel,
  });

function score(
  expected: readonly RetryErrorHandlerShadowingDiagnostic[],
  actual: readonly RetryErrorHandlerShadowingDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => diagnosticKey(label) === diagnosticKey(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus() {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    corpusId: string;
    cases: CorpusCase[];
  };
}

function reverseOperations(input: CompareInput): CompareInput {
  return {
    before: {
      ...input.before,
      operations: [...input.before.operations].reverse(),
    },
    after: {
      ...input.after,
      operations: [...input.after.operations].reverse(),
    },
  };
}

describe('handler precedence corpus v1 (retry-error-handler-shadowing)', () => {
  it('scores partial shadowing, full shadowing, effective handler, and effective outcome separately', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('handler-precedence-corpus-v1');
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const allExpected: RetryErrorHandlerShadowingDiagnostic[] = [];
    const allActual: RetryErrorHandlerShadowingDiagnostic[] = [];

    for (const item of corpus.cases) {
      const snapshot = structuredClone(item.input);
      const result = compareRetryErrorHandlerShadowing(item.input);

      expect(item.input, `${item.id}: input not mutated`).toEqual(snapshot);
      expect(result.validatorVersion, `${item.id}: validator version`).toBe(
        RETRY_ERROR_HANDLER_SHADOWING_VERSION,
      );
      expect(result.evidenceLevel, `${item.id}: evidence level`).toBe('static_tool');

      const caseScore = score(item.expected, result.diagnostics);
      expect(caseScore.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing diagnostics`).toBe(0);

      allExpected.push(...item.expected);
      allActual.push(...result.diagnostics);
    }

    const byCode = Object.fromEntries(
      scoredCodes.map((code) => [
        code,
        score(
          allExpected.filter((item) => item.code === code),
          allActual.filter((item) => item.code === code),
        ),
      ]),
    );

    expect(byCode).toEqual({
      'handler-partially-shadowed': {
        truePositives: 2,
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      },
      'handler-fully-shadowed': {
        truePositives: 4,
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      },
      'effective-handler-changed': {
        truePositives: 5,
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      },
      'effective-outcome-changed': {
        truePositives: 4,
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      },
    });

    expect(score(allExpected, allActual)).toEqual({
      truePositives: 15,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('prevents a handler replacement retaining the retry outcome from earning credit for an outcome change', () => {
    const corpus = loadCorpus();
    const replacementCase = corpus.cases.find(
      (item) => item.id === 'replacement-retaining-retry-outcome',
    )!;
    const result = compareRetryErrorHandlerShadowing(replacementCase.input);

    expect(result.diagnostics.map((item) => item.code)).toEqual(['effective-handler-changed']);
    expect(score(replacementCase.expected, result.diagnostics)).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const misclassifiedOutcomeChange: RetryErrorHandlerShadowingDiagnostic = {
      ...result.diagnostics[0]!,
      code: 'effective-outcome-changed',
    };
    expect(score(replacementCase.expected, [misclassifiedOutcomeChange])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('keeps independent per-operation tables stable when operations are reordered', () => {
    const corpus = loadCorpus();
    const multiOpCase = corpus.cases.find((item) => item.id === 'multi-operation-isolation')!;
    const baseline = compareRetryErrorHandlerShadowing(multiOpCase.input);
    const reordered = compareRetryErrorHandlerShadowing(reverseOperations(multiOpCase.input));

    expect(reordered.diagnostics).toEqual(baseline.diagnostics);
    expect(new Set(baseline.diagnostics.map((item) => item.operationId))).toEqual(
      new Set(['orders.read']),
    );
    expect(score(multiOpCase.expected, reordered.diagnostics)).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });
});

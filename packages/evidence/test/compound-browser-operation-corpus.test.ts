import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkBrowserCompoundFeatureSupport,
  BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION,
  type BrowserCompoundFeatureSupportInput,
  type BrowserCompoundFeatureSupportResult,
  type BrowserCompoundTargetResult,
} from '../src/browser-compound-feature-support.js';
import { BROWSER_SUPPORT_CHECK_VERSION } from '../src/browser-support-check.js';

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  input: BrowserCompoundFeatureSupportInput;
  expected: Array<{ operationId: string; result: BrowserCompoundTargetResult }>;
  expectedUnknownCount: number;
};

type ScoredResult = { operationId: string; result: BrowserCompoundTargetResult };
type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/compound-browser-operation-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function identity(item: ScoredResult): string {
  const { result } = item;
  return JSON.stringify([
    item.operationId,
    result.target?.browser ?? null,
    result.target?.version ?? null,
    result.status,
    result.blockingPrerequisites.map((prerequisite) => [
      prerequisite.feature,
      prerequisite.source.repository,
      prerequisite.source.revision,
      prerequisite.source.path,
      prerequisite.source.line,
      prerequisite.target?.browser ?? null,
      prerequisite.target?.version ?? null,
      prerequisite.status,
      prerequisite.reason,
      [...prerequisite.flags],
      prerequisite.tableRevision,
    ]),
  ]);
}

function determined(items: readonly ScoredResult[]): ScoredResult[] {
  return items.filter((item) => item.result.status !== 'unknown');
}

function scoreOneToOne(expected: readonly ScoredResult[], actual: readonly ScoredResult[]): Score {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identity(item));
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function replay(input: BrowserCompoundFeatureSupportInput): ScoredResult[] {
  const result: BrowserCompoundFeatureSupportResult = checkBrowserCompoundFeatureSupport(input);
  return result.operations.flatMap((operation) =>
    operation.targets.map((targetResult) => ({ operationId: operation.id, result: targetResult })),
  );
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('compound-browser-operation-corpus-v1');
  expect(corpus.checkerVersion).toBe(BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION);
  expect(corpus.scope).toMatch(/synthetic/i);
  expect(corpus.scope).toMatch(/no network/i);
  expect(new Set(corpus.input.operations.map(({ id }) => id)).size).toBe(
    corpus.input.operations.length,
  );
  return corpus;
}

describe('compound browser operation corpus v1', () => {
  it('replays independent complete labels, scores determinate results, and reports unknowns separately', () => {
    const corpus = loadCorpus();
    const actual = replay(corpus.input);
    const expectedDeterminate = determined(corpus.expected);
    const actualDeterminate = determined(actual);

    const result = checkBrowserCompoundFeatureSupport(corpus.input);
    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: corpus.input.table?.revision ?? null,
      evidenceLevel: 'static_tool',
    });
    expect(scoreOneToOne(expectedDeterminate, actualDeterminate)).toEqual({
      truePositives: expectedDeterminate.length,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(actual.filter((item) => item.result.status === 'unknown')).toHaveLength(
      corpus.expectedUnknownCount,
    );
    expect(determined(actual)).toEqual(corpus.expected);
  });

  it('keeps results stable when an agreeing support row is duplicated', () => {
    const corpus = loadCorpus();
    const original = replay(corpus.input);
    const duplicatedInput: BrowserCompoundFeatureSupportInput = {
      ...corpus.input,
      table: {
        ...corpus.input.table!,
        entries: [...corpus.input.table!.entries, corpus.input.table!.entries[0]!],
      },
    };
    expect(replay(duplicatedInput)).toEqual(original);
  });

  it('keeps conflicts unknown and empty requirements unknown', () => {
    const corpus = loadCorpus();
    const mixed = replay(corpus.input).find(
      ({ operationId, result }) =>
        operationId === 'combined-workflow' && result.target?.browser === 'southstar',
    );
    expect(mixed?.result).toMatchObject({
      status: 'incompatible',
      blockingPrerequisites: [
        { feature: 'api.alpha', status: 'unsupported' },
        { feature: 'api.beta', status: 'partial' },
      ],
    });
    const conflict = replay(corpus.input).find(
      ({ operationId, result }) =>
        operationId === 'conflict-check' && result.target?.browser === 'southstar',
    );
    expect(conflict?.result).toMatchObject({
      status: 'unknown',
      blockingPrerequisites: [{ feature: 'api.gamma', reason: 'conflicting-entries' }],
    });
    const empty = replay(corpus.input).filter(({ operationId }) => operationId === 'empty');
    expect(empty.length).toBe(corpus.input.targets.length);
    expect(empty.every(({ result }) => result.status === 'unknown')).toBe(true);
  });

  it('detects a corrupted complete label as one miss and one extra', () => {
    const corpus = loadCorpus();
    const actual = determined(replay(corpus.input));
    const expected = determined(corpus.expected);
    const corrupted = expected.map((item, index) =>
      index === 0
        ? {
            ...item,
            result: {
              ...item.result,
              target: { browser: 'forged', version: '999' },
            },
          }
        : item,
    );
    expect(scoreOneToOne(corrupted, actual)).toMatchObject({
      truePositives: expected.length - 1,
      falsePositives: 1,
      falseNegatives: 1,
    });
    expect(scoreOneToOne(corrupted, actual).precision).toBeLessThan(1);
    expect(scoreOneToOne(corrupted, actual).recall).toBeLessThan(1);
  });
});

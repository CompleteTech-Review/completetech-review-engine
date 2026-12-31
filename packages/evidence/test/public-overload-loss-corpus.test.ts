import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareReleaseOverloadLoss,
  RELEASE_OVERLOAD_LOSS_VERSION,
  type ReleaseOverloadLossDiagnostic,
  type ReleaseOverloadInventory,
} from '../src/release-overload-loss.js';

type LossLabel = Extract<ReleaseOverloadLossDiagnostic, { code: 'overload-lost' }>;
type CorpusCase = {
  id: string;
  description: string;
  base: ReleaseOverloadInventory;
  head: ReleaseOverloadInventory;
  expected: LossLabel[];
};
type UnresolvedCase = {
  id: string;
  base: ReleaseOverloadInventory;
  head: ReleaseOverloadInventory;
  expectedCodes: string[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
  unresolvedCases: UnresolvedCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/public-overload-loss-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const CASE_IDS = [
  'retained-function-loses-overload-keeps-implementation',
  'constructor-loses-several-overloads',
  'declarations-reordered-without-loss',
  'corrected-version-preserves-overloads',
  'same-signature-identity-is-attributed-by-subpath',
];

function labelIdentity(label: LossLabel): string {
  return JSON.stringify([
    label.code,
    label.packageName,
    label.subpath,
    label.exportedName,
    label.callableKind,
    label.lostSignatureIdentity,
    label.alternativesRemain,
    label.evidenceLevel,
  ]);
}

function observedLosses(result: ReturnType<typeof compareReleaseOverloadLoss>): LossLabel[] {
  return result.diagnostics
    .filter((item): item is LossLabel => item.code === 'overload-lost')
    .map((item) => ({ ...item }));
}

function scoreOneToOne(expected: readonly LossLabel[], actual: readonly LossLabel[]) {
  const remaining = expected.map(labelIdentity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(labelIdentity(item));
    if (index === -1) continue;
    truePositives += 1;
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
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('ReleaseGuard public overload loss corpus v1', () => {
  it('scores full public callable identities and lost signatures one to one', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('public-overload-loss-corpus-v1');
    expect(corpus.agentId).toBe('releaseguard');
    expect(corpus.checkerVersion).toBe(RELEASE_OVERLOAD_LOSS_VERSION);
    expect(corpus.scope).toMatch(/no compilation.*package execution/i);
    expect(corpus.cases.map(({ id }) => id)).toEqual(CASE_IDS);

    const expectedAll: LossLabel[] = [];
    const actualAll: LossLabel[] = [];
    for (const item of corpus.cases) {
      const result = compareReleaseOverloadLoss({ base: item.base, head: item.head });
      expect(result.status, item.id).toBe('complete');
      const actual = observedLosses(result);
      expect(scoreOneToOne(item.expected, actual), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: item.expected.length,
        recallDenominator: item.expected.length,
        precision: item.expected.length ? 1 : null,
        recall: item.expected.length ? 1 : null,
      });
      expectedAll.push(...item.expected);
      actualAll.push(...actual);
    }

    expect(scoreOneToOne(expectedAll, actualAll)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a wrong signature identity even when the expected and observed counts match', () => {
    const item = corpus.cases.find(
      ({ id }) => id === 'retained-function-loses-overload-keeps-implementation',
    );
    expect(item).toBeDefined();
    const actual = observedLosses(
      compareReleaseOverloadLoss({ base: item!.base, head: item!.head }),
    );
    const wrongExpectation = item!.expected.map((label) => ({
      ...label,
      lostSignatureIdentity: 'path-options',
    }));
    expect(wrongExpectation).toHaveLength(actual.length);
    expect(scoreOneToOne(wrongExpectation, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('keeps incomplete and ambiguous observations unresolved and out of scoring', () => {
    expect(corpus.unresolvedCases.map(({ id }) => id)).toEqual([
      'incomplete-inventory',
      'ambiguous-extraction',
    ]);
    for (const item of corpus.unresolvedCases) {
      const result = compareReleaseOverloadLoss({ base: item.base, head: item.head });
      expect(result.status, item.id).toBe('inconclusive');
      expect(result.diagnostics.map(({ code }) => code)).toEqual(item.expectedCodes);
      expect(observedLosses(result), item.id).toEqual([]);
    }
  });

  it('keeps identical signature identities independent across subpaths', () => {
    const item = corpus.cases.find(
      ({ id }) => id === 'same-signature-identity-is-attributed-by-subpath',
    );
    expect(item).toBeDefined();
    expect(
      observedLosses(compareReleaseOverloadLoss({ base: item!.base, head: item!.head })),
    ).toEqual(item!.expected);
  });
});

import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { BROWSER_FEATURE_FALLBACKS_VERSION } from '../src/browser-feature-fallbacks.js';
import { BROWSER_SUPPORT_CHECK_VERSION } from '../src/browser-support-check.js';
import {
  assessBrowserTargetIntersection,
  BROWSER_TARGET_INTERSECTION_VERSION,
  type BrowserTargetIntersectionInput,
  type BrowserTargetIntersectionResult,
} from '../src/browser-target-intersection.js';

type Label = Pick<BrowserTargetIntersectionResult, 'flowId' | 'target' | 'status'> & {
  blockingUsageIndices: number[];
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  input: BrowserTargetIntersectionInput;
  cases: {
    id: string;
    expectedTableRevision: string;
    tableRevisionMatches: boolean;
    expected: Label[];
  }[];
};

const fixture = new URL(
  '../../../fixtures/evaluation/browser-flow-intersection-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as Corpus;
const runs = corpus.cases.map((entry) => ({
  ...entry,
  assessment: assessBrowserTargetIntersection({
    ...corpus.input,
    expectedTableRevision: entry.expectedTableRevision,
  }),
}));

const matching = runs.find(({ id }) => id === 'matching-pin')!.assessment;
const expected = runs.flatMap(({ id, expected }) =>
  expected.map((label) => ({ caseId: id, ...label })),
);
const actual = runs.flatMap(({ id, assessment }) =>
  assessment.results.map(({ flowId, target, status, blockingUsages }) => ({
    caseId: id,
    flowId,
    target,
    status,
    blockingUsageIndices: blockingUsages.map(({ usageIndex }) => usageIndex),
  })),
);

type Outcome = Label & { caseId: string };

function determinate(item: Outcome) {
  return item.status !== 'unresolved';
}

function score(labels: Outcome[], predictions: Outcome[]) {
  const remaining = [...labels];
  for (const prediction of predictions) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, prediction));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = labels.length - remaining.length;
  return {
    truePositives,
    falsePositives: predictions.length - truePositives,
    falseNegatives: remaining.length,
    precisionDenominator: predictions.length,
    recallDenominator: labels.length,
    precision: predictions.length ? truePositives / predictions.length : null,
    recall: labels.length ? truePositives / labels.length : null,
  };
}

describe('PlatformScout browser flow intersection corpus v1', () => {
  it('pins both replays and labels every flow on both exact versions once', () => {
    expect(corpus).toMatchObject({
      schemaVersion: 1,
      corpusId: 'browser-flow-intersection-corpus-v1',
      agentId: 'platformscout',
      checkerVersion: BROWSER_TARGET_INTERSECTION_VERSION,
    });
    expect(corpus.input.targets).toEqual([
      { browser: 'northstar', version: '1' },
      { browser: 'northstar', version: '1.0' },
    ]);
    expect(corpus.input.flows.map(({ id }) => id)).toEqual([
      'split-usages',
      'split-fallback',
      'alternate-fallback',
      'missing-row',
      'partial-support',
    ]);
    expect(
      runs.map(({ id, expectedTableRevision, tableRevisionMatches }) => [
        id,
        expectedTableRevision,
        tableRevisionMatches,
      ]),
    ).toEqual([
      ['matching-pin', 'synthetic-flow-v1', true],
      ['mismatched-pin', 'synthetic-flow-v2', false],
    ]);
    const pairs = corpus.input.flows.flatMap(({ id }) =>
      corpus.input.targets.map((target) => ({ flowId: id, target })),
    );
    for (const run of runs) {
      expect(run.assessment.provenance).toEqual({
        validatorVersion: corpus.checkerVersion,
        fallbackCheckVersion: BROWSER_FEATURE_FALLBACKS_VERSION,
        checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
        tableRevision: 'synthetic-flow-v1',
        tableRevisionMatches: run.tableRevisionMatches,
        evidenceLevel: 'static_tool',
      });
      expect(run.expected.map(({ flowId, target }) => ({ flowId, target }))).toEqual(pairs);
    }
  });

  it('matches exact blockers even for unresolved outcomes and scores determinate labels separately', () => {
    expect(actual).toEqual(expected);
    expect(actual.filter(({ status }) => status === 'incompatible')).toHaveLength(5);
    expect(actual.filter(({ status }) => status === 'supported')).toHaveLength(3);
    expect(actual.filter(({ status }) => status === 'unresolved')).toHaveLength(12);
    expect(score(expected.filter(determinate), actual.filter(determinate))).toEqual({
      truePositives: 8,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 8,
      recallDenominator: 8,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps complementary fallback prerequisites on separate targets', () => {
    const bridge = matching.results.filter(({ flowId }) => flowId === 'split-fallback');
    expect(
      bridge.map(({ target, blockingUsages }) => {
        const path = blockingUsages[0]!.fallbackPaths[0]!;
        expect(path).toMatchObject({ id: 'bridge', target, status: 'incompatible' });
        return path.diagnostics.map(({ feature, status }) => [feature, status]);
      }),
    ).toEqual([
      [
        ['api.read', 'supported'],
        ['api.write', 'unsupported'],
      ],
      [
        ['api.read', 'unsupported'],
        ['api.write', 'supported'],
      ],
    ]);
  });

  it('distinguishes missing evidence from partial fallback support', () => {
    const unresolved = matching.results.filter(({ status }) => status === 'unresolved');
    expect(unresolved).toMatchObject([
      { flowId: 'missing-row', blockingUsages: [{ primary: [{ reason: 'missing-entry' }] }] },
      {
        flowId: 'partial-support',
        blockingUsages: [
          {
            primary: [{ status: 'unsupported' }],
            fallbackPaths: [
              {
                status: 'unresolved',
                diagnostics: [{ status: 'supported' }, { reason: 'table-partial' }],
              },
            ],
          },
        ],
      },
    ]);
  });

  it('loses two matches when outcomes trade versions without changing status counts', () => {
    const predictions = actual.filter(determinate);
    const pair = predictions.filter(({ flowId }) => flowId === 'alternate-fallback');
    expect(pair.map(({ target, status }) => [target?.version, status])).toEqual([
      ['1', 'incompatible'],
      ['1.0', 'supported'],
    ]);
    const swapped = predictions.map((item) => {
      if (item.flowId !== 'alternate-fallback') return item;
      const other = item === pair[0] ? pair[1]! : pair[0]!;
      return { ...item, status: other.status, blockingUsageIndices: other.blockingUsageIndices };
    });
    expect(swapped.map(({ status }) => status).sort()).toEqual(
      predictions.map(({ status }) => status).sort(),
    );
    expect(score(expected.filter(determinate), swapped)).toEqual({
      truePositives: 6,
      falsePositives: 2,
      falseNegatives: 2,
      precisionDenominator: 8,
      recallDenominator: 8,
      precision: 6 / 8,
      recall: 6 / 8,
    });
  });

  it('charges a wrong blocker and consumes each matching label only once', () => {
    const split = actual.filter((item) => determinate(item) && item.flowId === 'split-usages');
    const labels = expected.filter((item) => determinate(item) && item.flowId === 'split-usages');
    const wrong = { ...split[0]!, blockingUsageIndices: split[1]!.blockingUsageIndices };
    expect(score(labels, [wrong, split[1]!, split[1]!])).toEqual({
      truePositives: 1,
      falsePositives: 2,
      falseNegatives: 1,
      precisionDenominator: 3,
      recallDenominator: 2,
      precision: 1 / 3,
      recall: 1 / 2,
    });
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessBrowserFeatureJointSupport,
  BROWSER_FEATURE_JOINT_SUPPORT_VERSION,
  type BrowserFeatureJointSupportInput,
  type BrowserFeatureJointSupportReason,
  type BrowserFeatureJointSupportStatus,
} from '../src/browser-feature-joint-support.js';
import { BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION } from '../src/browser-compound-feature-support.js';
import { BROWSER_SUPPORT_CHECK_VERSION } from '../src/browser-support-check.js';

const sourceA = { repository: 'repo', revision: 'abc', path: 'src/a.ts', line: 10 };
const sourceB = { repository: 'repo', revision: 'abc', path: 'src/b.ts', line: 22 };
const targets = [
  { browser: 'alpha', version: '1' },
  { browser: 'beta', version: '2' },
];
const entry = (
  feature: string,
  target: (typeof targets)[number],
  support: 'supported' | 'unsupported' | 'partial' | 'unknown',
  flags?: string[],
) => ({ feature, ...target, support, ...(flags ? { flags } : {}) });

const pairAB = {
  id: 'pair-ab',
  first: { feature: 'api.a', source: sourceA },
  second: { feature: 'api.b', source: sourceB },
};

const run = (value: unknown) => assessBrowserFeatureJointSupport(value as never);

type FixtureCase = {
  id: string;
  input: BrowserFeatureJointSupportInput;
  expected: {
    pairId: string;
    status: BrowserFeatureJointSupportStatus;
    reason: BrowserFeatureJointSupportReason;
    beforeJointWitnessCount: number;
    afterSharedTargetCount: number;
    preventingByTarget: Array<{ browser: string; version: string; features: string[] }>;
  };
};

type FixtureCorpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: FixtureCase[];
};

const fixturePath = fileURLToPath(
  new URL('../../../fixtures/evaluation/browser-feature-joint-support-v1.json', import.meta.url),
);

function loadFixture(): FixtureCorpus {
  const corpus = JSON.parse(readFileSync(fixturePath, 'utf8')) as FixtureCorpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('browser-feature-joint-support-v1');
  expect(corpus.checkerVersion).toBe(BROWSER_FEATURE_JOINT_SUPPORT_VERSION);
  expect(corpus.scope).toMatch(/synthetic/i);
  expect(corpus.scope).toMatch(/no network/i);
  return corpus;
}

describe('browser feature joint support', () => {
  it('scores all local fixture cases with exact status, reason, witnesses, and blocking features', () => {
    const corpus = loadFixture();
    let passed = 0;
    for (const testCase of corpus.cases) {
      const result = assessBrowserFeatureJointSupport(testCase.input);
      expect(result.provenance).toEqual({
        validatorVersion: BROWSER_FEATURE_JOINT_SUPPORT_VERSION,
        compoundCheckVersion: BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION,
        checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
        beforeTableRevision: testCase.input.beforeTable?.revision ?? null,
        afterTableRevision: testCase.input.afterTable?.revision ?? null,
        beforeTableRevisionMatches: true,
        afterTableRevisionMatches: true,
        evidenceLevel: 'static_tool',
      });
      const pair = result.pairs[0]!;
      expect(pair.id, testCase.id).toBe(testCase.expected.pairId);
      expect(pair.status, testCase.id).toBe(testCase.expected.status);
      expect(pair.reason, testCase.id).toBe(testCase.expected.reason);
      expect(pair.beforeJointWitnesses, testCase.id).toHaveLength(
        testCase.expected.beforeJointWitnessCount,
      );
      expect(pair.afterSharedTargets, testCase.id).toHaveLength(
        testCase.expected.afterSharedTargetCount,
      );
      expect(
        pair.targets.map((item) => ({
          browser: item.target?.browser,
          version: item.target?.version,
          features: item.preventingFeatures.map((p) => p.feature),
        })),
        testCase.id,
      ).toEqual(testCase.expected.preventingByTarget);
      passed += 1;
    }
    expect(passed).toBe(corpus.cases.length);
  });

  it('preserves source attribution and produces canonical preventing order for reversed pairs', () => {
    const beforeTable = {
      revision: 'before-1',
      entries: [
        entry('api.a', targets[0]!, 'supported'),
        entry('api.b', targets[0]!, 'supported'),
        entry('api.a', targets[1]!, 'supported'),
        entry('api.b', targets[1]!, 'supported'),
      ],
    };
    const afterTable = {
      revision: 'after-1',
      entries: [
        entry('api.a', targets[0]!, 'supported'),
        entry('api.b', targets[0]!, 'unsupported'),
        entry('api.a', targets[1]!, 'unsupported'),
        entry('api.b', targets[1]!, 'supported'),
      ],
    };

    const forward = assessBrowserFeatureJointSupport({
      pairs: [pairAB],
      targets,
      beforeTable,
      afterTable,
    });
    const reversed = assessBrowserFeatureJointSupport({
      pairs: [{ id: 'pair-ba', first: pairAB.second, second: pairAB.first }],
      targets,
      beforeTable,
      afterTable,
    });

    expect(forward.pairs[0]!.status).toBe('disjoint-support-regression');
    expect(reversed.pairs[0]!.status).toBe('disjoint-support-regression');
    expect(reversed.pairs[0]!.targets).toEqual(forward.pairs[0]!.targets);
    expect(forward.pairs[0]!.targets[0]!.preventingFeatures[0]).toMatchObject({
      feature: 'api.b',
      source: sourceB,
      target: targets[0],
      status: 'unsupported',
      reason: 'table-unsupported',
      tableRevision: 'after-1',
    });
    expect(forward.pairs[0]!.targets[1]!.preventingFeatures[0]).toMatchObject({
      feature: 'api.a',
      source: sourceA,
      target: targets[1],
      status: 'unsupported',
      reason: 'table-unsupported',
      tableRevision: 'after-1',
    });
  });

  it('requires a confirmed joint witness before and treats ambiguous before data conservatively', () => {
    const disjointBefore = run({
      pairs: [pairAB],
      targets,
      beforeTable: {
        revision: 'b1',
        entries: [
          entry('api.a', targets[0]!, 'supported'),
          entry('api.b', targets[0]!, 'unsupported'),
          entry('api.a', targets[1]!, 'unsupported'),
          entry('api.b', targets[1]!, 'supported'),
        ],
      },
      afterTable: {
        revision: 'a1',
        entries: [
          entry('api.a', targets[0]!, 'supported'),
          entry('api.b', targets[0]!, 'unsupported'),
          entry('api.a', targets[1]!, 'unsupported'),
          entry('api.b', targets[1]!, 'supported'),
        ],
      },
    });
    expect(disjointBefore.pairs[0]).toMatchObject({
      status: 'no-joint-witness-before',
      reason: 'no-confirmed-witness-before',
    });

    const flaggedBefore = run({
      pairs: [pairAB],
      targets,
      beforeTable: {
        revision: 'b2',
        entries: [
          entry('api.a', targets[0]!, 'supported', ['experimental']),
          entry('api.b', targets[0]!, 'supported'),
          entry('api.a', targets[1]!, 'unsupported'),
          entry('api.b', targets[1]!, 'unsupported'),
        ],
      },
      afterTable: {
        revision: 'a2',
        entries: [
          entry('api.a', targets[0]!, 'supported'),
          entry('api.b', targets[0]!, 'unsupported'),
          entry('api.a', targets[1]!, 'unsupported'),
          entry('api.b', targets[1]!, 'supported'),
        ],
      },
    });
    expect(flaggedBefore.pairs[0]).toMatchObject({
      status: 'indeterminate',
      reason: 'ambiguous-before-support',
    });
  });

  it('treats missing, partial, flagged, and conflicting support after conservatively', () => {
    const beforeTable = {
      revision: 'b-ok',
      entries: [
        entry('api.a', targets[0]!, 'supported'),
        entry('api.b', targets[0]!, 'supported'),
        entry('api.a', targets[1]!, 'supported'),
        entry('api.b', targets[1]!, 'supported'),
      ],
    };

    const cases = [
      {
        name: 'missing entry on second target',
        entries: [
          entry('api.a', targets[0]!, 'supported'),
          entry('api.b', targets[0]!, 'unsupported'),
          entry('api.b', targets[1]!, 'supported'),
        ],
      },
      {
        name: 'partial entry on second target',
        entries: [
          entry('api.a', targets[0]!, 'supported'),
          entry('api.b', targets[0]!, 'unsupported'),
          entry('api.a', targets[1]!, 'partial'),
          entry('api.b', targets[1]!, 'supported'),
        ],
      },
      {
        name: 'flagged supported entry on second target',
        entries: [
          entry('api.a', targets[0]!, 'supported'),
          entry('api.b', targets[0]!, 'unsupported'),
          entry('api.a', targets[1]!, 'supported', ['flag-x']),
          entry('api.b', targets[1]!, 'supported'),
        ],
      },
      {
        name: 'conflicting entries on second target',
        entries: [
          entry('api.a', targets[0]!, 'supported'),
          entry('api.b', targets[0]!, 'unsupported'),
          entry('api.a', targets[1]!, 'supported'),
          entry('api.a', targets[1]!, 'unsupported'),
          entry('api.b', targets[1]!, 'supported'),
        ],
      },
    ];

    for (const c of cases) {
      const result = run({
        pairs: [pairAB],
        targets,
        beforeTable,
        afterTable: { revision: 'a-check', entries: c.entries },
      });
      expect(result.pairs[0], c.name).toMatchObject({
        status: 'indeterminate',
        reason: 'ambiguous-after-exclusion',
      });
    }
  });

  it('distinguishes individual support loss from disjoint support and from ambiguous individual support', () => {
    const beforeTable = {
      revision: 'b-1',
      entries: [
        entry('api.a', targets[0]!, 'supported'),
        entry('api.b', targets[0]!, 'supported'),
        entry('api.a', targets[1]!, 'supported'),
        entry('api.b', targets[1]!, 'supported'),
      ],
    };

    const lost = run({
      pairs: [pairAB],
      targets,
      beforeTable,
      afterTable: {
        revision: 'a-lost',
        entries: [
          entry('api.a', targets[0]!, 'supported'),
          entry('api.b', targets[0]!, 'unsupported'),
          entry('api.a', targets[1]!, 'supported'),
          entry('api.b', targets[1]!, 'unsupported'),
        ],
      },
    });
    expect(lost.pairs[0]).toMatchObject({
      status: 'individual-support-lost',
      reason: 'no-individual-support-after',
    });

    const ambiguousIndividual = run({
      pairs: [pairAB],
      targets,
      beforeTable,
      afterTable: {
        revision: 'a-ambig',
        entries: [
          entry('api.a', targets[0]!, 'supported'),
          entry('api.b', targets[0]!, 'unsupported'),
          entry('api.a', targets[1]!, 'unsupported'),
          entry('api.b', targets[1]!, 'partial'),
        ],
      },
    });
    expect(ambiguousIndividual.pairs[0]).toMatchObject({
      status: 'indeterminate',
      reason: 'ambiguous-individual-support',
    });
  });

  it('fails closed on missing targets, missing tables, missing revisions, and revision mismatches', () => {
    const table = {
      revision: 'rev-1',
      entries: [entry('api.a', targets[0]!, 'supported'), entry('api.b', targets[0]!, 'supported')],
    };

    expect(
      run({ pairs: [pairAB], targets: [], beforeTable: table, afterTable: table }).pairs[0],
    ).toMatchObject({ status: 'indeterminate', reason: 'missing-targets' });

    expect(run({ pairs: [pairAB], targets, beforeTable: table }).pairs[0]).toMatchObject({
      status: 'indeterminate',
      reason: 'missing-table',
    });

    expect(
      run({
        pairs: [pairAB],
        targets,
        beforeTable: { entries: table.entries },
        afterTable: table,
      }).pairs[0],
    ).toMatchObject({ status: 'indeterminate', reason: 'missing-table-revision' });

    const mismatch = run({
      pairs: [pairAB],
      targets,
      beforeTable: table,
      afterTable: { ...table, revision: 'rev-2' },
      expectedBeforeTableRevision: 'rev-1',
      expectedAfterTableRevision: 'rev-999',
    });
    expect(mismatch.provenance.beforeTableRevisionMatches).toBe(true);
    expect(mismatch.provenance.afterTableRevisionMatches).toBe(false);
    expect(mismatch.pairs[0]).toMatchObject({
      status: 'indeterminate',
      reason: 'table-revision-mismatch',
    });
    expect(mismatch.pairs[0]!.targets[0]!.preventingFeatures).toEqual([]);
  });

  it('validates expansion bounds, duplicate pair ids, and sparse arrays', () => {
    const sparsePairs = new Array(1);
    const sparseTargets = new Array(1);
    for (const bad of [
      null,
      { pairs: sparsePairs, targets },
      { pairs: [pairAB], targets: sparseTargets },
      { pairs: [pairAB, pairAB], targets },
      { pairs: Array.from({ length: 501 }, (_, i) => ({ ...pairAB, id: `p-${i}` })), targets: [] },
      { pairs: [pairAB], targets: Array.from({ length: 1001 }, () => targets[0]) },
      {
        pairs: Array.from({ length: 6 }, (_, i) => ({ ...pairAB, id: `p-${i}` })),
        targets: Array.from({ length: 900 }, (_, i) => ({ browser: 'b', version: `v${i}` })),
      },
      { pairs: [pairAB], targets, expectedBeforeTableRevision: 'bad revision!' },
    ]) {
      expect(() => run(bad)).toThrow('invalid normalized input');
    }
  });
});

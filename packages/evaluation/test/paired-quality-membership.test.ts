import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import {
  presetPairedQualityShift,
  type PresetPairedQualityShiftReport,
} from '../src/preset-paired-quality-shift.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);
const corpusDigest = hash('paired-membership-corpus');
const baseConfig: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model-a',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
const rightConfig: Config = {
  ...baseConfig,
  model: 'model-b',
};

const result = (
  caseId: string,
  head: string,
  tp: number,
  fp: number,
  fn: number,
): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash(head),
  resultDigest: hash(`${caseId}-${head}-${tp}-${fp}-${fn}`),
  status: 'completed',
  truePositives: tp,
  falsePositives: fp,
  falseNegatives: fn,
  blockingTruePositives: tp,
  blockingFalsePositives: fp,
  expectedFindings: tp + fn,
  actualFindings: tp + fp,
  clean: tp + fn === 0,
  falseBlock: tp + fn === 0 && fp > 0,
  inlineComments: tp + fp,
  elapsedMs: 1,
  inputTokens: 0,
  outputTokens: 0,
});

function makeReceipt(
  id: number,
  rows: EvaluationCaseResult[],
  configuration: Config = baseConfig,
  replayed = false,
): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(rows) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest,
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: rows,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...rows].sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0)),
    }),
    replayed,
  };
}

const entry = (receipt: EvaluationReceipt): GroupedReceiptInput => ({
  receipt,
  configuration: receipt.configuration as Config,
});

const mapCase = (
  receipt: EvaluationReceipt,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: receipt.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset: (receipt.configuration as Config).preset,
});

const selector = (configuration: Config) => ({ corpusDigest, configuration });

const groupKey = (corpus: string, c: Config) =>
  JSON.stringify([
    corpus,
    c.agent,
    c.agentVersion,
    c.preset,
    c.presetVersion,
    c.model,
    c.modelVersion,
  ]);
const prKey = (repository: string, number: number) =>
  JSON.stringify([repository.trim().toLowerCase(), number]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function rate(numerator: number, denominator: number): number | null {
  return denominator ? numerator / denominator : null;
}

/** Small independent nested-join reference oracle for cross-checking indexed pairing. */
function referenceNestedJoin(
  evaluations: readonly GroupedReceiptInput[],
  mappings: readonly EvaluationCasePullRequestMapping[],
  left: { corpusDigest: string; configuration: Config },
  right: { corpusDigest: string; configuration: Config },
): PresetPairedQualityShiftReport {
  const byRun = new Map<string, EvaluationReceipt>();
  for (const item of evaluations) {
    if (!byRun.has(item.receipt.runId)) byRun.set(item.receipt.runId, item.receipt);
  }

  const buildSide = (target: { corpusDigest: string; configuration: Config }) => {
    const targetKey = groupKey(target.corpusDigest, target.configuration);
    const runIds = [...byRun.values()]
      .filter(
        (r) =>
          r.outcome.status === 'completed' &&
          groupKey(r.corpusDigest, r.configuration as Config) === targetKey,
      )
      .map((r) => r.runId)
      .sort(compare);

    const prs = new Map<
      string,
      Array<{
        repository: string;
        pullRequestNumber: number;
        cases: Map<string, { headDigest: string; tp: number; fp: number; fn: number }>;
      }>
    >();
    const unmapped = { completedCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0 };

    for (const runId of runIds) {
      const receipt = byRun.get(runId)!;
      const runPrs = new Map<
        string,
        {
          repository: string;
          pullRequestNumber: number;
          cases: Map<string, { headDigest: string; tp: number; fp: number; fn: number }>;
        }
      >();
      for (const r of receipt.results) {
        let matched = false;
        for (const m of mappings) {
          if (m.evaluationRunId === runId && m.caseId === r.caseId) {
            matched = true;
            const key = prKey(m.repository, m.pullRequestNumber);
            let bucket = runPrs.get(key);
            if (!bucket) {
              bucket = {
                repository: m.repository.trim().toLowerCase(),
                pullRequestNumber: m.pullRequestNumber,
                cases: new Map(),
              };
              runPrs.set(key, bucket);
            }
            bucket.cases.set(r.caseId, {
              headDigest: r.headDigest,
              tp: r.truePositives,
              fp: r.falsePositives,
              fn: r.falseNegatives,
            });
          }
        }
        if (!matched) {
          unmapped.completedCases++;
          unmapped.truePositives += r.truePositives;
          unmapped.falsePositives += r.falsePositives;
          unmapped.falseNegatives += r.falseNegatives;
        }
      }
      for (const [key, bucket] of runPrs) {
        const list = prs.get(key) ?? [];
        list.push(bucket);
        prs.set(key, list);
      }
    }
    return { prs, unmapped };
  };

  const leftSide = buildSide(left);
  const rightSide = buildSide(right);
  const allKeys = [...new Set([...leftSide.prs.keys(), ...rightSide.prs.keys()])].sort(compare);

  const pairedPullRequests: PresetPairedQualityShiftReport['pairedPullRequests'][number][] = [];
  const excluded: {
    left: PresetPairedQualityShiftReport['excludedPullRequests']['left'][number][];
    right: PresetPairedQualityShiftReport['excludedPullRequests']['right'][number][];
  } = { left: [], right: [] };

  const sumCases = (cases: Map<string, { tp: number; fp: number; fn: number }>) => {
    let completedCases = 0;
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const item of cases.values()) {
      completedCases++;
      truePositives += item.tp;
      falsePositives += item.fp;
      falseNegatives += item.fn;
    }
    return {
      completedCases,
      truePositives,
      falsePositives,
      falseNegatives,
      precision: rate(truePositives, truePositives + falsePositives),
      recall: rate(truePositives, truePositives + falseNegatives),
    };
  };

  for (const key of allKeys) {
    const l = leftSide.prs.get(key) ?? [];
    const r = rightSide.prs.get(key) ?? [];
    const rep = (l[0] ?? r[0])!;
    const identity = { repository: rep.repository, pullRequestNumber: rep.pullRequestNumber };
    let reason:
      | 'no_matching_pull_request'
      | 'ambiguous_run_membership'
      | 'case_coverage_mismatch'
      | undefined;
    if (l.length > 1 || r.length > 1) reason = 'ambiguous_run_membership';
    else if (l.length === 0 || r.length === 0) reason = 'no_matching_pull_request';
    else if (l[0]!.cases.size !== r[0]!.cases.size) reason = 'case_coverage_mismatch';
    else {
      for (const [caseId, item] of l[0]!.cases) {
        if (r[0]!.cases.get(caseId)?.headDigest !== item.headDigest) {
          reason = 'case_coverage_mismatch';
          break;
        }
      }
    }
    if (reason) {
      if (l.length) excluded.left.push({ ...identity, reason });
      if (r.length) excluded.right.push({ ...identity, reason });
      continue;
    }
    const leftCounts = sumCases(l[0]!.cases);
    const rightCounts = sumCases(r[0]!.cases);
    pairedPullRequests.push({
      ...identity,
      completedCases: leftCounts.completedCases,
      left: leftCounts,
      right: rightCounts,
    });
  }

  return {
    version: 1,
    left,
    right,
    pairedPullRequests,
    excludedPullRequests: excluded,
    unmapped: { left: leftSide.unmapped, right: rightSide.unmapped },
  };
}

/** Deterministic PRNG (mulberry32) for reproducible shuffling. */
function shuffle<T>(items: readonly T[], seed: number): T[] {
  const copy = [...items];
  let s = seed >>> 0;
  for (let i = copy.length - 1; i > 0; i--) {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const j = ((t ^ (t >>> 14)) >>> 0) % (i + 1);
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

/** Wrap an array in a Proxy that counts deterministic index reads. */
function countingArray<T>(items: readonly T[]) {
  let reads = 0;
  const proxy = new Proxy(items as T[], {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^(?:0|[1-9]\d*)$/.test(prop)) reads++;
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
  return { proxy, getReads: () => reads };
}

function buildMultiRunFixture() {
  // Run 1 & 2: paired PRs including normalized repo names, multiple cases, and null denominators
  const l1 = makeReceipt(1, [
    result('c1', 'h1', 2, 1, 0),
    result('c2', 'h2', 0, 2, 1),
    result('null-case', 'hn', 0, 0, 0),
    result('unmapped-l1', 'hu1', 3, 1, 2),
  ]);
  const r1 = makeReceipt(
    2,
    [
      result('c1', 'h1', 1, 0, 2),
      result('c2', 'h2', 2, 1, 0),
      result('null-case', 'hn', 0, 0, 0),
      result('unmapped-r1', 'hu2', 0, 4, 1),
    ],
    rightConfig,
  );
  // Replayed copy of l1 with reordered results and replayed: true
  const l1Replay = makeReceipt(1, [...l1.results].reverse(), baseConfig, true);

  // Run 3 & 4: differing heads on PR 20, one-sided PR 21 (left) and PR 22 (right)
  const l2 = makeReceipt(3, [result('d1', 'old-head', 1, 0, 0), result('only-l', 'hl', 0, 1, 0)]);
  const r2 = makeReceipt(
    4,
    [result('d1', 'new-head', 0, 1, 0), result('only-r', 'hr', 1, 0, 1)],
    rightConfig,
  );

  // Run 5, 6, 7: ambiguous duplicate run membership on org/ambig #30 (left side)
  const l3 = makeReceipt(5, [result('a1', 'ha1', 1, 0, 0)]);
  const l4 = makeReceipt(6, [result('a2', 'ha2', 0, 1, 0)]);
  const r3 = makeReceipt(7, [result('a1', 'ha1', 1, 0, 0)], rightConfig);

  // Run 8 & 9: same PR number across two distinct repositories
  const l5 = makeReceipt(8, [result('x1', 'hx1', 1, 1, 0), result('x2', 'hx2', 0, 0, 1)]);
  const r4 = makeReceipt(
    9,
    [result('x1', 'hx1', 2, 0, 0), result('x2', 'hx2', 1, 0, 0)],
    rightConfig,
  );

  const evaluations = [l1, r1, l1Replay, l2, r2, l3, l4, r3, l5, r4].map(entry);
  const mappings = [
    mapCase(l1, 'c1', 'Org/Alpha', 10),
    mapCase(l1, 'c2', '  org/alpha  ', 10),
    mapCase(r1, 'c1', 'org/alpha', 10),
    mapCase(r1, 'c2', 'ORG/ALPHA', 10),
    mapCase(l1, 'null-case', 'org/alpha', 11),
    mapCase(r1, 'null-case', 'org/alpha', 11),
    mapCase(l2, 'd1', 'org/beta', 20),
    mapCase(r2, 'd1', 'org/beta', 20),
    mapCase(l2, 'only-l', 'org/beta', 21),
    mapCase(r2, 'only-r', 'org/beta', 22),
    mapCase(l3, 'a1', 'org/ambig', 30),
    mapCase(l4, 'a2', 'ORG/AMBIG', 30),
    mapCase(r3, 'a1', 'org/ambig', 30),
    mapCase(l5, 'x1', 'org/one', 40),
    mapCase(r4, 'x1', 'org/one', 40),
    mapCase(l5, 'x2', 'org/two', 40),
    mapCase(r4, 'x2', 'org/two', 40),
  ];
  return { evaluations, mappings };
}

function buildRosterFixture(prCount: number) {
  const evaluations: GroupedReceiptInput[] = [];
  const mappings: EvaluationCasePullRequestMapping[] = [];
  for (let i = 0; i < prCount; i++) {
    const repo = `org/repo-${i % 5}`;
    const prNumber = i + 1;
    const left = makeReceipt(i * 2 + 1, [result(`l-${i}`, `h-${i}`, i % 3, (i + 1) % 2, 0)]);
    const right = makeReceipt(
      i * 2 + 2,
      [result(`l-${i}`, `h-${i}`, (i + 1) % 3, 0, i % 2)],
      rightConfig,
    );
    evaluations.push(entry(left), entry(right));
    mappings.push(
      mapCase(left, `l-${i}`, i % 2 === 0 ? repo.toUpperCase() : ` ${repo} `, prNumber),
      mapCase(right, `l-${i}`, repo, prNumber),
    );
  }
  return { evaluations, mappings };
}

describe('paired quality membership index', () => {
  it('matches independent nested join across shuffled multi-run fixtures', () => {
    const { evaluations, mappings } = buildMultiRunFixture();
    const expected = referenceNestedJoin(
      evaluations,
      mappings,
      selector(baseConfig),
      selector(rightConfig),
    );

    for (let seed = 1; seed <= 5; seed++) {
      const actual = presetPairedQualityShift({
        evaluations: shuffle(evaluations, seed * 17),
        mappings: shuffle(mappings, seed * 31),
        left: selector(baseConfig),
        right: selector(rightConfig),
      });
      expect(actual).toEqual(expected);
    }

    // Verify fixture covers replayed receipt dedup, unmapped counts, differing heads,
    // ambiguous membership, missing side, and null denominators.
    expect(expected.unmapped.left).toEqual({
      completedCases: 1,
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 2,
    });
    expect(expected.unmapped.right).toEqual({
      completedCases: 1,
      truePositives: 0,
      falsePositives: 4,
      falseNegatives: 1,
    });
    expect(
      expected.pairedPullRequests.find((p) => p.pullRequestNumber === 11)?.left.precision,
    ).toBe(null);
    expect(expected.pairedPullRequests.find((p) => p.pullRequestNumber === 11)?.left.recall).toBe(
      null,
    );
    expect(expected.excludedPullRequests.left.find((p) => p.pullRequestNumber === 20)?.reason).toBe(
      'case_coverage_mismatch',
    );
    expect(expected.excludedPullRequests.left.find((p) => p.pullRequestNumber === 30)?.reason).toBe(
      'ambiguous_run_membership',
    );
  });

  it('traverses caller mappings and evaluations linearly with roster size', () => {
    const small = buildRosterFixture(10);
    const large = buildRosterFixture(40);

    const smallEvals = countingArray(small.evaluations);
    const smallMaps = countingArray(small.mappings);
    presetPairedQualityShift({
      evaluations: smallEvals.proxy,
      mappings: smallMaps.proxy,
      left: selector(baseConfig),
      right: selector(rightConfig),
    });

    const largeEvals = countingArray(large.evaluations);
    const largeMaps = countingArray(large.mappings);
    presetPairedQualityShift({
      evaluations: largeEvals.proxy,
      mappings: largeMaps.proxy,
      left: selector(baseConfig),
      right: selector(rightConfig),
    });

    // Each caller element is read exactly once for snapshotting and reused for validation and pairing.
    expect(smallEvals.getReads()).toBe(small.evaluations.length);
    expect(smallMaps.getReads()).toBe(small.mappings.length);
    expect(largeEvals.getReads()).toBe(large.evaluations.length);
    expect(largeMaps.getReads()).toBe(large.mappings.length);
    // 4x larger roster produces exactly 4x mapping reads instead of ~16x quadratic growth.
    expect(largeMaps.getReads() / smallMaps.getReads()).toBe(4);
  });

  it('uses the same snapshotted inputs for validation and pairing', () => {
    const { evaluations, mappings } = buildMultiRunFixture();
    let reads = 0;
    const unstableMappings = new Proxy(mappings, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^(?:0|[1-9]\d*)$/.test(prop)) {
          reads++;
          // If the caller's array were read a second time during pairing, return a poisoned mapping.
          if (reads > target.length) {
            return {
              ...target[Number(prop)]!,
              pullRequestNumber: 9999,
            };
          }
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });

    const actual = presetPairedQualityShift({
      evaluations,
      mappings: unstableMappings,
      left: selector(baseConfig),
      right: selector(rightConfig),
    });
    const expected = referenceNestedJoin(
      evaluations,
      mappings,
      selector(baseConfig),
      selector(rightConfig),
    );
    expect(actual).toEqual(expected);
    expect(reads).toBe(mappings.length);
  });
});

import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import {
  receiptRegressionReport,
  type ReceiptRegressionPair,
} from '../src/receipt-regression-report.js';
import { comparePrecision, type RegressionPolicy } from '../src/regression-policy.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
type Fraction = readonly [numerator: bigint, denominator: bigint];
type Ratio = readonly [truePositives: number, falsePositives: number];

const configuration: RecordedConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'boundary-replay-agent',
  agentVersion: '1.0.0',
  preset: 'boundary-replay',
  presetVersion: '1.0.0',
  model: 'recorded-model',
  modelVersion: '1.0.0',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const hash = (value: string) => evaluationDocumentDigest(value);

/**
 * Independent integer cross-multiplication oracle.
 *
 * Returns 'regressed' iff (bTp / bDen) - (aTp / aDen) > (tNum / tDen),
 * rearranged over positive denominators as:
 *   (bTp * aDen - aTp * bDen) * tDen > tNum * aDen * bDen
 */
function expectedDecision(
  baseline: Ratio,
  candidate: Ratio,
  tolerance: Fraction,
): 'passed' | 'regressed' | 'not_comparable' {
  const bDen = BigInt(baseline[0] + baseline[1]);
  const aDen = BigInt(candidate[0] + candidate[1]);
  if (bDen === 0n || aDen === 0n) return 'not_comparable';
  const decline = BigInt(baseline[0]) * aDen - BigInt(candidate[0]) * bDen;
  return decline * tolerance[1] > tolerance[0] * aDen * bDen ? 'regressed' : 'passed';
}

function naiveFloatDecision(
  baseline: Ratio,
  candidate: Ratio,
  maxPrecisionDecline: number,
): 'passed' | 'regressed' | 'not_comparable' {
  const bDen = baseline[0] + baseline[1];
  const aDen = candidate[0] + candidate[1];
  if (bDen === 0 || aDen === 0) return 'not_comparable';
  return baseline[0] / bDen - candidate[0] / aDen > maxPrecisionDecline ? 'regressed' : 'passed';
}

function recordedReceipt(run: string, ratio: Ratio, expectedFindings = 10): EvaluationReceipt {
  const [tp, fp] = ratio;
  const clean = expectedFindings === 0;
  const fn = expectedFindings - tp;
  const results: EvaluationCaseResult[] = [
    {
      caseId: 'boundary-case',
      caseDigest: hash('boundary-case'),
      headDigest: hash('boundary-head'),
      resultDigest: hash(`${run}-${tp}-${fp}-${fn}`),
      status: 'completed',
      truePositives: tp,
      falsePositives: fp,
      falseNegatives: fn,
      blockingTruePositives: tp,
      blockingFalsePositives: fp,
      expectedFindings,
      actualFindings: tp + fp,
      clean,
      falseBlock: clean && fp > 0,
      inlineComments: tp + fp,
      elapsedMs: 10,
      inputTokens: 2,
      outputTokens: 1,
    },
  ];
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${hash(run).slice(-12)}`,
    baselineRunId: null,
    epoch: '1',
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: false,
    corpusDigest: hash('boundary-corpus'),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('boundary-runner'),
    },
    outcome,
  };
}

function makePair(
  identity: string,
  baseline: Ratio,
  candidate: Ratio,
  expectedFindings = 10,
): ReceiptRegressionPair {
  return {
    identity,
    baseline: {
      receipt: recordedReceipt(`${identity}-baseline`, baseline, expectedFindings),
      configuration,
    },
    candidate: {
      receipt: recordedReceipt(`${identity}-candidate`, candidate, expectedFindings),
      configuration,
    },
  };
}

interface ToleranceFixture {
  readonly label: string;
  readonly policy: RegressionPolicy;
  readonly fraction: Fraction;
}

const TOLERANCE_ZERO: ToleranceFixture = {
  label: 'zero tolerance',
  policy: { version: 1, maxPrecisionDecline: 0 },
  fraction: [0n, 1n],
};
const TOLERANCE_TINY_EXPONENT: ToleranceFixture = {
  label: 'tiny exponent-form tolerance (1e-7)',
  policy: { version: 1, maxPrecisionDecline: 1e-7 },
  fraction: [1n, 10n ** 7n],
};
const TOLERANCE_TENTH: ToleranceFixture = {
  label: 'one-tenth tolerance (0.1)',
  policy: { version: 1, maxPrecisionDecline: 0.1 },
  fraction: [1n, 10n],
};
const TOLERANCE_SIXTH_FLOOR: ToleranceFixture = {
  label: 'one-sixth floor (0.16666666666666666)',
  policy: { version: 1, maxPrecisionDecline: 1 / 6 },
  fraction: [16_666_666_666_666_666n, 10n ** 17n],
};
const TOLERANCE_SIXTH_CEIL: ToleranceFixture = {
  label: 'one-sixth ceil (0.16666666666666669)',
  policy: { version: 1, maxPrecisionDecline: 1 / 6 + 2 ** -55 },
  fraction: [16_666_666_666_666_669n, 10n ** 17n],
};
const TOLERANCE_THREE_THIRTY_FIFTHS_CEIL: ToleranceFixture = {
  label: '3/35 ceil (0.08571428571428572)',
  policy: { version: 1, maxPrecisionDecline: 3 / 35 },
  fraction: [8_571_428_571_428_572n, 10n ** 17n],
};

interface CaseFixture {
  readonly identity: string;
  readonly baseline: Ratio;
  readonly candidate: Ratio;
  readonly expectedFindings?: number;
  readonly description: string;
}

const floatFlipFixtures: readonly {
  readonly fixture: CaseFixture;
  readonly tolerance: ToleranceFixture;
  readonly expected: 'passed' | 'regressed';
}[] = [
  {
    fixture: {
      identity: 'decimal-exact-equality-4-5-to-7-10',
      baseline: [4, 1], // 4/5 = 0.8 (den 5)
      candidate: [7, 3], // 7/10 = 0.7 (den 10)
      description: '0.8 - 0.7 = 0.10000000000000009 > 0.1 in IEEE-754, but exact decline is 1/10',
    },
    tolerance: TOLERANCE_TENTH,
    expected: 'passed',
  },
  {
    fixture: {
      identity: 'repeating-third-to-sixth-1-3-to-1-6',
      baseline: [1, 2], // 1/3 (den 3)
      candidate: [1, 5], // 1/6 (den 6)
      description: '1/3 - 1/6 = 1/6 > 16666666666666666/10^17, though float subtraction ties',
    },
    tolerance: TOLERANCE_SIXTH_FLOOR,
    expected: 'regressed',
  },
  {
    fixture: {
      identity: 'repeating-two-thirds-to-half-2-3-to-1-2',
      baseline: [2, 1], // 2/3 (den 3)
      candidate: [1, 1], // 1/2 (den 2)
      description: '2/3 - 1/2 = 1/6 > 16666666666666666/10^17, though float subtraction is smaller',
    },
    tolerance: TOLERANCE_SIXTH_FLOOR,
    expected: 'regressed',
  },
  {
    fixture: {
      identity: 'repeating-five-sixths-to-two-thirds-5-6-to-2-3',
      baseline: [5, 1], // 5/6 (den 6)
      candidate: [2, 1], // 2/3 (den 3)
      description: '5/6 - 2/3 = 1/6 < 16666666666666669/10^17, though float subtraction exceeds it',
    },
    tolerance: TOLERANCE_SIXTH_CEIL,
    expected: 'passed',
  },
  {
    fixture: {
      identity: 'repeating-sevenths-4-5-to-5-7',
      baseline: [4, 1], // 4/5 (den 5)
      candidate: [5, 2], // 5/7 (den 7)
      description: '4/5 - 5/7 = 3/35 < 8571428571428572/10^17, though float subtraction exceeds it',
    },
    tolerance: TOLERANCE_THREE_THIRTY_FIFTHS_CEIL,
    expected: 'passed',
  },
];

const replayCases: readonly CaseFixture[] = [
  {
    identity: 'z-undefined-both',
    baseline: [0, 0],
    candidate: [0, 0],
    expectedFindings: 0,
    description: 'undefined precision on both sides',
  },
  {
    identity: 'm-undefined-candidate',
    baseline: [1, 0],
    candidate: [0, 0],
    expectedFindings: 2,
    description: 'undefined precision on candidate',
  },
  {
    identity: 'f-improvement-different-den',
    baseline: [3, 2], // 3/5 (den 5)
    candidate: [2, 1], // 2/3 (den 3)
    description: 'strict improvement across different denominators',
  },
  {
    identity: 'd-equal-different-den',
    baseline: [2, 1], // 2/3 (den 3)
    candidate: [4, 2], // 4/6 (den 6)
    description: 'equal repeating ratio across different denominators',
  },
  {
    identity: 'c-below-tenth',
    baseline: [4, 1], // 4/5 (den 5)
    candidate: [7, 2], // 7/9 (den 9), decline = 1/45
    description: 'narrow decline below 0.1',
  },
  {
    identity: 'b-at-tenth',
    baseline: [4, 1], // 4/5 (den 5)
    candidate: [7, 3], // 7/10 (den 10), decline = 1/10
    description: 'exact equality at 0.1 (float subtraction flips)',
  },
  {
    identity: 'a-beyond-tenth',
    baseline: [9, 1], // 9/10 (den 10)
    candidate: [7, 2], // 7/9 (den 9), decline = 11/90
    description: 'narrow decline strictly beyond 0.1',
  },
  {
    identity: 'g-repeating-one-sixth',
    baseline: [1, 2], // 1/3 (den 3)
    candidate: [1, 5], // 1/6 (den 6), decline = 1/6
    description: 'repeating ratio decline of 1/6',
  },
];

describe('precision policy boundary replay', () => {
  it('agrees with exact integer cross multiplication where IEEE-754 subtraction flips the decision', () => {
    for (const { fixture, tolerance, expected } of floatFlipFixtures) {
      expect(fixture.baseline[0] + fixture.baseline[1]).not.toBe(
        fixture.candidate[0] + fixture.candidate[1],
      );
      expect(expectedDecision(fixture.baseline, fixture.candidate, tolerance.fraction)).toBe(
        expected,
      );
      expect(
        naiveFloatDecision(
          fixture.baseline,
          fixture.candidate,
          tolerance.policy.maxPrecisionDecline,
        ),
      ).not.toBe(expected);

      const pair = makePair(fixture.identity, fixture.baseline, fixture.candidate);
      const direct = comparePrecision(
        pair.candidate!.receipt,
        pair.baseline!.receipt,
        tolerance.policy,
      );
      const report = receiptRegressionReport([pair], tolerance.policy);

      expect(direct.status, `${fixture.identity} (${tolerance.label})`).toBe(expected);
      expect(direct.policy).toEqual(tolerance.policy);
      expect(report.comparisons).toHaveLength(1);
      expect(report.comparisons[0]!.status).toBe(expected);
      expect(report.status).toBe(expected);
    }
  });

  it('uses shortest decimal representation for tiny exponent-form tolerances', () => {
    expect(TOLERANCE_TINY_EXPONENT.policy.maxPrecisionDecline.toString()).toBe('1e-7');

    const equalRatio = makePair('equal-repeating-ratio', [2, 1], [4, 2]);
    const improved = makePair('improved-ratio', [3, 2], [5, 1]);
    const narrowDecline = makePair('narrow-decline', [4, 1], [7, 2]);
    const undefinedPair = makePair('undefined-baseline', [0, 0], [1, 0], 2);

    const roster = [undefinedPair, narrowDecline, improved, equalRatio];
    const report = receiptRegressionReport(roster, TOLERANCE_TINY_EXPONENT.policy);

    const pairsById = new Map(roster.map((pair) => [pair.identity, pair]));
    expect(report.comparisons.map((entry) => entry.identity)).toEqual([
      'equal-repeating-ratio',
      'improved-ratio',
      'narrow-decline',
      'undefined-baseline',
    ]);
    const expectedById = new Map<string, 'passed' | 'regressed' | 'not_comparable'>([
      ['equal-repeating-ratio', expectedDecision([2, 1], [4, 2], TOLERANCE_TINY_EXPONENT.fraction)],
      ['improved-ratio', expectedDecision([3, 2], [5, 1], TOLERANCE_TINY_EXPONENT.fraction)],
      ['narrow-decline', expectedDecision([4, 1], [7, 2], TOLERANCE_TINY_EXPONENT.fraction)],
      ['undefined-baseline', expectedDecision([0, 0], [1, 0], TOLERANCE_TINY_EXPONENT.fraction)],
    ]);
    expect(expectedById.get('equal-repeating-ratio')).toBe('passed');
    expect(expectedById.get('improved-ratio')).toBe('passed');
    expect(expectedById.get('narrow-decline')).toBe('regressed');
    expect(expectedById.get('undefined-baseline')).toBe('not_comparable');

    for (const entry of report.comparisons) {
      const pair = pairsById.get(entry.identity)!;
      const direct = comparePrecision(
        pair.candidate!.receipt,
        pair.baseline!.receipt,
        TOLERANCE_TINY_EXPONENT.policy,
      );
      expect(entry.status).toBe(expectedById.get(entry.identity));
      expect(direct.status).toBe(entry.status);
    }
    expect(report.status).toBe('regressed');
  });

  it('replays equality, either side of equality, improvements, repeating ratios, and undefined precision across tolerances', () => {
    const tolerances: readonly ToleranceFixture[] = [
      TOLERANCE_ZERO,
      TOLERANCE_TINY_EXPONENT,
      TOLERANCE_TENTH,
      TOLERANCE_SIXTH_FLOOR,
      TOLERANCE_SIXTH_CEIL,
    ];
    const roster = replayCases.map((entry) =>
      makePair(entry.identity, entry.baseline, entry.candidate, entry.expectedFindings),
    );
    const expectedOrder = [...replayCases].map((entry) => entry.identity).sort();
    const casesById = new Map(replayCases.map((entry) => [entry.identity, entry]));
    const pairsById = new Map(roster.map((pair) => [pair.identity, pair]));

    for (const tolerance of tolerances) {
      const report = receiptRegressionReport(roster, tolerance.policy);
      expect(report.policy).toEqual(tolerance.policy);
      expect(report.comparisons.map((entry) => entry.identity)).toEqual(expectedOrder);

      for (const entry of report.comparisons) {
        const fixture = casesById.get(entry.identity)!;
        const pair = pairsById.get(entry.identity)!;
        const oracle = expectedDecision(fixture.baseline, fixture.candidate, tolerance.fraction);
        const direct = comparePrecision(
          pair.candidate!.receipt,
          pair.baseline!.receipt,
          tolerance.policy,
        );
        expect(entry.status, `${entry.identity} under ${tolerance.label}`).toBe(oracle);
        expect(direct.status, `direct ${entry.identity} under ${tolerance.label}`).toBe(oracle);
      }

      const expectedStatuses = replayCases.map((fixture) =>
        expectedDecision(fixture.baseline, fixture.candidate, tolerance.fraction),
      );
      const expectedAggregate = expectedStatuses.includes('regressed')
        ? 'regressed'
        : expectedStatuses.includes('not_comparable')
          ? 'not_comparable'
          : 'passed';
      expect(report.status, `aggregate under ${tolerance.label}`).toBe(expectedAggregate);
    }
  });

  it('flags a single narrow decline even when improvements elsewhere would raise pooled precision', () => {
    const alphaImproved = makePair('alpha-improved', [1, 4], [5, 0], 5); // 1/5 -> 5/5 (+0.80)
    const betaImproved = makePair('beta-improved', [1, 3], [4, 0], 4); // 1/4 -> 4/4 (+0.75)
    const gammaNarrowDecline = makePair('gamma-narrow-decline', [9, 1], [7, 2], 10); // 9/10 -> 7/9 (-11/90)

    // Sanity check: pooled counts show a large overall precision gain (11/19 -> 16/18).
    const pooledBaseline = 11 / 19;
    const pooledCandidate = 16 / 18;
    expect(pooledCandidate).toBeGreaterThan(pooledBaseline);

    const roster = [gammaNarrowDecline, alphaImproved, betaImproved];
    const report = receiptRegressionReport(roster, TOLERANCE_TENTH.policy);

    expect(report.comparisons.map(({ identity, status }) => [identity, status])).toEqual([
      ['alpha-improved', 'passed'],
      ['beta-improved', 'passed'],
      ['gamma-narrow-decline', 'regressed'],
    ]);
    expect(report.status).toBe('regressed');
    expect(
      comparePrecision(
        gammaNarrowDecline.candidate!.receipt,
        gammaNarrowDecline.baseline!.receipt,
        TOLERANCE_TENTH.policy,
      ).status,
    ).toBe('regressed');
  });

  it('enforces aggregate precedence with missing evidence and keeps results identical under permutation', () => {
    const passed = makePair('b-passed', [4, 1], [7, 3]); // 4/5 -> 7/10, exact equality at 0.1
    const improved = makePair('d-improved', [3, 2], [2, 1]); // 3/5 -> 2/3
    const regressed = makePair('a-regressed', [9, 1], [7, 2]); // 9/10 -> 7/9, decline 11/90 > 0.1
    const undefinedPair = makePair('c-undefined', [0, 0], [0, 0], 0);
    const missingCandidate: ReceiptRegressionPair = {
      identity: 'e-missing-candidate',
      baseline: {
        receipt: recordedReceipt('e-missing-baseline', [4, 1]),
        configuration,
      },
    };

    expect(receiptRegressionReport([], TOLERANCE_TENTH.policy)).toEqual({
      version: 1,
      policy: TOLERANCE_TENTH.policy,
      status: 'not_comparable',
      comparisons: [],
    });

    const missingOnlyPermutations = [
      [passed, missingCandidate, improved, undefinedPair],
      [missingCandidate, undefinedPair, passed, improved],
      [undefinedPair, improved, missingCandidate, passed],
    ];
    const baselineMissingReport = receiptRegressionReport(
      missingOnlyPermutations[0]!,
      TOLERANCE_TENTH.policy,
    );
    expect(
      baselineMissingReport.comparisons.map(({ identity, status }) => [identity, status]),
    ).toEqual([
      ['b-passed', 'passed'],
      ['c-undefined', 'not_comparable'],
      ['d-improved', 'passed'],
      ['e-missing-candidate', 'not_comparable'],
    ]);
    expect(baselineMissingReport.status).toBe('not_comparable');
    for (const permutation of missingOnlyPermutations.slice(1)) {
      expect(receiptRegressionReport(permutation, TOLERANCE_TENTH.policy)).toEqual(
        baselineMissingReport,
      );
    }

    const mixedPermutations = [
      [passed, regressed, missingCandidate, undefinedPair, improved],
      [improved, undefinedPair, missingCandidate, regressed, passed],
      [missingCandidate, passed, improved, regressed, undefinedPair],
      [undefinedPair, regressed, passed, improved, missingCandidate],
    ];
    const baselineMixedReport = receiptRegressionReport(
      mixedPermutations[0]!,
      TOLERANCE_TENTH.policy,
    );
    expect(
      baselineMixedReport.comparisons.map(({ identity, status }) => [identity, status]),
    ).toEqual([
      ['a-regressed', 'regressed'],
      ['b-passed', 'passed'],
      ['c-undefined', 'not_comparable'],
      ['d-improved', 'passed'],
      ['e-missing-candidate', 'not_comparable'],
    ]);
    expect(baselineMixedReport.status).toBe('regressed');
    for (const permutation of mixedPermutations.slice(1)) {
      expect(receiptRegressionReport(permutation, TOLERANCE_TENTH.policy)).toEqual(
        baselineMixedReport,
      );
    }
  });
});

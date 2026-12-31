import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_PAIRS,
  GHERKIN_SCENARIO_SPLIT_NOTE,
  GHERKIN_SCENARIO_SPLIT_TRACE_VERSION,
  detectGherkinScenarioSplits,
  type GherkinScenarioSplitScenario,
  type GherkinScenarioSplitSnapshot,
} from '../src/gherkin-scenario-split-trace.js';

const REQ_A = 'acme/roadmap/REQ-A';
const REQ_B = 'acme/roadmap/REQ-B';
const REQ_C = 'acme/shop#42';

const snapshot = (
  scenarios: readonly GherkinScenarioSplitScenario[],
  complete = true,
): GherkinScenarioSplitSnapshot => ({ scenarios, complete });

describe('Gherkin scenario split trace', () => {
  it('reports a lost co-occurrence across rules with original locations and current separate witnesses', () => {
    const result = detectGherkinScenarioSplits({
      before: snapshot([
        {
          path: 'features/checkout.feature',
          line: 12,
          scenarioId: 'scen-combined',
          name: 'apply coupon and capture payment',
          ruleId: 'rule-promotions',
          requirementIds: [REQ_B, REQ_A],
        },
      ]),
      after: snapshot([
        {
          path: 'features/checkout.feature',
          line: 14,
          scenarioId: 'scen-coupon',
          name: 'apply coupon',
          ruleId: 'rule-promotions',
          requirementIds: [REQ_A],
        },
        {
          path: 'features/payments.feature',
          line: 22,
          scenarioId: 'scen-payment',
          name: 'capture payment',
          ruleId: 'rule-settlement',
          requirementIds: [REQ_B],
        },
      ]),
    });

    expect(result).toEqual({
      version: GHERKIN_SCENARIO_SPLIT_TRACE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      note: GHERKIN_SCENARIO_SPLIT_NOTE,
      excludedRemovedRequirements: [],
      splits: [
        {
          pair: [REQ_A, REQ_B],
          originalScenarios: [
            {
              path: 'features/checkout.feature',
              line: 12,
              scenarioId: 'scen-combined',
              name: 'apply coupon and capture payment',
              ruleId: 'rule-promotions',
            },
          ],
          currentWitnesses: {
            first: [
              {
                path: 'features/checkout.feature',
                line: 14,
                scenarioId: 'scen-coupon',
                name: 'apply coupon',
                ruleId: 'rule-promotions',
              },
            ],
            second: [
              {
                path: 'features/payments.feature',
                line: 22,
                scenarioId: 'scen-payment',
                name: 'capture payment',
                ruleId: 'rule-settlement',
              },
            ],
          },
          evidenceLevel: 'model_inferred',
        },
      ],
      summary: {
        beforeActiveScenarios: 1,
        afterActiveScenarios: 2,
        pairsEvaluated: 1,
        truncated: false,
        splitCount: 1,
        excludedPairCount: 0,
      },
    });
    expect(result.note).toContain('does not imply the specification requires joint implementation');
  });

  it('tracks splits when effective requirement IDs come from inherited tags', () => {
    const result = detectGherkinScenarioSplits({
      before: snapshot([
        {
          path: 'features/refunds.feature',
          line: 8,
          scenarioId: 'scen-refund',
          name: 'refund settled order',
          ruleId: 'rule-refunds',
          effectiveTags: ['@req-a', '@req-b', '@feature-inherited'],
          requirementIds: [REQ_A, REQ_B],
        },
      ]),
      after: snapshot([
        {
          path: 'features/refunds.feature',
          line: 8,
          scenarioId: 'scen-refund',
          name: 'refund settled order',
          ruleId: 'rule-refunds',
          effectiveTags: ['@req-a', '@feature-inherited'],
          requirementIds: [REQ_A],
        },
        {
          path: 'features/audit.feature',
          line: 19,
          scenarioId: 'scen-audit',
          name: 'record refund audit entry',
          effectiveTags: ['@req-b'],
          requirementIds: [REQ_B],
        },
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.splits).toHaveLength(1);
    expect(result.splits[0]?.pair).toEqual([REQ_A, REQ_B]);
    expect(result.splits[0]?.currentWitnesses.first[0]?.scenarioId).toBe('scen-refund');
    expect(result.splits[0]?.currentWitnesses.second[0]?.scenarioId).toBe('scen-audit');
  });

  it('deduplicates repeated requirement IDs within a scenario without emitting self-pairs', () => {
    const result = detectGherkinScenarioSplits({
      before: snapshot([
        {
          path: 'features/dedup.feature',
          line: 5,
          scenarioId: 'scen-1',
          name: 'single requirement repeated',
          requirementIds: [REQ_A, REQ_A, REQ_A],
        },
        {
          path: 'features/dedup.feature',
          line: 15,
          scenarioId: 'scen-2',
          name: 'pair with duplicates',
          requirementIds: [REQ_B, REQ_A, REQ_B, REQ_A],
        },
      ]),
      after: snapshot([
        {
          path: 'features/dedup.feature',
          line: 5,
          scenarioId: 'scen-1',
          name: 'only a',
          requirementIds: [REQ_A],
        },
        {
          path: 'features/dedup.feature',
          line: 15,
          scenarioId: 'scen-2',
          name: 'only b',
          requirementIds: [REQ_B],
        },
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.summary.pairsEvaluated).toBe(1);
    expect(result.splits).toHaveLength(1);
    expect(result.splits[0]?.pair).toEqual([REQ_A, REQ_B]);
    expect(result.splits[0]?.originalScenarios.map((s) => s.scenarioId)).toEqual(['scen-2']);
  });

  it('does not report a split when a replacement scenario preserves joint coverage', () => {
    const result = detectGherkinScenarioSplits({
      before: snapshot([
        {
          path: 'features/old.feature',
          line: 10,
          scenarioId: 'scen-old',
          name: 'combined old flow',
          requirementIds: [REQ_A, REQ_B],
        },
      ]),
      after: snapshot([
        {
          path: 'features/old.feature',
          line: 10,
          scenarioId: 'scen-old-a',
          name: 'split a',
          requirementIds: [REQ_A],
        },
        {
          path: 'features/old.feature',
          line: 20,
          scenarioId: 'scen-old-b',
          name: 'split b',
          requirementIds: [REQ_B],
        },
        {
          path: 'features/replacement.feature',
          line: 30,
          scenarioId: 'scen-replacement',
          name: 'end-to-end replacement',
          requirementIds: [REQ_A, REQ_B, REQ_C],
        },
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.splits).toEqual([]);
    expect(result.excludedRemovedRequirements).toEqual([]);
    expect(result.summary.pairsEvaluated).toBe(1);
    expect(result.summary.splitCount).toBe(0);
  });

  it('excludes whole requirement removals handled by coverage loss', () => {
    const result = detectGherkinScenarioSplits({
      before: snapshot([
        {
          path: 'features/billing.feature',
          line: 7,
          scenarioId: 'scen-1',
          name: 'charge invoice',
          requirementIds: [REQ_A, REQ_B, REQ_C],
        },
      ]),
      after: snapshot([
        {
          path: 'features/billing.feature',
          line: 7,
          scenarioId: 'scen-1',
          name: 'charge invoice',
          requirementIds: [REQ_A],
        },
        {
          path: 'features/billing.feature',
          line: 18,
          scenarioId: 'scen-2',
          name: 'separate b',
          requirementIds: [REQ_B],
        },
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.excludedRemovedRequirements).toEqual([REQ_C]);
    expect(result.summary.excludedPairCount).toBe(2);
    expect(result.splits.map((s) => s.pair)).toEqual([[REQ_A, REQ_B]]);
  });

  it('excludes inactive scenarios from active coverage sets', () => {
    const result = detectGherkinScenarioSplits({
      before: snapshot([
        {
          path: 'features/flags.feature',
          line: 4,
          scenarioId: 'scen-active',
          name: 'active combined',
          requirementIds: [REQ_A, REQ_B],
        },
        {
          path: 'features/flags.feature',
          line: 14,
          scenarioId: 'scen-disabled-before',
          name: 'inactive before',
          active: false,
          requirementIds: [REQ_A, REQ_C],
        },
      ]),
      after: snapshot([
        {
          path: 'features/flags.feature',
          line: 4,
          scenarioId: 'scen-a',
          name: 'active a',
          requirementIds: [REQ_A],
        },
        {
          path: 'features/flags.feature',
          line: 9,
          scenarioId: 'scen-b',
          name: 'active b',
          requirementIds: [REQ_B],
        },
        {
          path: 'features/flags.feature',
          line: 20,
          scenarioId: 'scen-disabled-replacement',
          name: 'inactive replacement does not preserve coverage',
          active: false,
          requirementIds: [REQ_A, REQ_B],
        },
      ]),
    });

    expect(result.status).toBe('complete');
    expect(result.summary.beforeActiveScenarios).toBe(1);
    expect(result.summary.afterActiveScenarios).toBe(2);
    expect(result.excludedRemovedRequirements).toEqual([]);
    expect(result.splits).toHaveLength(1);
    expect(result.splits[0]?.pair).toEqual([REQ_A, REQ_B]);
  });

  it('produces identical deterministic output for reordered inputs', () => {
    const s1: GherkinScenarioSplitScenario = {
      path: 'features/a.feature',
      line: 10,
      scenarioId: 'scen-a',
      name: 'first original',
      requirementIds: [REQ_A, REQ_B, REQ_C],
    };
    const s2: GherkinScenarioSplitScenario = {
      path: 'features/b.feature',
      line: 5,
      scenarioId: 'scen-b',
      name: 'second original',
      requirementIds: [REQ_C, REQ_A],
    };
    const w1: GherkinScenarioSplitScenario = {
      path: 'features/w1.feature',
      line: 3,
      scenarioId: 'w-1',
      name: 'witness a',
      requirementIds: [REQ_A],
    };
    const w2: GherkinScenarioSplitScenario = {
      path: 'features/w2.feature',
      line: 6,
      scenarioId: 'w-2',
      name: 'witness b',
      requirementIds: [REQ_B],
    };
    const w3: GherkinScenarioSplitScenario = {
      path: 'features/w3.feature',
      line: 9,
      scenarioId: 'w-3',
      name: 'witness c',
      requirementIds: [REQ_C],
    };

    const forward = detectGherkinScenarioSplits({
      before: snapshot([s1, s2]),
      after: snapshot([w1, w2, w3]),
    });
    const reversed = detectGherkinScenarioSplits({
      before: snapshot([
        { ...s2, requirementIds: [...s2.requirementIds].reverse() },
        { ...s1, requirementIds: [...s1.requirementIds].reverse() },
      ]),
      after: snapshot([w3, w2, w1]),
    });

    expect(reversed).toEqual(forward);
    expect(forward.splits.map((s) => s.pair)).toEqual([
      [REQ_A, REQ_B],
      [REQ_A, REQ_C],
      [REQ_B, REQ_C],
    ]);
    expect(forward.splits[1]?.originalScenarios.map((loc) => loc.scenarioId)).toEqual([
      'scen-a',
      'scen-b',
    ]);
  });

  it('bounds pair enumeration and reports inconclusive when maxPairs is exceeded', () => {
    const result = detectGherkinScenarioSplits({
      before: snapshot([
        {
          path: 'features/large.feature',
          line: 1,
          scenarioId: 'scen-many',
          name: 'many requirements',
          requirementIds: [REQ_A, REQ_B, REQ_C],
        },
      ]),
      after: snapshot([
        {
          path: 'features/large.feature',
          line: 1,
          scenarioId: 'scen-a',
          name: 'only a',
          requirementIds: [REQ_A],
        },
      ]),
      maxPairs: 2,
    });

    expect(result).toEqual({
      version: GHERKIN_SCENARIO_SPLIT_TRACE_VERSION,
      status: 'inconclusive',
      reason: 'pair_limit_exceeded',
      evidenceLevel: 'model_inferred',
      note: GHERKIN_SCENARIO_SPLIT_NOTE,
      splits: [],
      excludedRemovedRequirements: [REQ_B, REQ_C],
      summary: {
        beforeActiveScenarios: 1,
        afterActiveScenarios: 1,
        pairsEvaluated: 2,
        truncated: true,
        splitCount: 0,
        excludedPairCount: 0,
      },
    });
  });

  it('reports inconclusive when either feature inventory snapshot is incomplete', () => {
    const completeSnap = snapshot([
      {
        path: 'features/a.feature',
        line: 5,
        scenarioId: 'scen-1',
        name: 'demo',
        requirementIds: [REQ_A, REQ_B],
      },
    ]);
    const incompleteSnap = snapshot(completeSnap.scenarios, false);

    const beforeIncomplete = detectGherkinScenarioSplits({
      before: incompleteSnap,
      after: completeSnap,
    });
    const afterIncomplete = detectGherkinScenarioSplits({
      before: completeSnap,
      after: incompleteSnap,
    });

    for (const result of [beforeIncomplete, afterIncomplete]) {
      expect(result.status).toBe('inconclusive');
      if (result.status === 'inconclusive') {
        expect(result.reason).toBe('incomplete_inventory');
      }
      expect(result.splits).toEqual([]);
      expect(result.summary.pairsEvaluated).toBe(0);
    }
  });

  it('rejects invalid inputs, traversal paths, duplicate scenario IDs, and bad maxPairs bounds', () => {
    const valid = snapshot([
      {
        path: 'features/ok.feature',
        line: 1,
        scenarioId: 'scen-1',
        name: 'ok',
        requirementIds: [REQ_A, REQ_B],
      },
    ]);

    expect(() =>
      detectGherkinScenarioSplits({ before: valid, after: valid, maxPairs: 0 }),
    ).toThrow();
    expect(() =>
      detectGherkinScenarioSplits({
        before: valid,
        after: valid,
        maxPairs: DEFAULT_MAX_PAIRS + 1,
      }),
    ).toThrow();
    expect(() =>
      detectGherkinScenarioSplits({
        before: snapshot([
          {
            path: '../escape.feature',
            line: 1,
            scenarioId: 'scen-bad-path',
            name: 'bad path',
            requirementIds: [REQ_A],
          },
        ]),
        after: valid,
      }),
    ).toThrow();
    expect(() =>
      detectGherkinScenarioSplits({
        before: snapshot([
          {
            path: 'features/dup.feature',
            line: 1,
            scenarioId: 'scen-1',
            name: 'first',
            requirementIds: [REQ_A],
          },
          {
            path: 'features/dup.feature',
            line: 2,
            scenarioId: 'scen-1',
            name: 'second',
            requirementIds: [REQ_B],
          },
        ]),
        after: valid,
      }),
    ).toThrow();
    expect(() =>
      detectGherkinScenarioSplits({
        before: snapshot([
          {
            path: 'features/bad-req.feature',
            line: 1,
            scenarioId: 'scen-1',
            name: 'bad req id',
            requirementIds: ['REQ-WITHOUT-SLASH'],
          },
        ]),
        after: valid,
      }),
    ).toThrow();
    expect(() =>
      detectGherkinScenarioSplits({
        before: snapshot([
          {
            path: 'features/bad-line.feature',
            line: 0,
            scenarioId: 'scen-1',
            name: 'bad line',
            requirementIds: [REQ_A],
          },
        ]),
        after: valid,
      }),
    ).toThrow();
  });
});

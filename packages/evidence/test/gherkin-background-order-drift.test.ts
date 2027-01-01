import { describe, expect, it } from 'vitest';
import {
  detectGherkinBackgroundOrderDrift,
  type GherkinBackgroundOrderScenario,
  type GherkinBackgroundOrderSnapshot,
} from '../src/gherkin-background-order-drift.js';
import type { AuthorizedRequirementTraceTarget } from '../src/requirement-trace-links.js';

const target: AuthorizedRequirementTraceTarget = {
  kind: 'issue',
  identifier: 'acme/shop#17',
  source: 'issue-link',
};
const scenario = (
  id: string,
  ruleId: string | undefined,
  line: number,
): GherkinBackgroundOrderScenario => ({
  id,
  ...(ruleId === undefined ? {} : { ruleId }),
  line,
  name: id,
  references: [{ kind: 'issue', identifier: 'acme/shop#17' }],
});
const snapshot = (
  reverse: boolean,
  extra = false,
  featureSteps?: { id: string; line: number }[],
  firstRuleId: string | undefined = 'checkout',
  complete = true,
): GherkinBackgroundOrderSnapshot => ({
  complete,
  features: [
    {
      path: 'features/shop.feature',
      featureBackgroundSteps:
        featureSteps ??
        (reverse
          ? [
              { id: 'feature:catalog', line: 8 },
              { id: 'feature:login', line: 7 },
            ]
          : [
              { id: 'feature:login', line: 2 },
              { id: 'feature:catalog', line: 3 },
            ]),
      rules: [
        { id: 'checkout', backgroundSteps: [{ id: 'rule:cart', line: reverse ? 10 : 4 }] },
        { id: 'returns', backgroundSteps: [{ id: 'rule:return', line: reverse ? 12 : 6 }] },
      ],
      scenarios: [
        scenario('checkout:happy', firstRuleId, reverse ? 20 : 10),
        scenario('returns:happy', 'returns', reverse ? 30 : 15),
        ...(extra ? [scenario('unrelated', 'returns', 40)] : []),
      ],
    },
  ],
});
const run = (before: GherkinBackgroundOrderSnapshot, after: GherkinBackgroundOrderSnapshot) =>
  detectGherkinBackgroundOrderDrift({
    previous: before,
    head: after,
    correspondenceComplete: true,
    previousTargets: [target],
    headTargets: [target],
  });

describe('gherkin background order drift', () => {
  it('finds inversions in shared feature setup for every linked rule scenario', () => {
    const result = run(snapshot(false), snapshot(true));
    expect(result.status).toBe('complete');
    expect(
      result.inversions.map(({ scenarioId, earlierStepId, laterStepId }) => [
        scenarioId,
        earlierStepId,
        laterStepId,
      ]),
    ).toEqual([
      ['checkout:happy', 'feature:login', 'feature:catalog'],
      ['returns:happy', 'feature:login', 'feature:catalog'],
    ]);
    expect(result.inversions[0]).toMatchObject({
      beforeLines: { earlierStep: 2, laterStep: 3 },
      afterLines: { earlierStep: 7, laterStep: 8 },
      affectedRequirements: [target],
      evidenceLevel: 'model_inferred',
    });
    expect(result.representsTestExecution).toBe(false);
  });

  it('keeps scenarios separate and ignores line movement, additions and removals', () => {
    const before = snapshot(false);
    const after = snapshot(false, true, [
      { id: 'new:prep', line: 1 },
      { id: 'feature:login', line: 70 },
      { id: 'feature:catalog', line: 71 },
    ]);
    expect(run(before, after).inversions).toEqual([]);
  });

  it('uses identities rather than equal step text and skips ambiguous duplicate identities', () => {
    const before = snapshot(false, false, [
      { id: 'same text A', line: 2 },
      { id: 'same text B', line: 3 },
    ]);
    const after = snapshot(true, false, [
      { id: 'same text B', line: 8 },
      { id: 'same text A', line: 7 },
    ]);
    expect(run(before, after).inversions).toHaveLength(2);
    const ambiguous = run(
      snapshot(false, false, [
        { id: 'duplicate', line: 2 },
        { id: 'duplicate', line: 3 },
      ]),
      after,
    );
    expect(ambiguous.inversions).toEqual([]);
    expect(ambiguous.unassessed).toEqual([
      'ambiguous_step_identity:checkout:happy',
      'ambiguous_step_identity:returns:happy',
    ]);
  });

  it('returns inconclusive when inheritance or correspondence is incomplete', () => {
    const partial = { ...snapshot(false), complete: false };
    expect(run(partial, snapshot(true))).toMatchObject({
      status: 'inconclusive',
      inversions: [],
      unassessed: ['incomplete_inheritance'],
    });
    const unknownMembership = snapshot(false, false, undefined, undefined, false);
    expect(run(unknownMembership, snapshot(true))).toMatchObject({
      status: 'inconclusive',
      unassessed: ['incomplete_inheritance'],
    });
    expect(
      detectGherkinBackgroundOrderDrift({
        previous: snapshot(false),
        head: snapshot(true),
        correspondenceComplete: false,
        previousTargets: [target],
        headTargets: [target],
      }).status,
    ).toBe('inconclusive');
  });
});

import { describe, expect, it } from 'vitest';
import {
  compareGherkinBackgroundStepLoss,
  type GherkinBackgroundLossFeature,
  type GherkinBackgroundLossScenario,
} from '../src/gherkin-background-step-loss.js';

const ref = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1' };
const scenario = (id: string, overrides: Partial<GherkinBackgroundLossScenario> = {}) => ({
  id,
  line: 20,
  name: id,
  references: [ref],
  stepIds: ['scenario:given-account'],
  ...overrides,
});
const feature = (
  backgroundStepIds: string[],
  scenarios: GherkinBackgroundLossScenario[],
  rules: GherkinBackgroundLossFeature['rules'] = [],
): GherkinBackgroundLossFeature => ({
  path: 'features/orders.feature',
  backgroundStepIds,
  rules,
  scenarios,
  parseComplete: true,
});
const compare = (previous: GherkinBackgroundLossFeature[], head: GherkinBackgroundLossFeature[]) =>
  compareGherkinBackgroundStepLoss({
    previous: { features: previous, inventoryComplete: true },
    head: { features: head, inventoryComplete: true },
    authorizedTargets: [ref],
  });

describe('Gherkin background step loss', () => {
  it('attributes a missing inherited feature step to each retained linked scenario', () => {
    const result = compare(
      [feature(['feature:logged-in'], [scenario('checkout'), scenario('refund')])],
      [feature([], [scenario('checkout'), scenario('refund')])],
    );
    expect(result.losses).toHaveLength(2);
    expect(result.losses.map((x) => [x.scenarioId, x.missingSteps[0]?.scope])).toEqual([
      ['checkout', 'feature'],
      ['refund', 'feature'],
    ]);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.representsTestExecution).toBe(false);
  });

  it('keeps two Rule backgrounds scoped and identifies the affected requirement', () => {
    const prev = feature(
      [],
      [
        scenario('pay', { ruleId: 'pay' }),
        scenario('return', {
          ruleId: 'return',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
        }),
      ],
      [
        { id: 'pay', backgroundStepIds: ['rule:pay-auth'] },
        { id: 'return', backgroundStepIds: ['rule:return-auth'] },
      ],
    );
    const next = feature(
      [],
      [
        scenario('pay', { ruleId: 'pay' }),
        scenario('return', {
          ruleId: 'return',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
        }),
      ],
      [
        { id: 'pay', backgroundStepIds: [] },
        { id: 'return', backgroundStepIds: ['rule:return-auth'] },
      ],
    );
    expect(compare([prev], [next]).losses).toEqual([
      expect.objectContaining({
        scenarioId: 'pay',
        identifier: 'acme/roadmap/REQ-1',
        missingSteps: [{ stepId: 'rule:pay-auth', scope: 'rule', ruleId: 'pay' }],
      }),
    ]);
  });

  it('compares repeated identities with multiplicity and suppresses scope relocation', () => {
    const prev = feature(['shared', 'shared'], [scenario('checkout', { stepIds: [] })]);
    const one = feature(['shared'], [scenario('checkout', { stepIds: [] })]);
    expect(compare([prev], [one]).losses[0]?.missingSteps).toEqual([
      { stepId: 'shared', scope: 'feature' },
    ]);
    const relocated = feature(['shared'], [scenario('checkout', { stepIds: ['shared'] })]);
    expect(compare([prev], [relocated]).losses).toEqual([]);
  });

  it('matches moved and renamed scenarios by stable ID, including expanded outline rows', () => {
    const prev = feature(['setup'], [scenario('outline:row-1', { line: 20 })]);
    const head = feature([], [scenario('outline:row-1', { line: 80, name: 'renamed' })]);
    expect(compare([prev], [head]).losses[0]).toMatchObject({
      scenarioId: 'outline:row-1',
      headLocation: { line: 80, name: 'renamed' },
    });
  });

  it('keeps incomplete extraction inconclusive and bounds inventory expansion', () => {
    const incomplete: GherkinBackgroundLossFeature = {
      ...feature([], [scenario('checkout')]),
      parseComplete: false,
    };
    expect(
      compare([feature(['setup'], [scenario('checkout')])], [incomplete]).inconclusive,
    ).toEqual([
      expect.objectContaining({ scenarioId: 'checkout', reason: 'incomplete_extraction' }),
    ]);
    expect(() =>
      compare(
        [
          feature(
            [],
            Array.from({ length: 10001 }, (_, i) => scenario(String(i))),
          ),
        ],
        [],
      ),
    ).toThrow();
  });
});

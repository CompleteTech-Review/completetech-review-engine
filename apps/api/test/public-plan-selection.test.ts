import { describe, expect, it } from 'vitest';
import {
  listPublicPlanChoices,
  resolvePublicPlanChoice,
  type PlanPriceMapping,
  type PlanRow,
} from '../src/public-plan-selection.js';

const plans: PlanRow[] = [
  {
    id: 'plan-basic',
    code: 'basic',
    name: 'Basic',
    tier: 'paid',
    monthly_price_cents: 1200,
    annual_price_cents: 12000,
    currency: 'USD',
    is_public: true,
  },
  {
    id: 'plan-euro',
    code: 'euro',
    name: 'Euro',
    tier: 'paid',
    monthly_price_cents: 900,
    annual_price_cents: 9000,
    currency: 'EUR',
    is_public: true,
  },
  {
    id: 'plan-private',
    code: 'private',
    name: 'Private',
    tier: 'enterprise',
    monthly_price_cents: 5000,
    annual_price_cents: 50000,
    currency: 'USD',
    is_public: false,
  },
];

const mappings: PlanPriceMapping[] = [
  { planCode: 'basic', interval: 'monthly', hostedPriceRef: 'price_basic_month' },
  { planCode: 'basic', interval: 'annual', hostedPriceRef: 'price_basic_year' },
  { planCode: 'euro', interval: 'monthly', hostedPriceRef: 'price_euro_month' },
  { planCode: 'euro', interval: 'annual', hostedPriceRef: 'price_euro_year' },
];

describe('public plan selection', () => {
  it('projects detached monthly and annual public choices without hosted references', () => {
    const choices = listPublicPlanChoices(plans, mappings);
    expect(choices).toEqual([
      {
        code: 'basic',
        name: 'Basic',
        tier: 'paid',
        interval: 'monthly',
        amountMinor: 1200,
        currency: 'USD',
      },
      {
        code: 'basic',
        name: 'Basic',
        tier: 'paid',
        interval: 'annual',
        amountMinor: 12000,
        currency: 'USD',
      },
      {
        code: 'euro',
        name: 'Euro',
        tier: 'paid',
        interval: 'monthly',
        amountMinor: 900,
        currency: 'EUR',
      },
      {
        code: 'euro',
        name: 'Euro',
        tier: 'paid',
        interval: 'annual',
        amountMinor: 9000,
        currency: 'EUR',
      },
    ]);
    expect(JSON.stringify(choices)).not.toContain('price_');
    expect(choices[0]).not.toBe(plans[0]);
    choices[0]!.name = 'Changed';
    expect(plans[0]!.name).toBe('Basic');
  });

  it('resolves current data independent of input order and returns the hosted reference separately', () => {
    expect(
      resolvePublicPlanChoice([...plans].reverse(), [...mappings].reverse(), 'basic', 'annual'),
    ).toEqual({
      choice: {
        code: 'basic',
        name: 'Basic',
        tier: 'paid',
        interval: 'annual',
        amountMinor: 12000,
        currency: 'USD',
      },
      hostedPriceRef: 'price_basic_year',
    });
  });

  it('rejects stale, private, and client price override submissions', () => {
    expect(() => resolvePublicPlanChoice(plans, mappings, 'missing', 'monthly')).toThrow();
    expect(() => resolvePublicPlanChoice(plans, mappings, 'private', 'monthly')).toThrow();
    expect(() =>
      resolvePublicPlanChoice(
        plans,
        mappings,
        { code: 'basic', amountMinor: 1 } as never,
        'monthly',
      ),
    ).toThrow();
    expect(() =>
      resolvePublicPlanChoice(
        plans.map((plan) => (plan.code === 'basic' ? { ...plan, is_public: false } : plan)),
        mappings,
        'basic',
        'monthly',
      ),
    ).toThrow();
  });

  it('rejects duplicate plans, duplicate mappings, and missing interval mappings', () => {
    expect(() => listPublicPlanChoices([...plans, plans[0]!], mappings)).toThrow();
    expect(() => listPublicPlanChoices(plans, [...mappings, mappings[0]!])).toThrow();
    expect(() =>
      listPublicPlanChoices(
        plans,
        mappings.filter((mapping) => mapping.planCode !== 'euro' || mapping.interval !== 'annual'),
      ),
    ).toThrow();
  });

  it('rejects invalid minor units and currencies', () => {
    for (const amount of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        listPublicPlanChoices(
          plans.map((plan) =>
            plan.code === 'basic' ? { ...plan, monthly_price_cents: amount } : plan,
          ),
          mappings,
        ),
      ).toThrow();
    }
    expect(() =>
      listPublicPlanChoices(
        plans.map((plan) => (plan.code === 'basic' ? { ...plan, currency: 'usd' } : plan)),
        mappings,
      ),
    ).toThrow();
  });

  it('requires annual pricing for public plans', () => {
    expect(() =>
      listPublicPlanChoices(
        plans.map((plan) => (plan.code === 'basic' ? { ...plan, annual_price_cents: null } : plan)),
        mappings,
      ),
    ).toThrow();
  });
});

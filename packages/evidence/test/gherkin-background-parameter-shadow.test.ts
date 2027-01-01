import { describe, expect, it } from 'vitest';
import { detectGherkinBackgroundParameterShadows } from '../src/gherkin-background-parameter-shadow.js';

const req = { kind: 'issue' as const, identifier: 'acme/shop#7' };
const featureFact = { factId: 'order.status', value: 'pending', line: 4, references: [req] };
const scenarioFact = { factId: 'order.status', value: 'paid', line: 10, references: [req] };

const input = (overrides: Record<string, unknown> = {}) => ({
  features: [
    {
      path: 'features/orders.feature',
      featureId: 'orders',
      background: [featureFact],
      rules: [],
      scenarios: [
        {
          id: 'checkout',
          line: 9,
          name: 'checkout',
          references: [req],
          prerequisites: [scenarioFact],
        },
      ],
    },
  ],
  linkedTargets: [req],
  ...overrides,
});

describe('Gherkin background prerequisite parameter shadows', () => {
  it('reports differing same-fact feature background and scenario prerequisites with both locations and links', () => {
    const result = detectGherkinBackgroundParameterShadows(input());
    expect(result.candidates).toEqual([
      expect.objectContaining({
        factId: 'order.status',
        backgroundValue: 'pending',
        scenarioValue: 'paid',
        backgroundLocation: { path: 'features/orders.feature', line: 4, owner: 'feature:orders' },
        scenarioLocation: { path: 'features/orders.feature', line: 10, owner: 'scenario:checkout' },
        references: [req],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('matches repeated facts by identifier and value without treating them as contradictions', () => {
    const result = detectGherkinBackgroundParameterShadows(
      input({
        features: [
          {
            ...input().features[0]!,
            scenarios: [{ ...input().features[0]!.scenarios[0]!, prerequisites: [featureFact] }],
          },
        ],
      }),
    );
    expect(result.candidates).toEqual([]);
  });

  it('inherits feature and matching rule backgrounds but never crosses sibling rules', () => {
    const result = detectGherkinBackgroundParameterShadows({
      features: [
        {
          path: 'features/rules.feature',
          featureId: 'f',
          background: [],
          rules: [
            { id: 'a', background: [{ ...featureFact, value: 'rule-a', line: 12 }] },
            { id: 'b', background: [{ ...featureFact, value: 'rule-b', line: 22 }] },
          ],
          scenarios: [
            {
              id: 'sa',
              ruleId: 'a',
              line: 15,
              name: 'a',
              references: [req],
              prerequisites: [scenarioFact],
            },
            {
              id: 'sb',
              ruleId: 'b',
              line: 25,
              name: 'b',
              references: [req],
              prerequisites: [{ ...scenarioFact, value: 'rule-b' }],
            },
          ],
        },
      ],
      linkedTargets: [req],
    });
    expect(result.candidates.map((c) => [c.scenarioLocation.owner, c.backgroundValue])).toEqual([
      ['scenario:sa', 'rule-a'],
    ]);
  });

  it('expands only the conflicting outline example and retains affected requirement links', () => {
    const result = detectGherkinBackgroundParameterShadows({
      features: [
        {
          path: 'features/outline.feature',
          featureId: 'f',
          background: [
            { factId: 'order.status', value: '<backgroundStatus>', line: 3, references: [req] },
          ],
          rules: [],
          scenarios: [
            {
              id: 'outline',
              line: 8,
              name: 'order <status>',
              references: [req],
              prerequisites: [
                { factId: 'order.status', value: '<status>', line: 9, references: [req] },
              ],
              examples: [
                { line: 14, bindings: { backgroundStatus: 'pending', status: 'paid' } },
                { line: 15, bindings: { backgroundStatus: 'pending', status: 'pending' } },
              ],
            },
          ],
        },
      ],
      linkedTargets: [req],
    });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      exampleLine: 14,
      backgroundValue: 'pending',
      scenarioValue: 'paid',
      references: [req],
    });
  });

  it('is stable for reordered input and rejects missing bindings and excessive expansion', () => {
    const base = input();
    const feature = base.features[0]!;
    const reordered = {
      features: [
        {
          ...feature,
          scenarios: [
            ...feature.scenarios,
            { ...feature.scenarios[0]!, id: 'other', line: 20 },
          ].reverse(),
        },
      ],
      linkedTargets: [req],
    };
    const expanded = {
      features: [{ ...feature, scenarios: reordered.features[0]!.scenarios.toReversed() }],
      linkedTargets: [req],
    };
    expect(detectGherkinBackgroundParameterShadows(expanded)).toEqual(
      detectGherkinBackgroundParameterShadows(reordered),
    );
    expect(() =>
      detectGherkinBackgroundParameterShadows({
        features: [{ ...base.features[0]!, background: [{ ...featureFact, value: '<missing>' }] }],
        linkedTargets: [req],
      }),
    ).toThrow();
    expect(() =>
      detectGherkinBackgroundParameterShadows({
        features: [
          {
            ...base.features[0]!,
            scenarios: [
              {
                ...base.features[0]!.scenarios[0]!,
                examples: Array(10001).fill({ line: 20, bindings: { status: 'paid' } }),
              },
            ],
          },
        ],
        linkedTargets: [req],
      }),
    ).toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { correlateGherkinRuleScope } from '../src/gherkin-rule-scope.js';

const ref = (identifier: string, line: number) => ({
  kind: 'project_requirement' as const,
  identifier,
  location: { path: 'features/orders.feature', line },
});
const target = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-7' };
const feature = {
  name: 'Orders',
  location: { path: 'features/orders.feature', line: 1 },
  references: [ref(target.identifier, 2)],
  scenarios: [
    { name: 'direct', location: { path: 'features/orders.feature', line: 3 }, references: [] },
  ],
  rules: [],
};

describe('Gherkin rule scope', () => {
  it('inherits feature references into ungrouped scenarios', () => {
    const result = correlateGherkinRuleScope({
      features: [feature],
      authorizedTargets: [target],
      inventoryComplete: true,
    });
    expect(result.resolved).toEqual([
      expect.objectContaining({ scenario: 'direct', evidenceLevel: 'model_inferred' }),
    ]);
    expect(result.resolved[0]?.contributingLocations).toEqual([ref(target.identifier, 2).location]);
  });

  it('inherits feature and rule references only into scenarios owned by that rule', () => {
    const result = correlateGherkinRuleScope({
      features: [
        {
          ...feature,
          references: [],
          scenarios: [],
          rules: [
            {
              name: 'first',
              location: { path: feature.location.path, line: 5 },
              references: [ref(target.identifier, 6)],
              scenarios: [
                {
                  name: 'Same',
                  location: { path: feature.location.path, line: 7 },
                  references: [],
                },
              ],
            },
            {
              name: 'second',
              location: { path: feature.location.path, line: 9 },
              references: [],
              scenarios: [
                {
                  name: 'Same',
                  location: { path: feature.location.path, line: 10 },
                  references: [],
                },
              ],
            },
          ],
        },
      ],
      authorizedTargets: [target],
      inventoryComplete: true,
    });
    expect(result.resolved.map((row) => [row.line, row.scenario])).toEqual([[7, 'Same']]);
    expect(result.resolved[0]?.contributingLocations).toEqual([ref(target.identifier, 6).location]);
    expect(result.missing).toEqual([]);
  });

  it('deduplicates repeated inherited and local tags while retaining all tag locations', () => {
    const result = correlateGherkinRuleScope({
      features: [
        {
          ...feature,
          references: [ref(target.identifier, 2), ref(target.identifier, 2)],
          scenarios: [
            {
              name: 'direct',
              location: { path: feature.location.path, line: 3 },
              references: [ref(target.identifier, 4)],
            },
          ],
        },
      ],
      authorizedTargets: [target],
      inventoryComplete: true,
    });
    expect(result.resolved).toHaveLength(1);
    expect(result.resolved[0]?.contributingLocations).toEqual([
      ref(target.identifier, 2).location,
      ref(target.identifier, 4).location,
    ]);
  });

  it('keeps ambiguous authorized targets unresolved with the contributing locations', () => {
    const result = correlateGherkinRuleScope({
      features: [feature],
      authorizedTargets: [target, { ...target, source: 'other-link' }],
      inventoryComplete: true,
    });
    expect(result.resolved).toEqual([]);
    expect(result.ambiguous[0]).toMatchObject({
      scenario: 'direct',
      contributingLocations: [ref(target.identifier, 2).location],
    });
  });

  it('marks absent links unknown when parent inventory is incomplete', () => {
    const missing = { ...ref('acme/roadmap/REQ-8', 12) };
    const result = correlateGherkinRuleScope({
      features: [
        {
          ...feature,
          references: [],
          scenarios: [],
          rules: [
            {
              name: 'orphaned',
              location: { path: feature.location.path, line: 11 },
              references: [],
              scenarios: [
                {
                  name: 'orphan',
                  location: { path: feature.location.path, line: 13 },
                  references: [missing],
                },
              ],
            },
          ],
        },
      ],
      authorizedTargets: [],
      inventoryComplete: false,
    });
    expect(result.missing).toEqual([
      expect.objectContaining({ status: 'unknown', contributingLocations: [missing.location] }),
    ]);
  });

  it('rejects malformed and oversized decoded records', () => {
    expect(() =>
      correlateGherkinRuleScope({
        features: [{ ...feature, location: { path: '../bad', line: 1 } }],
        authorizedTargets: [target],
        inventoryComplete: true,
      }),
    ).toThrow();
    expect(() =>
      correlateGherkinRuleScope({
        features: Array(10001).fill(feature),
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();
    expect(() =>
      correlateGherkinRuleScope({
        features: [{ ...feature, rules: undefined } as never],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();
    expect(() =>
      correlateGherkinRuleScope({
        features: [
          {
            ...feature,
            rules: [
              {
                name: 'incomplete owner',
                location: feature.location,
                scenarios: [],
              } as never,
            ],
          },
        ],
        authorizedTargets: [],
        inventoryComplete: false,
      }),
    ).toThrow();
  });
});

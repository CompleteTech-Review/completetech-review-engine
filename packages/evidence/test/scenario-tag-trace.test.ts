import { describe, expect, it } from 'vitest';
import { correlateScenarioTagTrace } from '../src/scenario-tag-trace.js';
import type { RequirementTraceReference } from '../src/requirement-trace-links.js';

const feature = (path: string, scenarioLine: number) => ({
  location: { path, line: 1 },
  tags: [{ name: '@feature', location: { path, line: 1 } }],
  rules: [
    {
      location: { path, line: 4 },
      tags: [{ name: '@rule', location: { path, line: 3 } }],
      scenarios: [
        {
          name: 'same title',
          location: { path, line: scenarioLine },
          tags: [
            { name: '@scenario', location: { path, line: scenarioLine } },
            { name: '@scenario', location: { path, line: scenarioLine } },
            { name: '@unknown', location: { path, line: scenarioLine } },
          ],
          examples: [
            {
              name: 'first group',
              location: { path, line: scenarioLine + 2 },
              tags: [{ name: '@examples', location: { path, line: scenarioLine + 1 } }],
            },
          ],
        },
      ],
    },
  ],
});

const mapping = [
  { tag: '@feature', references: [{ kind: 'issue' as const, identifier: 'acme/app#1' }] },
  {
    tag: '@rule',
    references: [{ kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1' }],
  },
  { tag: '@scenario', references: [{ kind: 'issue' as const, identifier: 'acme/app#2' }] },
  { tag: '@examples', references: [{ kind: 'issue' as const, identifier: 'acme/app#3' }] },
];

describe('scenario tag trace', () => {
  it('resolves inherited tags per example group and keeps same titles in separate features distinct', () => {
    const result = correlateScenarioTagTrace({
      features: [feature('features/a.feature', 10), feature('features/b.feature', 20)],
      tagMappings: mapping,
      linkedTargets: mapping.flatMap((entry): RequirementTraceReference[] => [...entry.references]),
      inventoryComplete: true,
    });
    expect(result.trace.resolved).toHaveLength(8);
    expect(
      result.trace.resolved.map(({ path, line, scenario }) => [path, line, scenario]),
    ).toContainEqual(['features/a.feature', 12, 'same title']);
    expect(result.unmapped).toHaveLength(2);
    expect(result.unmapped.map((entry) => entry.tag)).toEqual(['@unknown', '@unknown']);
    expect(result.trace.resolved.every((entry) => entry.evidenceLevel === 'model_inferred')).toBe(
      true,
    );
  });

  it('deduplicates repeated tags and references, while reporting conflicting mappings separately', () => {
    const result = correlateScenarioTagTrace({
      features: [feature('features/a.feature', 10)],
      tagMappings: [
        ...mapping,
        { tag: '@scenario', references: [{ kind: 'issue', identifier: 'acme/app#9' }] },
      ],
      linkedTargets: mapping.flatMap((entry): RequirementTraceReference[] => [...entry.references]),
      inventoryComplete: true,
    });
    expect(result.ambiguousMappings).toHaveLength(1);
    expect(result.ambiguousMappings[0]).toMatchObject({
      tag: '@scenario',
      path: 'features/a.feature',
    });
    expect(result.trace.resolved.some((entry) => entry.identifier === 'acme/app#2')).toBe(false);
    expect(result.trace.missing).toEqual([]);
  });

  it('preserves unknown status when the authorized target inventory is incomplete', () => {
    const result = correlateScenarioTagTrace({
      features: [feature('features/a.feature', 10)],
      tagMappings: mapping,
      linkedTargets: [],
      inventoryComplete: false,
    });
    expect(result.trace.missing.length).toBeGreaterThan(0);
    expect(result.trace.missing.every((entry) => entry.status === 'unknown')).toBe(true);
  });

  it('accepts unnamed Examples groups', () => {
    const input = feature('features/a.feature', 10);
    input.rules[0]!.scenarios[0]!.examples![0]!.name = '';
    expect(() =>
      correlateScenarioTagTrace({
        features: [input],
        tagMappings: mapping,
        linkedTargets: mapping.flatMap((entry): RequirementTraceReference[] => [
          ...entry.references,
        ]),
        inventoryComplete: true,
      }),
    ).not.toThrow();
  });

  it('rejects excessive expanded inherited tag work', () => {
    const path = 'features/fanout.feature';
    const tags = Array.from({ length: 101 }, (_, index) => ({
      name: `@feature-${index}`,
      location: { path, line: 1 },
    }));
    const scenarios = Array.from({ length: 100 }, (_, index) => ({
      name: `scenario ${index}`,
      location: { path, line: index + 2 },
      tags: [],
    }));
    expect(() =>
      correlateScenarioTagTrace({
        features: [{ location: { path, line: 1 }, tags, scenarios }],
        tagMappings: [],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid scenario tag trace input');
  });

  it('rejects excessive ambiguous candidate expansion', () => {
    const path = 'features/ambiguous.feature';
    const scenarios = Array.from({ length: 101 }, (_, index) => ({
      name: `scenario ${index}`,
      location: { path, line: index + 2 },
      tags: [],
    }));
    const references = Array.from({ length: 101 }, (_, index) => ({
      kind: 'issue' as const,
      identifier: `acme/app#${index}`,
    }));
    expect(() =>
      correlateScenarioTagTrace({
        features: [
          {
            location: { path, line: 1 },
            tags: [{ name: '@ambiguous', location: { path, line: 1 } }],
            scenarios,
          },
        ],
        tagMappings: [{ tag: '@ambiguous', references }],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid scenario tag trace input');
  });

  it('rejects oversized and malformed normalized input', () => {
    expect(() =>
      correlateScenarioTagTrace({
        features: [
          {
            ...feature('features/a.feature', 10),
            tags: Array(10001).fill({
              name: '@x',
              location: { path: 'features/a.feature', line: 1 },
            }),
          },
        ],
        tagMappings: [],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();
    expect(() =>
      correlateScenarioTagTrace({
        features: [{ ...feature('../escape.feature', 10) }],
        tagMappings: [],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();
  });
});

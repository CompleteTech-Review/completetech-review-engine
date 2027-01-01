import { describe, expect, it } from 'vitest';
import {
  traceGherkinRuleTagInheritance,
  type GherkinTagSnapshot,
} from '../src/gherkin-rule-tag-inheritance.js';

const at = (line: number) => ({ path: 'features/cart.feature', line });
const tag = (name: string, line: number) => ({ name, location: at(line) });
const ref = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1' };
const feature = (
  ruleTags: string[],
  scenarioTags: string[] = [],
  blockTags: string[] = [],
  complete = true,
): GherkinTagSnapshot => ({
  complete,
  features: [
    {
      path: 'features/cart.feature',
      tags: [],
      rules: [
        {
          id: 'checkout',
          tags: ruleTags.map((name, i) => tag(name, i + 2)),
          scenarios: [
            {
              id: 'scenario-1',
              name: 'Checkout',
              location: at(10),
              tags: scenarioTags.map((name, i) => tag(name, i + 10)),
              examples: [
                {
                  id: 'rows',
                  name: 'Rows',
                  location: at(15),
                  tags: blockTags.map((name, i) => tag(name, i + 15)),
                },
              ],
            },
          ],
        },
      ],
    },
  ],
});
const trace = (
  before: GherkinTagSnapshot,
  after: GherkinTagSnapshot,
  tagMappings = [{ tag: '@REQ-1', references: [ref] }],
) => traceGherkinRuleTagInheritance({ before, after, tagMappings });

describe('Gherkin rule tag inheritance loss', () => {
  it('reports lost rule links with their prior rule source and the affected scenario and block', () => {
    const result = trace(feature(['@REQ-1']), feature([]));
    expect(result.losses).toHaveLength(2);
    expect(result.losses.map((loss) => loss.blockId ?? null)).toEqual([null, 'rows']);
    expect(result.losses[0]).toMatchObject({
      scenarioId: 'scenario-1',
      path: 'features/cart.feature',
      line: 10,
      identifier: ref.identifier,
      evidenceLevel: 'model_inferred',
      priorSources: [{ scope: 'rule', tag: '@REQ-1', ruleId: 'checkout' }],
    });
    expect(result.losses[1]?.line).toBe(15);
  });
  it('suppresses loss when a feature, scenario, or block tag still supplies the same link', () => {
    expect(trace(feature(['@REQ-1']), feature([], ['@REQ-1'], ['@REQ-1'])).losses).toEqual([]);
    expect(trace(feature(['@REQ-1']), feature(['@REQ-1'])).losses).toEqual([]);
  });
  it('resolves multiple links from feature and rule scopes independently', () => {
    const req2 = { kind: 'issue' as const, identifier: 'acme/cart#2' };
    const before: GherkinTagSnapshot = {
      complete: true,
      features: [
        {
          path: 'features/cart.feature',
          tags: [tag('@feature', 1)],
          rules: [
            {
              id: 'checkout',
              tags: [tag('@REQ-1', 2), tag('@second', 3)],
              scenarios: [{ id: 'scenario-1', name: 'Checkout', location: at(10), tags: [] }],
            },
          ],
        },
      ],
    };
    const after: GherkinTagSnapshot = {
      complete: true,
      features: [
        {
          path: 'features/cart.feature',
          tags: [tag('@feature', 1)],
          rules: [
            {
              id: 'checkout',
              tags: [tag('@second', 3)],
              scenarios: [{ id: 'scenario-1', name: 'Checkout', location: at(10), tags: [] }],
            },
          ],
        },
      ],
    };
    const result = trace(before, after, [
      { tag: '@feature', references: [ref] },
      { tag: '@REQ-1', references: [ref] },
      { tag: '@second', references: [req2] },
    ]);
    expect(result.losses).toEqual([]);
    const lostFeature = trace(
      before,
      {
        ...after,
        features: [{ ...after.features[0]!, tags: [], rules: after.features[0]!.rules }],
      },
      [
        { tag: '@feature', references: [ref] },
        { tag: '@REQ-1', references: [ref] },
        { tag: '@second', references: [req2] },
      ],
    );
    expect(lostFeature.losses).toHaveLength(1);
    expect(lostFeature.losses[0]?.identifier).toBe(ref.identifier);
    expect(lostFeature.losses[0]?.priorSources).toContainEqual(
      expect.objectContaining({ scope: 'feature', tag: '@feature' }),
    );
  });
  it('tracks the same scenario identity when it moves between rules and keeps same names separate', () => {
    const before: GherkinTagSnapshot = {
      complete: true,
      features: [
        {
          path: 'features/cart.feature',
          tags: [],
          rules: [
            {
              id: 'a',
              tags: [tag('@REQ-1', 2)],
              scenarios: [{ id: 'moving', name: 'same', location: at(5), tags: [] }],
            },
            {
              id: 'b',
              tags: [],
              scenarios: [{ id: 'other', name: 'same', location: at(8), tags: [] }],
            },
          ],
        },
      ],
    };
    const after: GherkinTagSnapshot = {
      complete: true,
      features: [
        {
          path: 'features/cart.feature',
          tags: [],
          rules: [
            { id: 'a', tags: [tag('@REQ-1', 2)], scenarios: [] },
            {
              id: 'b',
              tags: [],
              scenarios: [
                { id: 'moving', name: 'same', location: at(12), tags: [] },
                { id: 'other', name: 'same', location: at(14), tags: [] },
              ],
            },
          ],
        },
      ],
    };
    expect(trace(before, after).losses).toHaveLength(1);
    expect(trace(before, after).losses[0]).toMatchObject({
      scenarioId: 'moving',
      path: 'features/cart.feature',
      line: 12,
    });
  });
  it('deduplicates repeated tags and references, and suppresses ambiguous mappings', () => {
    const duplicated = feature(['@REQ-1', '@REQ-1']);
    const lost = trace(duplicated, feature([]));
    expect(lost.losses).toHaveLength(2);
    expect(lost.losses[0]?.priorSources).toHaveLength(2);
    const ambiguous = trace(feature(['@REQ-1']), feature([], ['@REQ-1']), [
      { tag: '@REQ-1', references: [ref, { kind: 'issue', identifier: 'acme/cart#2' }] },
    ]);
    expect(ambiguous.losses).toEqual([]);
  });
  it('reports duplicate stable identities as ambiguous and makes no loss claim', () => {
    const before = feature(['@REQ-1']);
    const after: GherkinTagSnapshot = {
      complete: true,
      features: [
        {
          path: 'features/cart.feature',
          tags: [],
          rules: [
            {
              id: 'checkout',
              tags: [],
              scenarios: [
                { id: 'scenario-1', name: 'Checkout', location: at(10), tags: [] },
                { id: 'scenario-1', name: 'Checkout copy', location: at(20), tags: [] },
              ],
            },
          ],
        },
      ],
    };
    expect(trace(before, after).losses).toEqual([]);
    expect(trace(before, after).ambiguousIdentities.map((row) => row.side)).toEqual(['after']);
  });
  it('withholds losses when the after inventory is incomplete', () => {
    expect(trace(feature(['@REQ-1']), feature([], [], [], false)).losses).toEqual([]);
    expect(trace(feature(['@REQ-1']), feature([], [], [], false)).complete).toBe(false);
  });
});

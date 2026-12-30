import { describe, expect, it } from 'vitest';
import {
  detectGherkinExamplesTagLoss,
  GHERKIN_EXAMPLES_TAG_LOSS_VERSION,
  type GherkinExampleGroupPair,
} from '../src/gherkin-examples-tag-loss.js';
import { correlateScenarioTagTrace, type ScenarioTagFeature } from '../src/scenario-tag-trace.js';
import type { RequirementTraceReference } from '../src/requirement-trace-links.js';

const mappings = [
  { tag: '@req-1', references: [{ kind: 'issue' as const, identifier: 'acme/app#1' }] },
  {
    tag: '@req-2',
    references: [{ kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-2' }],
  },
  { tag: '@req-1-alias', references: [{ kind: 'issue' as const, identifier: 'acme/app#1' }] },
];
const linkedTargets = [
  { kind: 'issue' as const, identifier: 'acme/app#1' },
  { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-2' },
];

const trace = (
  features: readonly ScenarioTagFeature[],
  extraMappings: readonly {
    tag: string;
    references: readonly RequirementTraceReference[];
  }[] = [],
  targets = linkedTargets,
  inventoryComplete = true,
) =>
  correlateScenarioTagTrace({
    features,
    tagMappings: [...mappings, ...extraMappings],
    linkedTargets: targets,
    inventoryComplete,
  });

describe('gherkin examples tag loss', () => {
  it('reports loss when an Examples block loses its only effective tag while another block still covers the requirement', () => {
    const path = 'features/checkout.feature';
    const previous = trace([
      {
        location: { path, line: 1 },
        tags: [],
        scenarios: [
          {
            name: 'Discount calculation',
            location: { path, line: 3 },
            tags: [],
            examples: [
              {
                name: 'standard',
                location: { path, line: 8 },
                tags: [
                  { name: '@req-1', location: { path, line: 7 } },
                  { name: '@req-1-alias', location: { path, line: 7 } },
                ],
              },
              {
                name: 'vip',
                location: { path, line: 14 },
                tags: [{ name: '@req-1', location: { path, line: 13 } }],
              },
            ],
          },
        ],
      },
    ]);
    const current = trace([
      {
        location: { path, line: 1 },
        tags: [],
        scenarios: [
          {
            name: 'Discount calculation',
            location: { path, line: 3 },
            tags: [],
            examples: [
              {
                name: 'standard',
                location: { path, line: 8 },
                tags: [{ name: '@req-2', location: { path, line: 7 } }],
              },
              {
                name: 'vip',
                location: { path, line: 14 },
                tags: [{ name: '@req-1', location: { path, line: 13 } }],
              },
            ],
          },
        ],
      },
    ]);

    const pairs: GherkinExampleGroupPair[] = [
      {
        outlineKey: 'outline-discount',
        groupKey: 'examples-standard',
        previous: { location: { path, line: 8 } },
        current: { location: { path, line: 8 } },
      },
      {
        outlineKey: 'outline-discount',
        groupKey: 'examples-vip',
        previous: { location: { path, line: 14 } },
        current: { location: { path, line: 14 } },
      },
    ];

    const result = detectGherkinExamplesTagLoss({ previous, current, pairs });
    expect(result.version).toBe(GHERKIN_EXAMPLES_TAG_LOSS_VERSION);
    expect(result.removedGroups).toEqual([]);
    expect(result.ambiguousIdentities).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.losses).toEqual([
      {
        outlineKey: 'outline-discount',
        groupKey: 'examples-standard',
        kind: 'issue',
        identifier: 'acme/app#1',
        previousLocation: { path, line: 8 },
        currentLocation: { path, line: 8 },
        stillCoveredByOutline: true,
        otherCoveringGroups: [{ groupKey: 'examples-vip', location: { path, line: 14 } }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('respects inherited tags when a requirement tag is moved intact to the feature', () => {
    const path = 'features/feature-tag.feature';
    const previous = trace([
      {
        location: { path, line: 1 },
        tags: [],
        scenarios: [
          {
            name: 'Login',
            location: { path, line: 3 },
            tags: [],
            examples: [
              {
                name: 'valid',
                location: { path, line: 8 },
                tags: [{ name: '@req-1', location: { path, line: 7 } }],
              },
            ],
          },
        ],
      },
    ]);
    const current = trace([
      {
        location: { path, line: 1 },
        tags: [{ name: '@req-1', location: { path, line: 1 } }],
        scenarios: [
          {
            name: 'Login',
            location: { path, line: 4 },
            tags: [],
            examples: [
              {
                name: 'valid',
                location: { path, line: 9 },
                tags: [],
              },
            ],
          },
        ],
      },
    ]);

    const result = detectGherkinExamplesTagLoss({
      previous,
      current,
      pairs: [
        {
          outlineKey: 'outline-login',
          groupKey: 'examples-valid',
          previous: { location: { path, line: 8 } },
          current: { location: { path, line: 9 } },
        },
      ],
    });
    expect(result.losses).toEqual([]);
    expect(result.removedGroups).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.ambiguousIdentities).toEqual([]);
  });

  it('keeps two same-titled outlines distinct using caller-supplied keys and source locations', () => {
    const path = 'features/duplicates.feature';
    const previous = trace([
      {
        location: { path, line: 1 },
        tags: [],
        scenarios: [
          {
            name: 'Same title',
            location: { path, line: 3 },
            tags: [],
            examples: [
              {
                name: 'rows',
                location: { path, line: 8 },
                tags: [{ name: '@req-1', location: { path, line: 7 } }],
              },
            ],
          },
          {
            name: 'Same title',
            location: { path, line: 20 },
            tags: [],
            examples: [
              {
                name: 'rows',
                location: { path, line: 25 },
                tags: [{ name: '@req-1', location: { path, line: 24 } }],
              },
            ],
          },
        ],
      },
    ]);
    const current = trace([
      {
        location: { path, line: 1 },
        tags: [],
        scenarios: [
          {
            name: 'Same title',
            location: { path, line: 3 },
            tags: [],
            examples: [
              {
                name: 'rows',
                location: { path, line: 8 },
                tags: [],
              },
            ],
          },
          {
            name: 'Same title',
            location: { path, line: 20 },
            tags: [],
            examples: [
              {
                name: 'rows',
                location: { path, line: 25 },
                tags: [{ name: '@req-1', location: { path, line: 24 } }],
              },
            ],
          },
        ],
      },
    ]);

    const result = detectGherkinExamplesTagLoss({
      previous,
      current,
      pairs: [
        {
          outlineKey: 'outline-first',
          groupKey: 'rows',
          previous: { location: { path, line: 8 } },
          current: { location: { path, line: 8 } },
        },
        {
          outlineKey: 'outline-second',
          groupKey: 'rows',
          previous: { location: { path, line: 25 } },
          current: { location: { path, line: 25 } },
        },
      ],
    });
    expect(result.losses).toEqual([
      {
        outlineKey: 'outline-first',
        groupKey: 'rows',
        kind: 'issue',
        identifier: 'acme/app#1',
        previousLocation: { path, line: 8 },
        currentLocation: { path, line: 8 },
        stillCoveredByOutline: false,
        otherCoveringGroups: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports removed groups separately with deduplicated lost references', () => {
    const path = 'features/removed.feature';
    const previous = trace([
      {
        location: { path, line: 1 },
        tags: [],
        scenarios: [
          {
            name: 'Billing',
            location: { path, line: 3 },
            tags: [],
            examples: [
              {
                name: 'legacy',
                location: { path, line: 8 },
                tags: [
                  { name: '@req-1', location: { path, line: 7 } },
                  { name: '@req-1-alias', location: { path, line: 7 } },
                ],
              },
            ],
          },
        ],
      },
    ]);
    const current = trace([{ location: { path, line: 1 }, tags: [], scenarios: [] }]);

    const result = detectGherkinExamplesTagLoss({
      previous,
      current,
      pairs: [
        {
          outlineKey: 'outline-billing',
          groupKey: 'examples-legacy',
          previous: { location: { path, line: 8 } },
        },
      ],
    });
    expect(result.losses).toEqual([]);
    expect(result.removedGroups).toEqual([
      {
        outlineKey: 'outline-billing',
        groupKey: 'examples-legacy',
        previousLocation: { path, line: 8 },
        lostReferences: [{ kind: 'issue', identifier: 'acme/app#1' }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports unresolved references and suppresses false loss when current target or mapping is unresolved', () => {
    const path = 'features/unresolved.feature';
    const previous = trace([
      {
        location: { path, line: 1 },
        tags: [],
        scenarios: [
          {
            name: 'Audit',
            location: { path, line: 3 },
            tags: [],
            examples: [
              {
                name: 'a',
                location: { path, line: 8 },
                tags: [{ name: '@req-1', location: { path, line: 7 } }],
              },
              {
                name: 'b',
                location: { path, line: 14 },
                tags: [{ name: '@req-2', location: { path, line: 13 } }],
              },
            ],
          },
        ],
      },
    ]);
    const current = trace(
      [
        {
          location: { path, line: 1 },
          tags: [],
          scenarios: [
            {
              name: 'Audit',
              location: { path, line: 3 },
              tags: [],
              examples: [
                {
                  name: 'a',
                  location: { path, line: 8 },
                  tags: [
                    { name: '@req-1', location: { path, line: 7 } },
                    { name: '@unknown', location: { path, line: 7 } },
                  ],
                },
                {
                  name: 'b',
                  location: { path, line: 14 },
                  tags: [{ name: '@req-2', location: { path, line: 13 } }],
                },
              ],
            },
          ],
        },
      ],
      [{ tag: '@req-2', references: [{ kind: 'issue', identifier: 'acme/app#99' }] }],
      [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
      false,
    );

    const result = detectGherkinExamplesTagLoss({
      previous,
      current,
      pairs: [
        {
          outlineKey: 'outline-audit',
          groupKey: 'a',
          previous: { location: { path, line: 8 } },
          current: { location: { path, line: 8 } },
        },
        {
          outlineKey: 'outline-audit',
          groupKey: 'b',
          previous: { location: { path, line: 14 } },
          current: { location: { path, line: 14 } },
        },
      ],
    });
    expect(result.losses).toEqual([]);
    expect(result.unresolved).toEqual([
      {
        phase: 'current',
        outlineKey: 'outline-audit',
        groupKey: 'a',
        location: { path, line: 8 },
        reason: 'unknown',
        kind: 'issue',
        identifier: 'acme/app#1',
      },
      {
        phase: 'current',
        outlineKey: 'outline-audit',
        groupKey: 'a',
        location: { path, line: 8 },
        reason: 'unmapped',
        tag: '@unknown',
      },
      {
        phase: 'current',
        outlineKey: 'outline-audit',
        groupKey: 'b',
        location: { path, line: 14 },
        reason: 'ambiguous_mapping',
        tag: '@req-2',
      },
    ]);
  });

  it('produces identical deterministic output for reordered inputs', () => {
    const path = 'features/order.feature';
    const makeTrace = (reverse: boolean) => {
      const examples = [
        {
          name: 'first',
          location: { path, line: 8 },
          tags: [{ name: '@req-1', location: { path, line: 7 } }],
        },
        {
          name: 'second',
          location: { path, line: 14 },
          tags: [{ name: '@req-1', location: { path, line: 13 } }],
        },
      ];
      return trace([
        {
          location: { path, line: 1 },
          tags: [],
          scenarios: [
            {
              name: 'Order',
              location: { path, line: 3 },
              tags: [],
              examples: reverse ? [...examples].reverse() : examples,
            },
          ],
        },
      ]);
    };
    const makeCurrent = () =>
      trace([
        {
          location: { path, line: 1 },
          tags: [],
          scenarios: [
            {
              name: 'Order',
              location: { path, line: 3 },
              tags: [],
              examples: [
                { name: 'second', location: { path, line: 14 }, tags: [] },
                { name: 'first', location: { path, line: 8 }, tags: [] },
              ],
            },
          ],
        },
      ]);

    const pairsA: GherkinExampleGroupPair[] = [
      {
        outlineKey: 'outline-order',
        groupKey: 'first',
        previous: { location: { path, line: 8 } },
        current: { location: { path, line: 8 } },
      },
      {
        outlineKey: 'outline-order',
        groupKey: 'second',
        previous: { location: { path, line: 14 } },
        current: { location: { path, line: 14 } },
      },
    ];
    const r1 = detectGherkinExamplesTagLoss({
      previous: makeTrace(false),
      current: makeCurrent(),
      pairs: pairsA,
    });
    const r2 = detectGherkinExamplesTagLoss({
      previous: makeTrace(true),
      current: makeCurrent(),
      pairs: [...pairsA].reverse(),
    });
    expect(r1).toEqual(r2);
    expect(r1.losses.map((loss) => loss.groupKey)).toEqual(['first', 'second']);
  });

  it('flags ambiguous pair keys and duplicate locations without inferring pairing', () => {
    const path = 'features/ambiguous.feature';
    const previous = trace([
      {
        location: { path, line: 1 },
        tags: [],
        scenarios: [
          {
            name: 'Ambiguous',
            location: { path, line: 3 },
            tags: [],
            examples: [
              {
                name: 'g1',
                location: { path, line: 8 },
                tags: [{ name: '@req-1', location: { path, line: 7 } }],
              },
            ],
          },
        ],
      },
    ]);
    const current = trace([
      {
        location: { path, line: 1 },
        tags: [],
        scenarios: [
          {
            name: 'Ambiguous',
            location: { path, line: 3 },
            tags: [],
            examples: [{ name: 'g1', location: { path, line: 8 }, tags: [] }],
          },
        ],
      },
    ]);

    const result = detectGherkinExamplesTagLoss({
      previous,
      current,
      pairs: [
        {
          outlineKey: 'o1',
          groupKey: 'g1',
          previous: { location: { path, line: 8 } },
          current: { location: { path, line: 8 } },
        },
        {
          outlineKey: 'o1',
          groupKey: 'g1',
          previous: { location: { path, line: 8 } },
          current: { location: { path, line: 8 } },
        },
      ],
    });
    expect(result.losses).toEqual([]);
    expect(result.ambiguousIdentities.map((entry) => entry.reason)).toEqual([
      'duplicate_current_location',
      'duplicate_current_location',
      'duplicate_pair_key',
      'duplicate_pair_key',
      'duplicate_previous_location',
      'duplicate_previous_location',
    ]);
  });

  it('rejects oversized inputs and malformed paths', () => {
    const empty = trace([]);
    const oversizedPairs: GherkinExampleGroupPair[] = Array.from({ length: 10_001 }, (_, i) => ({
      outlineKey: `o-${i}`,
      groupKey: `g-${i}`,
      previous: { location: { path: 'features/a.feature', line: i + 1 } },
    }));
    expect(() =>
      detectGherkinExamplesTagLoss({ previous: empty, current: empty, pairs: oversizedPairs }),
    ).toThrow('Invalid gherkin examples tag loss input');

    expect(() =>
      detectGherkinExamplesTagLoss({
        previous: empty,
        current: empty,
        pairs: [
          {
            outlineKey: 'o1',
            groupKey: 'g1',
            previous: { location: { path: '../escape.feature', line: 1 } },
          },
        ],
      }),
    ).toThrow('Invalid gherkin examples tag loss input');
  });
});

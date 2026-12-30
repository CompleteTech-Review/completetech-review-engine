import { describe, expect, it } from 'vitest';
import {
  detectGherkinOutlineEmptyExamples,
  type GherkinOutlineEmptyExamplesInventory,
} from '../src/gherkin-outline-empty-examples.js';

const ref = { kind: 'issue' as const, identifier: 'acme/shop#42' };
const populated: GherkinOutlineEmptyExamplesInventory = {
  inventoryComplete: true,
  parseComplete: true,
  expansionComplete: true,
  linkedTargets: [ref],
  outlines: [
    {
      key: 'checkout',
      path: 'features/shop.feature',
      line: 10,
      name: 'checkout works',
      references: [ref],
      examples: [
        { line: 20, name: 'cards', references: [], rows: [{ line: 22 }, { line: 23 }] },
        { line: 30, name: 'cash', references: [], rows: [{ line: 32 }] },
      ],
    },
  ],
};
const empty = (base = populated): GherkinOutlineEmptyExamplesInventory => ({
  ...base,
  outlines: base.outlines.map((outline) => ({
    ...outline,
    examples: outline.examples.map((block) => ({ ...block, rows: [] })),
  })),
});

describe('gherkin outline empty examples', () => {
  it('reports the loss of the last data row across multiple Examples blocks', () => {
    const current = empty();
    expect(detectGherkinOutlineEmptyExamples({ previous: populated, current })).toEqual({
      version: '1.0.0',
      status: 'complete',
      findings: [
        {
          outlineKey: 'checkout',
          references: [ref],
          previousLocation: { path: 'features/shop.feature', line: 10, scenario: 'checkout works' },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('keeps a linked outline covered when a second Examples block survives or rows move', () => {
    const survivor = {
      ...populated,
      outlines: [
        {
          ...populated.outlines[0]!,
          examples: [{ ...populated.outlines[0]!.examples[1]!, line: 80, rows: [{ line: 82 }] }],
        },
      ],
    };
    expect(
      detectGherkinOutlineEmptyExamples({ previous: populated, current: survivor }).findings,
    ).toEqual([]);
  });

  it('does not report an outline that was already empty or an unrelated same-title outline', () => {
    const alreadyEmpty = empty();
    const added = { ...alreadyEmpty, outlines: [{ ...alreadyEmpty.outlines[0]!, key: 'other' }] };
    expect(
      detectGherkinOutlineEmptyExamples({ previous: alreadyEmpty, current: empty(added) }).findings,
    ).toEqual([]);
    expect(
      detectGherkinOutlineEmptyExamples({
        previous: populated,
        current: empty({
          ...populated,
          outlines: [{ ...populated.outlines[0]!, key: 'replacement' }],
        }),
      }).findings,
    ).toEqual([]);
  });

  it('withholds losses when parsing or dynamic expansion is incomplete', () => {
    for (const current of [
      { ...empty(), parseComplete: false },
      { ...empty(), expansionComplete: false },
    ])
      expect(detectGherkinOutlineEmptyExamples({ previous: populated, current })).toMatchObject({
        status: 'incomplete',
        findings: [],
      });
  });

  it('withholds losses when authorized links are ambiguous', () => {
    const ambiguous = {
      ...populated,
      linkedTargets: [
        { ...ref, source: 'issue-link' },
        { ...ref, source: 'project-field' },
      ],
    };
    expect(
      detectGherkinOutlineEmptyExamples({ previous: ambiguous, current: empty(ambiguous) }),
    ).toMatchObject({ status: 'incomplete', findings: [] });
  });
});

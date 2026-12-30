import { describe, expect, it } from 'vitest';
import {
  detectScenarioExampleRowLoss,
  type ScenarioExampleInventory,
} from '../src/scenario-example-row-loss.js';

const before: ScenarioExampleInventory = {
  expansionComplete: true,
  inventoryComplete: true,
  outlines: [
    {
      key: 'checkout',
      path: 'features/checkout.feature',
      line: 10,
      name: 'checkout succeeds',
      references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
      examples: [
        {
          key: 'cards',
          line: 20,
          name: 'cards',
          references: [],
          rows: [
            { key: 'visa', line: 22 },
            { key: 'amex', line: 23 },
          ],
        },
        { key: 'cash', line: 30, references: [], rows: [{ key: 'cash', line: 32 }] },
      ],
    },
  ],
  linkedTargets: [{ kind: 'issue', identifier: 'acme/shop#42' }],
};

describe('scenario example row loss', () => {
  it('compares each requirement independently when outline or block tags change', () => {
    const extra = { kind: 'issue' as const, identifier: 'acme/shop#43' };
    const targets = [...before.linkedTargets, extra];
    const withOutlineTag: ScenarioExampleInventory = {
      ...before,
      linkedTargets: targets,
      outlines: [
        { ...before.outlines[0]!, references: [...before.outlines[0]!.references, extra] },
      ],
    };
    const withBlockTag: ScenarioExampleInventory = {
      ...before,
      linkedTargets: targets,
      outlines: [
        {
          ...before.outlines[0]!,
          examples: [
            { ...before.outlines[0]!.examples[0]!, references: [extra] },
            before.outlines[0]!.examples[1]!,
          ],
        },
      ],
    };
    for (const current of [withOutlineTag, withBlockTag]) {
      expect(detectScenarioExampleRowLoss({ previous: before, current })).toMatchObject({
        status: 'complete',
        losses: [],
      });
    }
    const moved: ScenarioExampleInventory = {
      ...withOutlineTag,
      outlines: [{ ...withOutlineTag.outlines[0]!, references: [extra] }],
    };
    const result = detectScenarioExampleRowLoss({ previous: withOutlineTag, current: moved });
    expect(result.status).toBe('complete');
    expect(result.losses).toHaveLength(3);
    expect(result.losses.map((loss) => loss.references)).toEqual(
      Array.from({ length: 3 }, () => [{ kind: 'issue', identifier: 'acme/shop#42' }]),
    );
  });

  it('reports lost rows with prior location, ignoring line and order changes', () => {
    const current: ScenarioExampleInventory = {
      ...before,
      outlines: [
        {
          ...before.outlines[0]!,
          line: 100,
          examples: [
            { ...before.outlines[0]!.examples[1]!, line: 120, rows: [{ key: 'cash', line: 122 }] },
            {
              ...before.outlines[0]!.examples[0]!,
              line: 110,
              rows: [{ key: 'visa', line: 112 }],
            },
          ],
        },
      ],
    };
    const result = detectScenarioExampleRowLoss({ previous: before, current });
    expect(result.losses).toEqual([
      expect.objectContaining({
        outlineKey: 'checkout',
        examplesKey: 'cards',
        exampleKey: 'amex',
        previousLocation: {
          path: 'features/checkout.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 23,
          scenario: 'checkout succeeds',
          examplesName: 'cards',
        },
      }),
    ]);
    expect(result.status).toBe('complete');
  });

  it('does not match a retained key in a different outline or Examples block', () => {
    const current: ScenarioExampleInventory = {
      ...before,
      outlines: [
        {
          ...before.outlines[0]!,
          examples: [
            { ...before.outlines[0]!.examples[1]!, rows: [{ key: 'visa', line: 34 }] },
            { ...before.outlines[0]!.examples[0]!, rows: [] },
          ],
        },
        {
          ...before.outlines[0]!,
          key: 'refund',
          line: 40,
          examples: [
            { key: 'refund-cases', line: 45, references: [], rows: [{ key: 'amex', line: 47 }] },
          ],
        },
      ],
    };
    const result = detectScenarioExampleRowLoss({ previous: before, current });
    expect(
      result.losses.map((loss) => [loss.outlineKey, loss.examplesKey, loss.exampleKey]),
    ).toEqual([
      ['checkout', 'cards', 'amex'],
      ['checkout', 'cards', 'visa'],
      ['checkout', 'cash', 'cash'],
    ]);
  });

  it('returns inconclusive for incomplete inventories or expansions', () => {
    const changed: ScenarioExampleInventory = {
      ...before,
      outlines: [],
    };
    expect(
      detectScenarioExampleRowLoss({
        previous: before,
        current: { ...changed, inventoryComplete: false },
      }),
    ).toMatchObject({ status: 'incomplete', losses: [] });
    expect(
      detectScenarioExampleRowLoss({
        previous: before,
        current: { ...changed, expansionComplete: false },
      }),
    ).toMatchObject({ status: 'incomplete', losses: [] });
  });

  it('withholds confirmed losses for ambiguous targets and rejects duplicate row identities', () => {
    const ambiguous = {
      ...before,
      linkedTargets: [
        { kind: 'issue' as const, identifier: 'acme/shop#42', source: 'issue-link' },
        { kind: 'issue' as const, identifier: 'acme/shop#42', source: 'project-field' },
      ],
    };
    expect(
      detectScenarioExampleRowLoss({
        previous: ambiguous,
        current: { ...ambiguous, outlines: [] },
      }),
    ).toMatchObject({ status: 'incomplete', losses: [] });
    expect(() =>
      detectScenarioExampleRowLoss({
        previous: before,
        current: {
          ...before,
          outlines: [
            {
              ...before.outlines[0]!,
              examples: [
                {
                  ...before.outlines[0]!.examples[0]!,
                  rows: [
                    { key: 'visa', line: 1 },
                    { key: 'visa', line: 2 },
                  ],
                },
              ],
            },
          ],
        },
      }),
    ).toThrow();
  });
});

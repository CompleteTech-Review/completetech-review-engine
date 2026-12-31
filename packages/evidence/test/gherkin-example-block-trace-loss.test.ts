import { describe, expect, it } from 'vitest';
import {
  detectGherkinExampleBlockTraceLoss,
  type GherkinExampleBlockTraceInventory,
} from '../src/gherkin-example-block-trace-loss.js';

const ref = { kind: 'issue' as const, identifier: 'acme/shop#42' };
const target = { ...ref, source: 'issue-link' };
const inventory = (
  overrides: Partial<GherkinExampleBlockTraceInventory> = {},
): GherkinExampleBlockTraceInventory => ({
  inventoryComplete: true,
  authorizedTargets: [target],
  outlines: [
    {
      key: 'checkout',
      outline: {
        path: 'features/checkout.feature',
        line: 10,
        name: 'checkout',
        references: [ref],
        steps: [{ line: 11, text: 'pay <method>', placeholders: ['method'] }],
        examples: [
          {
            line: 20,
            name: 'card payments',
            headers: ['method'],
            rows: [
              { line: 21, cells: ['visa'] },
              { line: 22, cells: ['amex'] },
            ],
          },
          {
            line: 30,
            name: 'cash payments',
            headers: ['method'],
            rows: [{ line: 31, cells: ['cash'] }],
          },
        ],
      },
      examples: [{ key: 'cards' }, { key: 'cash' }],
    },
  ],
  ...overrides,
});

describe('gherkin example block trace loss', () => {
  it('reports a malformed final row against only its own block and preserves the sibling count', () => {
    const before = inventory();
    const outline = before.outlines[0]!;
    const after = inventory({
      outlines: [
        {
          ...outline,
          outline: {
            ...outline.outline,
            examples: [
              {
                ...outline.outline.examples[0]!,
                rows: [
                  { line: 21, cells: ['visa'] },
                  { line: 22, cells: [] },
                ],
              },
              outline.outline.examples[1]!,
            ],
          },
        },
      ],
    });
    expect(detectGherkinExampleBlockTraceLoss({ previous: before, current: after })).toMatchObject({
      status: 'complete',
      losses: [{ examplesKey: 'cards', requirement: ref, beforeUsableRows: 2, afterUsableRows: 1 }],
    });
  });

  it('matches reordered blocks by stable caller keys', () => {
    const before = inventory();
    const outline = before.outlines[0]!;
    const after = inventory({
      outlines: [
        {
          ...outline,
          examples: [{ key: 'cash' }, { key: 'cards' }],
          outline: { ...outline.outline, examples: [...outline.outline.examples].reverse() },
        },
      ],
    });
    expect(detectGherkinExampleBlockTraceLoss({ previous: before, current: after })).toMatchObject({
      status: 'complete',
      losses: [],
    });
  });

  it('combines inherited and block references and rejects unauthorized or incomplete targets', () => {
    const before = inventory();
    const outline = before.outlines[0]!;
    const local = { kind: 'project_requirement' as const, identifier: 'acme/spec#checkout' };
    const changed = inventory({
      authorizedTargets: [...before.authorizedTargets, { ...local, source: 'project-field' }],
      outlines: [
        {
          ...outline,
          outline: {
            ...outline.outline,
            examples: [
              {
                ...outline.outline.examples[0]!,
                references: [local],
              },
              outline.outline.examples[1]!,
            ],
          },
        },
      ],
    });
    const beforeWithBothRefs = changed;
    const after = inventory({
      authorizedTargets: changed.authorizedTargets,
      outlines: [
        {
          ...outline,
          outline: {
            ...outline.outline,
            examples: [
              {
                ...outline.outline.examples[0]!,
                references: [local],
                rows: [
                  { line: 21, cells: [] },
                  { line: 22, cells: [] },
                ],
              },
              outline.outline.examples[1]!,
            ],
          },
        },
      ],
    });
    expect(
      detectGherkinExampleBlockTraceLoss({ previous: beforeWithBothRefs, current: after }).losses,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          examplesKey: 'cards',
          requirement: ref,
          beforeUsableRows: 2,
          afterUsableRows: 0,
        }),
        expect.objectContaining({
          examplesKey: 'cards',
          requirement: local,
          beforeUsableRows: 2,
          afterUsableRows: 0,
        }),
      ]),
    );
    expect(
      detectGherkinExampleBlockTraceLoss({
        previous: before,
        current: inventory({ authorizedTargets: [] }),
      }),
    ).toMatchObject({ status: 'incomplete', losses: [] });
    expect(
      detectGherkinExampleBlockTraceLoss({
        previous: before,
        current: inventory({ inventoryComplete: false }),
      }),
    ).toMatchObject({ status: 'incomplete', losses: [] });
  });

  it('returns inconclusive when a stable block identity is duplicated or its binding coordinate is ambiguous', () => {
    const before = inventory();
    const outline = before.outlines[0]!;
    expect(
      detectGherkinExampleBlockTraceLoss({
        previous: before,
        current: inventory({
          outlines: [{ ...outline, examples: [{ key: 'cards' }, { key: 'cards' }] }],
        }),
      }),
    ).toMatchObject({ status: 'incomplete', losses: [] });
    expect(
      detectGherkinExampleBlockTraceLoss({
        previous: before,
        current: inventory({
          outlines: [
            {
              ...outline,
              outline: {
                ...outline.outline,
                examples: [
                  outline.outline.examples[0]!,
                  { ...outline.outline.examples[1]!, line: 20 },
                ],
              },
            },
          ],
        }),
      }),
    ).toMatchObject({ status: 'incomplete', losses: [] });
  });
});

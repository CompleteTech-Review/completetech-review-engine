import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinOutlineInputTraceLoss,
  GHERKIN_OUTLINE_INPUT_TRACE_LOSS_VERSION,
  type GherkinOutlineInputTraceLossInventory,
} from '../src/gherkin-outline-input-trace-loss.js';

const reqA = { kind: 'issue' as const, identifier: 'acme/shop#1' };
const reqB = { kind: 'issue' as const, identifier: 'acme/shop#2' };
const targets = [reqA, reqB];
function inventory(
  rows: Array<{ line: number; input: string; output?: string; ref?: typeof reqA }>,
  extra: Partial<GherkinOutlineInputTraceLossInventory> = {},
): GherkinOutlineInputTraceLossInventory {
  return {
    outlines: [
      {
        path: 'features/orders.feature',
        line: 10,
        name: 'submits an order',
        references: [],
        inputColumns: ['account'],
        steps: [{ line: 11, text: 'Given <account>', placeholders: ['account'] }],
        examples: [
          {
            line: 20,
            name: 'cases',
            headers: ['account', 'result'],
            references: [],
            rows: rows.map((row) => ({
              line: row.line,
              cells: [row.input, row.output ?? 'ok'],
              ...(row.ref ? {} : {}),
            })),
          },
        ],
      },
    ],
    authorizedTargets: targets,
    inventoryComplete: true,
    expansionComplete: true,
    ...extra,
  };
}
function linked(
  rows: Array<{ line: number; input: string; output?: string; ref?: typeof reqA }>,
  target = reqA,
): GherkinOutlineInputTraceLossInventory {
  return {
    ...inventory([]),
    outlines: [
      {
        path: 'features/orders.feature',
        line: 10,
        name: 'submits an order',
        inputColumns: ['account'],
        references: [target],
        steps: [{ line: 11, text: 'Given <account>', placeholders: ['account'] }],
        examples: [
          {
            line: 20,
            name: 'cases',
            headers: ['account', 'result'],
            rows: rows.map((r) => ({ line: r.line, cells: [r.input, r.output ?? 'ok'] })),
          },
        ],
      },
    ],
  };
}

describe('gherkin outline input trace loss', () => {
  it('reports a tuple only when its last linked occurrence disappears, without cell values', () => {
    const result = analyzeGherkinOutlineInputTraceLoss({
      previous: linked([
        { line: 22, input: 'PRIVATE_A' },
        { line: 23, input: 'PRIVATE_A' },
        { line: 24, input: 'PRIVATE_B' },
      ]),
      current: linked([{ line: 30, input: 'PRIVATE_A' }]),
    });
    expect(result.version).toBe(GHERKIN_OUTLINE_INPUT_TRACE_LOSS_VERSION);
    expect(result.status).toBe('complete');
    expect(result.losses).toEqual([
      {
        path: 'features/orders.feature',
        outlineLine: 10,
        scenario: 'submits an order',
        kind: 'issue',
        identifier: 'acme/shop#1',
        inputColumns: ['account'],
        inputValueCount: 1,
        previousRows: [
          {
            path: 'features/orders.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 24,
            scenario: 'submits an order',
            examplesName: 'cases',
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_');
  });

  it('attributes exchanged inputs to each requirement independently', () => {
    const exchange = (isAfter: boolean): GherkinOutlineInputTraceLossInventory => ({
      outlines: [
        {
          path: 'features/orders.feature',
          line: 10,
          name: 'submits an order',
          inputColumns: ['account'],
          references: [],
          steps: [{ line: 11, text: 'Given <account>', placeholders: ['account'] }],
          examples: [
            {
              line: 20,
              name: 'first',
              references: [reqA],
              headers: ['account', 'result'],
              rows: [{ line: 22, cells: [isAfter ? 'beta' : 'alpha', 'ok'] }],
            },
            {
              line: 30,
              name: 'second',
              references: [reqB],
              headers: ['account', 'result'],
              rows: [{ line: 32, cells: [isAfter ? 'alpha' : 'beta', 'ok'] }],
            },
          ],
        },
      ],
      authorizedTargets: targets,
      inventoryComplete: true,
      expansionComplete: true,
    });
    const result = analyzeGherkinOutlineInputTraceLoss({
      previous: exchange(false),
      current: exchange(true),
    });
    expect(result.status).toBe('complete');
    expect(result.losses.map((loss) => [loss.identifier, loss.previousRows[0]?.rowLine])).toEqual([
      ['acme/shop#1', 22],
      ['acme/shop#2', 32],
    ]);
  });

  it('ignores outcome edits, row order, and Examples block moves', () => {
    const before = linked([
      { line: 22, input: 'one', output: 'old' },
      { line: 23, input: 'two' },
    ]);
    const outline = before.outlines[0]!;
    const after = {
      ...before,
      outlines: [
        {
          ...outline,
          line: 40,
          examples: [
            {
              ...outline.examples[0]!,
              line: 50,
              rows: [
                { line: 52, cells: ['two', 'changed'] },
                { line: 53, cells: ['one', 'new'] },
              ],
            },
          ],
        },
      ],
    };
    expect(
      analyzeGherkinOutlineInputTraceLoss({ previous: before, current: after }).losses,
    ).toEqual([]);
  });

  it('returns inconclusive when a designated input column is missing', () => {
    const previous = linked([{ line: 22, input: 'one' }]);
    const current = {
      ...linked([{ line: 30, input: 'one' }]),
      outlines: [
        {
          ...linked([{ line: 30, input: 'one' }]).outlines[0]!,
          examples: [
            {
              ...linked([{ line: 30, input: 'one' }]).outlines[0]!.examples[0]!,
              headers: ['result'],
              rows: [{ line: 30, cells: ['ok'] }],
            },
          ],
        },
      ],
    };
    expect(analyzeGherkinOutlineInputTraceLoss({ previous, current })).toMatchObject({
      status: 'inconclusive',
      losses: [],
    });
  });

  it('returns inconclusive for incomplete link resolution or inventory expansion', () => {
    const previous = linked([{ line: 22, input: 'one' }]);
    const current = linked([]);
    expect(
      analyzeGherkinOutlineInputTraceLoss({
        previous,
        current: { ...current, authorizedTargets: [] },
      }),
    ).toMatchObject({ status: 'inconclusive', losses: [] });
    expect(
      analyzeGherkinOutlineInputTraceLoss({
        previous,
        current: { ...current, expansionComplete: false },
      }),
    ).toMatchObject({ status: 'inconclusive', losses: [] });
  });
});

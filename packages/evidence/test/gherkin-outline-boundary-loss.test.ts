import { describe, expect, it } from 'vitest';
import { detectGherkinOutlineBoundaryLoss } from '../src/gherkin-outline-boundary-loss.js';
import type { GherkinExampleBindingOutline } from '../src/gherkin-example-bindings.js';

const req = { kind: 'issue' as const, identifier: 'acme/shop#41' };
const target = { ...req, source: 'issue-link' };
const make = (
  examples: GherkinExampleBindingOutline['examples'],
  references = [req],
): GherkinExampleBindingOutline => ({
  path: 'features/orders.feature',
  line: 10,
  name: 'orders',
  references,
  steps: [{ line: 11, text: 'Given limit <limit>', placeholders: ['limit'] }],
  examples,
});
const block = (line: number, headers: string[], values: string[], refs = [req]) => ({
  line,
  headers,
  references: refs,
  rows: values.map((v, i) => ({ line: line + 2 + i, cells: [v] })),
});
const run = (
  before: GherkinExampleBindingOutline[],
  after: GherkinExampleBindingOutline[],
  opts: Record<string, unknown> = {},
) =>
  detectGherkinOutlineBoundaryLoss({
    before,
    after,
    authorizedTargets: [target],
    inventoryComplete: true,
    correspondenceComplete: true,
    boundaryCases: [{ requirement: req, outlineId: 'o1', placeholder: 'limit', value: 10 }],
    outlineCorrespondences: [
      {
        id: 'o1',
        before: { path: 'features/orders.feature', line: 10 },
        after: { path: 'features/orders.feature', line: 10 },
      },
    ],
    blockCorrespondences: [
      { id: 'b1', outlineId: 'o1', beforeExamplesLine: 20, afterExamplesLine: 30 },
      { id: 'b2', outlineId: 'o1', beforeExamplesLine: 40, afterExamplesLine: 50 },
    ],
    ...opts,
  } as Parameters<typeof detectGherkinOutlineBoundaryLoss>[0]);

describe('Gherkin outline numeric boundary loss', () => {
  it('reports only loss of the last witness across moved Examples blocks', () => {
    const result = run(
      [make([block(20, ['limit'], ['10']), block(40, ['limit'], ['10'])])],
      [make([block(30, ['limit'], ['11']), block(50, ['limit'], ['12'])])],
    );
    expect(result.losses).toHaveLength(1);
    expect(result.losses[0]).toMatchObject({
      outlineId: 'o1',
      requirement: req,
      placeholder: 'limit',
      value: 10,
      beforeWitnessBlocks: 2,
      afterWitnessBlocks: 0,
      evidenceLevel: 'model_inferred',
    });
  });
  it('counts duplicate rows once and retains a witness that moves between blocks', () => {
    const result = run(
      [make([block(20, ['limit'], ['10', '10']), block(40, ['limit'], ['12'])])],
      [make([block(30, ['limit'], ['12']), block(50, ['limit'], ['10', '10'])])],
    );
    expect(result.losses).toEqual([]);
    expect(result.retained[0]).toMatchObject({ beforeWitnessBlocks: 1, afterWitnessBlocks: 1 });
  });
  it('resolves headers by name and keeps identical values scoped to their requirement', () => {
    const other = { kind: 'issue' as const, identifier: 'acme/shop#42' };
    const result = detectGherkinOutlineBoundaryLoss({
      before: [
        make(
          [
            {
              line: 20,
              headers: ['other', 'limit'],
              references: [req, other],
              rows: [{ line: 22, cells: ['x', '10'] }],
            },
          ],
          [],
        ),
      ],
      after: [
        make(
          [
            {
              line: 30,
              headers: ['limit', 'other'],
              references: [other],
              rows: [{ line: 32, cells: ['10', 'x'] }],
            },
          ],
          [],
        ),
      ],
      authorizedTargets: [target, { ...other, source: 'issue-link' }],
      inventoryComplete: true,
      correspondenceComplete: true,
      boundaryCases: [
        { requirement: req, outlineId: 'o1', placeholder: 'limit', value: 10 },
        { requirement: other, outlineId: 'o1', placeholder: 'limit', value: 10 },
      ],
      outlineCorrespondences: [
        {
          id: 'o1',
          before: { path: 'features/orders.feature', line: 10 },
          after: { path: 'features/orders.feature', line: 10 },
        },
      ],
      blockCorrespondences: [
        { id: 'b', outlineId: 'o1', beforeExamplesLine: 20, afterExamplesLine: 30 },
      ],
    });
    expect(result.losses).toHaveLength(1);
    expect(result.losses[0]).toMatchObject({ requirement: req });
    expect(result.retained).toHaveLength(1);
    expect(result.retained[0]).toMatchObject({ requirement: other });
  });
  it('rejects malformed correspondence and reports incomplete inventories as uncertain', () => {
    expect(() =>
      run([make([block(20, ['limit'], ['10'])])], [make([block(30, ['limit'], ['11'])])], {
        blockCorrespondences: [
          { id: 'bad', outlineId: 'o1', beforeExamplesLine: 20, afterExamplesLine: 999 },
        ],
      }),
    ).toThrow();
    const result = run(
      [make([block(20, ['limit'], ['10']), block(40, ['limit'], ['12'])])],
      [make([block(30, ['limit'], ['11']), block(50, ['limit'], ['12'])])],
      { inventoryComplete: false },
    );
    expect(result.losses).toEqual([]);
    expect(result.inconclusive[0]).toMatchObject({ reason: 'incomplete_inventory' });
  });
  it('does not expose raw cells and remains model inferred', () => {
    const result = run(
      [make([block(20, ['limit'], ['-9007199254740992']), block(40, ['limit'], ['0'])])],
      [make([block(30, ['limit'], ['10']), block(50, ['limit'], ['0'])])],
    );
    expect(JSON.stringify(result)).not.toContain('-9007199254740992');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.representsTestExecution).toBe(false);
  });
  it('scores local seeded and clean requirement-outline labels with uncertainty separate', () => {
    const result = run(
      [make([block(20, ['limit'], ['10']), block(40, ['limit'], ['12'])])],
      [make([block(30, ['limit'], ['11']), block(50, ['limit'], ['12'])])],
    );
    const label = (item: {
      outlineId: string;
      requirement: typeof req;
      placeholder: string;
      value: number;
    }) =>
      JSON.stringify([
        item.requirement.kind,
        item.requirement.identifier,
        item.outlineId,
        item.placeholder,
        item.value,
      ]);
    const truth = new Set([JSON.stringify([req.kind, req.identifier, 'o1', 'limit', 10])]);
    const predicted = new Set(
      result.losses.map((item) =>
        label(
          item as (typeof result.losses)[number] & {
            outlineId: string;
            requirement: typeof req;
            placeholder: string;
            value: number;
          },
        ),
      ),
    );
    const truePositives = [...predicted].filter((item) => truth.has(item)).length;
    const precision = predicted.size ? truePositives / predicted.size : 1;
    const recall = truth.size ? truePositives / truth.size : 1;
    expect({ precision, recall, uncertain: result.inconclusive.length }).toEqual({
      precision: 1,
      recall: 1,
      uncertain: 0,
    });
  });
});

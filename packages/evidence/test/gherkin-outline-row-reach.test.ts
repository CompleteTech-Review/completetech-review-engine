import { describe, expect, it } from 'vitest';
import {
  compareGherkinOutlineRowReach,
  type GherkinOutlineRowReachBinding,
  type GherkinOutlineRowReachRevision,
  type GherkinOutlineRowReachRow,
} from '../src/gherkin-outline-row-reach.js';

const requirement = { kind: 'project_requirement' as const, identifier: 'REQ-7' };
const row = (
  id: string,
  overrides: Partial<GherkinOutlineRowReachRow> = {},
): GherkinOutlineRowReachRow => ({
  id,
  path: 'features/orders.feature',
  line: 10,
  name: 'Order <kind>',
  references: [requirement],
  steps: [
    { id: 'given', line: 11, resolvedKeyword: 'given' as const },
    { id: 'assert', line: 12, resolvedKeyword: 'then' as const },
  ],
  ...overrides,
});
const revision = (
  rows: GherkinOutlineRowReachRow[],
  bindings: GherkinOutlineRowReachBinding[],
  complete = true,
): GherkinOutlineRowReachRevision => ({
  rows,
  bindings,
  bindingsComplete: complete,
  extractionComplete: true,
});
const binding = (rowId: string, stepId: string, status: 'bound' | 'undefined' | 'ambiguous') => ({
  rowId,
  stepId,
  status,
});
const compare = (before: GherkinOutlineRowReachRevision, after: GherkinOutlineRowReachRevision) =>
  compareGherkinOutlineRowReach({ previous: before, head: after });

describe('Gherkin outline row reach', () => {
  it('reports an undefined assertion binding while preserving a sibling row using the same template', () => {
    const result = compare(
      revision(
        [row('row-a'), row('row-b')],
        [binding('row-a', 'assert', 'bound'), binding('row-b', 'assert', 'bound')],
      ),
      revision(
        [row('row-a'), row('row-b')],
        [binding('row-a', 'assert', 'undefined'), binding('row-b', 'assert', 'bound')],
      ),
    );
    expect(result.lost).toEqual([
      expect.objectContaining({ rowId: 'row-a', reason: 'undefined_then_binding' }),
    ]);
    expect(result.retained).toEqual([expect.objectContaining({ rowId: 'row-b' })]);
  });

  it('uses row-specific substitutions, supports multiple assertions, and inherits requirement references', () => {
    const twoAssertions = row('row-a', {
      references: [],
      inheritedReferences: [requirement],
      steps: [
        { id: 't1', line: 12, resolvedKeyword: 'then' },
        { id: 't2', line: 13, resolvedKeyword: 'then' },
      ],
    });
    const sibling = row('row-b', { references: [], inheritedReferences: [requirement] });
    const result = compare(
      revision(
        [twoAssertions, sibling],
        [
          binding('row-a', 't1', 'bound'),
          binding('row-a', 't2', 'bound'),
          binding('row-b', 'assert', 'bound'),
        ],
      ),
      revision(
        [twoAssertions, sibling],
        [
          binding('row-a', 't1', 'undefined'),
          binding('row-a', 't2', 'bound'),
          binding('row-b', 'assert', 'bound'),
        ],
      ),
    );
    expect(result.lost).toEqual([]);
    expect(result.retained).toHaveLength(2);
  });

  it('distinguishes ambiguous, removed trace, missing bindings, and partial extraction', () => {
    const baseline = revision(
      [row('a'), row('b'), row('c'), row('d')],
      [
        binding('a', 'assert', 'bound'),
        binding('b', 'assert', 'bound'),
        binding('c', 'assert', 'bound'),
        binding('d', 'assert', 'bound'),
      ],
    );
    const head = revision(
      [
        row('a'),
        row('b', { references: [] }),
        row('c'),
        row('d', { extractionComplete: false }),
        row('e', { references: [] }),
      ],
      [binding('a', 'assert', 'ambiguous')],
      false,
    );
    const result = compare(baseline, head);
    expect(result.lost).toEqual([
      expect.objectContaining({ rowId: 'a', reason: 'ambiguous_then_binding' }),
    ]);
    expect(result.removedTrace).toEqual([expect.objectContaining({ rowId: 'b' })]);
    expect(result.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rowId: 'c', reason: 'missing_binding_information' }),
        expect.objectContaining({ rowId: 'd', reason: 'partial_extraction' }),
      ]),
    );
  });

  it('validates duplicate and dangling binding records and reports static evidence only', () => {
    expect(() =>
      compare(
        revision([row('x')], [binding('x', 'assert', 'bound'), binding('x', 'assert', 'bound')]),
        revision([row('x')], []),
      ),
    ).toThrow();
    const result = compare(
      revision([row('x')], [binding('x', 'assert', 'bound')]),
      revision([row('x')], [binding('x', 'assert', 'bound')]),
    );
    expect(result.representsTestExecution).toBe(false);
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});

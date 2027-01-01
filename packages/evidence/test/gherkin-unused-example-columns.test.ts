import { describe, expect, it } from 'vitest';
import {
  detectGherkinUnusedExampleColumns,
  type GherkinExampleColumnBlock,
} from '../src/gherkin-unused-example-columns.js';

const block = (
  scenarioIdentity: string,
  examplesIdentity: string,
  headers: GherkinExampleColumnBlock['headers'],
  uses: GherkinExampleColumnBlock['uses'],
): GherkinExampleColumnBlock => ({
  scenarioIdentity,
  examplesIdentity,
  path: 'features/cart.feature',
  outlineLine: 4,
  examplesLine: 20,
  scenario: 'same visible scenario name',
  headers,
  uses,
});

describe('gherkin unused example columns', () => {
  it('tracks uses moving between outline name, steps, data tables, and doc strings', () => {
    const previous = block(
      'scenario-a',
      'examples-a',
      [
        { name: 'region', line: 21, columnIndex: 0 },
        { name: 'currency', line: 21, columnIndex: 1 },
        { name: 'legacy', line: 21, columnIndex: 2 },
        { name: 'removed', line: 21, columnIndex: 3 },
        { name: 'already-unused', line: 21, columnIndex: 4 },
      ],
      [
        { line: 4, location: 'outline_name', placeholders: ['region'] },
        { line: 6, location: 'step', placeholders: ['currency'] },
        { line: 8, location: 'data_table', placeholders: ['legacy'] },
        { line: 10, location: 'doc_string', placeholders: ['legacy'] },
        { line: 6, location: 'step', placeholders: ['<comment-text>'] },
      ],
    );
    const current = block(
      'scenario-a',
      'examples-a',
      [
        { name: 'region', line: 31, columnIndex: 0 },
        { name: 'currency', line: 31, columnIndex: 1 },
        { name: 'legacy', line: 31, columnIndex: 2 },
        { name: 'already-unused', line: 31, columnIndex: 3 },
      ],
      [
        { line: 14, location: 'step', placeholders: ['region'] },
        { line: 15, location: 'data_table', placeholders: ['currency'] },
        { line: 16, location: 'doc_string', placeholders: [] },
      ],
    );

    expect(
      detectGherkinUnusedExampleColumns({ previous: [previous], head: [current] }).unused,
    ).toEqual([expect.objectContaining({ column: 'legacy', headerLine: 31, columnIndex: 2 })]);
  });

  it('matches normalized identities, not visible names, and ignores removed blocks', () => {
    const prevA = block(
      'scenario-a',
      'examples-a',
      [{ name: 'x', line: 21, columnIndex: 0 }],
      [{ line: 5, location: 'step', placeholders: ['x'] }],
    );
    const prevB = { ...prevA, scenarioIdentity: 'scenario-b' };
    const headA = { ...prevA, headers: [], uses: [] };
    const headB = { ...prevB, headers: prevB.headers, uses: [] };
    const removed = block('scenario-removed', 'examples-removed', prevA.headers, prevA.uses);

    expect(
      detectGherkinUnusedExampleColumns({
        previous: [removed, prevB, prevA],
        head: [headB, headA],
      }).unused.map((item) => item.scenarioIdentity),
    ).toEqual(['scenario-b']);
  });

  it('reports duplicate previously used headers at their separate coordinates', () => {
    const previous = block(
      'scenario-a',
      'examples-a',
      [
        { name: 'x', line: 21, columnIndex: 0 },
        { name: 'x', line: 21, columnIndex: 1 },
      ],
      [{ line: 5, location: 'step', placeholders: ['x'] }],
    );
    const head = { ...previous, uses: [] };

    expect(
      detectGherkinUnusedExampleColumns({ previous: [previous], head: [head] }).unused,
    ).toEqual([
      expect.objectContaining({ column: 'x', columnIndex: 0 }),
      expect.objectContaining({ column: 'x', columnIndex: 1 }),
    ]);
  });

  it('sorts output deterministically for reordered inventories and uses', () => {
    const a = block(
      'a',
      'a-examples',
      [
        { name: 'z', line: 21, columnIndex: 1 },
        { name: 'a', line: 21, columnIndex: 0 },
      ],
      [
        { line: 5, location: 'step', placeholders: ['z'] },
        { line: 6, location: 'doc_string', placeholders: ['a'] },
      ],
    );
    const b = block(
      'b',
      'b-examples',
      [{ name: 'q', line: 30, columnIndex: 0 }],
      [{ line: 8, location: 'data_table', placeholders: ['q'] }],
    );
    const forward = detectGherkinUnusedExampleColumns({
      previous: [a, b],
      head: [
        { ...b, uses: [] },
        { ...a, uses: [] },
      ],
    });
    const reversed = detectGherkinUnusedExampleColumns({
      previous: [b, { ...a, uses: [...a.uses].reverse() }],
      head: [
        { ...a, uses: [] },
        { ...b, uses: [] },
      ],
    });
    expect(reversed).toEqual(forward);
    expect(forward.unused.map((item) => item.column)).toEqual(['a', 'q', 'z']);
  });

  it('rejects malformed and over-bound inputs', () => {
    const valid = block('scenario-a', 'examples-a', [], []);
    expect(() =>
      detectGherkinUnusedExampleColumns({ previous: [valid], head: [{} as never] }),
    ).toThrow('Invalid gherkin unused example columns input');
    expect(() =>
      detectGherkinUnusedExampleColumns({
        previous: [valid],
        head: [{ ...valid, uses: [{ line: 0, location: 'step', placeholders: ['x'] }] }],
      }),
    ).toThrow('Invalid gherkin unused example columns input');
    expect(() =>
      detectGherkinUnusedExampleColumns({
        previous: [valid],
        head: Array.from({ length: 10_001 }, (_, index) => ({
          ...valid,
          scenarioIdentity: `scenario-${index}`,
        })),
      }),
    ).toThrow('Invalid gherkin unused example columns input');
  });
});

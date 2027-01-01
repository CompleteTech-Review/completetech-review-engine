import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinOutlineDataTableCollisions,
  MAX_REPORTED_PAIRS,
  type GherkinDataTableCollisionOutline,
} from '../src/gherkin-outline-data-table-collisions.js';

const target = { kind: 'issue' as const, identifier: 'acme/shop#42' };

function makeOutline(
  overrides: Partial<GherkinDataTableCollisionOutline> = {},
): GherkinDataTableCollisionOutline {
  const text = 'When I submit <payload>';
  return {
    path: 'features/orders.feature',
    line: 4,
    name: 'submits an order',
    references: [target],
    steps: [
      {
        line: 5,
        text,
        placeholders: ['payload'],
        placeholderSpans: [
          { start: text.indexOf('<payload>'), end: text.indexOf('<payload>') + 9, name: 'payload' },
        ],
        argumentKind: 'data_table',
        dataTable: {
          rows: [
            {
              cells: [
                {
                  text: '<key>',
                  placeholders: ['key'],
                  placeholderSpans: [{ start: 0, end: 5, name: 'key' }],
                },
                { text: 'fixed' },
              ],
            },
            {
              cells: [
                { text: 'literal|cell' },
                {
                  text: '<value>',
                  placeholders: ['value'],
                  placeholderSpans: [{ start: 0, end: 7, name: 'value' }],
                },
              ],
            },
          ],
        },
      },
    ],
    examples: [
      {
        line: 9,
        headers: ['payload', 'key', 'value', 'note'],
        rows: [
          { line: 10, cells: ['body-a', 'left', 'right', 'first'] },
          { line: 11, cells: ['body-a', 'left', 'right', 'second'] },
        ],
      },
    ],
    ...overrides,
  };
}

function analyze(outlines: GherkinDataTableCollisionOutline[]) {
  return analyzeGherkinOutlineDataTableCollisions({
    outlines,
    authorizedTargets: [target],
    inventoryComplete: true,
  });
}

describe('gherkin outline data table collisions', () => {
  it('reports retained rows whose expanded step text and ordered table cells are identical', () => {
    const result = analyze([makeOutline()]);
    expect(result.collisions).toHaveLength(1);
    expect(
      result.collisions[0]?.pairs.map(({ first, second }) => [first.rowLine, second.rowLine]),
    ).toEqual([[10, 11]]);
    expect(result.collisions[0]?.references).toEqual([target]);
    expect(result.collisions[0]?.evidenceLevel).toBe('model_inferred');
    const serialized = JSON.stringify(result);
    for (const secret of ['body-a', 'left', 'right', 'literal|cell', 'When I submit']) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('preserves changed table cell order and row boundaries', () => {
    const outline = makeOutline({
      steps: [
        {
          ...makeOutline().steps[0]!,
          dataTable: {
            rows: [
              {
                cells: [
                  {
                    text: '<key>',
                    placeholders: ['key'],
                    placeholderSpans: [{ start: 0, end: 5, name: 'key' }],
                  },
                  {
                    text: '<value>',
                    placeholders: ['value'],
                    placeholderSpans: [{ start: 0, end: 7, name: 'value' }],
                  },
                ],
              },
            ],
          },
        },
      ],
      examples: [
        {
          line: 9,
          headers: ['payload', 'key', 'value'],
          rows: [
            { line: 10, cells: ['same', 'A|B', 'C'] },
            { line: 11, cells: ['same', 'A', 'B|C'] },
            { line: 12, cells: ['same', 'C', 'A|B'] },
          ],
        },
      ],
    });
    expect(analyze([outline]).collisions).toEqual([]);
  });

  it('compares identical step text with distinct literal tables and permits literal cells', () => {
    const outline = makeOutline({
      steps: [
        {
          line: 5,
          text: 'When I submit a fixed request',
          placeholders: [],
          placeholderSpans: [],
          argumentKind: 'data_table',
          dataTable: { rows: [{ cells: [{ text: 'literal' }, { text: 'table' }] }] },
        },
      ],
      examples: [
        {
          line: 9,
          headers: ['unused'],
          rows: [
            { line: 10, cells: ['one'] },
            { line: 11, cells: ['two'] },
          ],
        },
      ],
    });
    expect(
      analyze([outline]).collisions[0]?.pairs.map(({ first, second }) => [
        first.rowLine,
        second.rowLine,
      ]),
    ).toEqual([[10, 11]]);
  });

  it('does not collide when identical step text expands to different table cells', () => {
    const outline = makeOutline({
      steps: [
        {
          line: 5,
          text: 'When I submit a fixed request',
          placeholders: ['value'],
          placeholderSpans: [],
          argumentKind: 'data_table',
          dataTable: {
            rows: [
              {
                cells: [
                  {
                    text: '<value>',
                    placeholders: ['value'],
                    placeholderSpans: [{ start: 0, end: 7, name: 'value' }],
                  },
                ],
              },
            ],
          },
        },
      ],
      examples: [
        {
          line: 9,
          headers: ['value', 'note'],
          rows: [
            { line: 10, cells: ['alpha|beta', 'first'] },
            { line: 11, cells: ['alpha', 'beta|second'] },
          ],
        },
      ],
    });
    expect(analyze([outline]).collisions).toEqual([]);
  });

  it('keeps requirement scopes and outlines separate', () => {
    const otherTarget = { kind: 'issue' as const, identifier: 'acme/shop#99' };
    const first = makeOutline();
    const second = makeOutline({
      references: [],
      examples: [
        { ...first.examples[0]!, references: [target] },
        {
          ...first.examples[0]!,
          line: 21,
          references: [otherTarget],
          rows: first.examples[0]!.rows.map((row) => ({ ...row, line: row.line + 10 })),
        },
      ],
    });
    const third = makeOutline({ path: 'features/other.feature' });
    const result = analyze([second, third]);
    expect(result.collisions).toHaveLength(3);
    expect(result.collisions.map((group) => group.pairs[0]?.first.examplesLine)).toEqual([
      21, 9, 9,
    ]);
    expect(result.collisions.every((group) => group.pairs.length === 1)).toBe(true);
  });

  it('excludes unresolved table placeholders and unsupported arguments', () => {
    const unresolved = makeOutline({
      steps: [
        {
          ...makeOutline().steps[0]!,
          dataTable: {
            rows: [
              {
                cells: [
                  {
                    text: '<missing>',
                    placeholders: ['missing'],
                    placeholderSpans: [{ start: 0, end: 9, name: 'missing' }],
                  },
                ],
              },
            ],
          },
        },
      ],
    });
    const unsupported = makeOutline({
      path: 'features/unsupported.feature',
      steps: [
        {
          line: 5,
          text: 'When a document is submitted',
          placeholders: [],
          placeholderSpans: [],
          argumentKind: 'doc_string',
        },
      ],
    });
    const result = analyze([unresolved, unsupported]);
    expect(result.collisions).toEqual([]);
    expect(result.skippedOutlines.map((entry) => entry.reason)).toContain(
      'unsupported_step_argument',
    );
  });

  it('caps pair output for large duplicate groups', () => {
    const rows = Array.from({ length: 120 }, (_, index) => ({
      line: 10 + index,
      cells: ['same', 'k', 'v', `different-${index}`],
    }));
    const result = analyze([
      makeOutline({ examples: [{ line: 9, headers: ['payload', 'key', 'value', 'note'], rows }] }),
    ]);
    expect(result.collisions[0]?.pairs).toHaveLength(MAX_REPORTED_PAIRS);
    expect(result.collisions[0]?.pairsTruncated).toBe(true);
  });
});

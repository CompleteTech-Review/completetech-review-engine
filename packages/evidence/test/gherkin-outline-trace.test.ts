import { describe, expect, it } from 'vitest';
import {
  correlateGherkinOutlineTrace,
  GHERKIN_OUTLINE_TRACE_VERSION,
  type GherkinScenarioOutline,
} from '../src/gherkin-outline-trace.js';

const baseOutline: GherkinScenarioOutline = {
  path: 'features/billing.feature',
  line: 10,
  name: 'charges an order',
  references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
  examples: [
    {
      line: 20,
      name: 'card payments',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      rows: [{ line: 22 }, { line: 23 }],
    },
    {
      line: 30,
      name: 'invoice payments',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
      rows: [{ line: 32 }],
    },
  ],
};

describe('gherkin outline trace', () => {
  it('preserves outline references on every row and keeps block references local', () => {
    const result = correlateGherkinOutlineTrace({
      outlines: [baseOutline],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
      ],
      inventoryComplete: true,
    });

    expect(result.version).toBe(GHERKIN_OUTLINE_TRACE_VERSION);
    expect(result.rows).toEqual([
      {
        path: 'features/billing.feature',
        outlineLine: 10,
        examplesLine: 20,
        rowLine: 22,
        scenario: 'charges an order',
        examplesName: 'card payments',
        references: [
          { kind: 'issue', identifier: 'acme/shop#42' },
          { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
        ],
      },
      {
        path: 'features/billing.feature',
        outlineLine: 10,
        examplesLine: 20,
        rowLine: 23,
        scenario: 'charges an order',
        examplesName: 'card payments',
        references: [
          { kind: 'issue', identifier: 'acme/shop#42' },
          { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
        ],
      },
      {
        path: 'features/billing.feature',
        outlineLine: 10,
        examplesLine: 30,
        rowLine: 32,
        scenario: 'charges an order',
        examplesName: 'invoice payments',
        references: [
          { kind: 'issue', identifier: 'acme/shop#42' },
          { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
        ],
      },
    ]);
    expect(result.ambiguous).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(result.resolved).toHaveLength(6);
    expect(result.resolved.every((entry) => entry.evidenceLevel === 'model_inferred')).toBe(true);
    expect(result.resolved.map((entry) => [entry.line, entry.identifier])).toEqual([
      [22, 'acme/shop#42'],
      [22, 'acme/roadmap/REQ-1'],
      [23, 'acme/shop#42'],
      [23, 'acme/roadmap/REQ-1'],
      [32, 'acme/shop#42'],
      [32, 'acme/roadmap/REQ-2'],
    ]);
  });

  it('deduplicates repeated references within outline and block scopes', () => {
    const result = correlateGherkinOutlineTrace({
      outlines: [
        {
          ...baseOutline,
          references: [
            { kind: 'issue', identifier: 'acme/shop#42' },
            { kind: 'issue', identifier: 'acme/shop#42' },
          ],
          examples: [
            {
              line: 20,
              references: [
                { kind: 'issue', identifier: 'acme/shop#42' },
                { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
                { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
              ],
              rows: [{ line: 22 }],
            },
          ],
        },
      ],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
      ],
      inventoryComplete: true,
    });

    expect(result.rows[0]?.references).toEqual([
      { kind: 'issue', identifier: 'acme/shop#42' },
      { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
    ]);
    expect(result.resolved).toHaveLength(2);
  });

  it('correlates unnamed and named Examples blocks in one outline', () => {
    const result = correlateGherkinOutlineTrace({
      outlines: [
        {
          ...baseOutline,
          examples: [
            {
              line: 20,
              name: '',
              references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
              rows: [{ line: 22 }],
            },
            {
              line: 30,
              name: 'invoice payments',
              references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
              rows: [{ line: 32 }],
            },
          ],
        },
      ],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
      ],
      inventoryComplete: true,
    });

    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({ examplesLine: 20, rowLine: 22 });
    expect(result.rows[0]).not.toHaveProperty('examplesName');
    expect(result.rows[1]).toMatchObject({
      examplesLine: 30,
      rowLine: 32,
      examplesName: 'invoice payments',
    });
    expect(result.resolved).toHaveLength(4);
  });

  it('returns deterministic row locations regardless of input order', () => {
    const reversed: GherkinScenarioOutline = {
      ...baseOutline,
      examples: [
        baseOutline.examples[1]!,
        {
          ...baseOutline.examples[0]!,
          rows: [{ line: 23 }, { line: 22 }],
        },
      ],
    };

    const forwardResult = correlateGherkinOutlineTrace({
      outlines: [baseOutline],
      linkedTargets: [{ kind: 'issue', identifier: 'acme/shop#42' }],
      inventoryComplete: false,
    });
    const reversedResult = correlateGherkinOutlineTrace({
      outlines: [reversed],
      linkedTargets: [{ kind: 'issue', identifier: 'acme/shop#42' }],
      inventoryComplete: false,
    });

    expect(reversedResult).toEqual(forwardResult);
  });

  it('distinguishes repeated scenario names by outline and row location', () => {
    const first: GherkinScenarioOutline = {
      path: 'features/billing.feature',
      line: 10,
      name: 'applies discount',
      references: [{ kind: 'issue', identifier: 'acme/shop#10' }],
      examples: [{ line: 15, references: [], rows: [{ line: 17 }] }],
    };
    const second: GherkinScenarioOutline = {
      path: 'features/billing.feature',
      line: 40,
      name: 'applies discount',
      references: [{ kind: 'issue', identifier: 'acme/shop#11' }],
      examples: [{ line: 45, references: [], rows: [{ line: 47 }] }],
    };

    const result = correlateGherkinOutlineTrace({
      outlines: [second, first],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#10' },
        { kind: 'issue', identifier: 'acme/shop#11' },
      ],
      inventoryComplete: true,
    });

    expect(result.rows.map((row) => [row.outlineLine, row.rowLine, row.scenario])).toEqual([
      [10, 17, 'applies discount'],
      [40, 47, 'applies discount'],
    ]);
    expect(result.resolved).toEqual([
      expect.objectContaining({
        line: 17,
        scenario: 'applies discount',
        identifier: 'acme/shop#10',
      }),
      expect.objectContaining({
        line: 47,
        scenario: 'applies discount',
        identifier: 'acme/shop#11',
      }),
    ]);
  });

  it('reports ambiguous links when multiple authorized targets share a scoped identifier', () => {
    const result = correlateGherkinOutlineTrace({
      outlines: [
        {
          ...baseOutline,
          examples: [{ line: 20, references: [], rows: [{ line: 22 }] }],
        },
      ],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', source: 'issue-link' },
        { kind: 'issue', identifier: 'acme/shop#42', source: 'project-field' },
      ],
      inventoryComplete: true,
    });

    expect(result.resolved).toEqual([]);
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0]).toMatchObject({
      path: 'features/billing.feature',
      line: 22,
      scenario: 'charges an order',
      kind: 'issue',
      identifier: 'acme/shop#42',
    });
    expect(result.ambiguous[0]?.candidates).toHaveLength(2);
  });

  it('marks unmatched references unknown for incomplete inventories and missing for complete ones', () => {
    const input = {
      outlines: [
        {
          ...baseOutline,
          examples: [{ line: 20, references: [], rows: [{ line: 22 }] }],
        },
      ],
      linkedTargets: [{ kind: 'issue' as const, identifier: 'other/shop#42' }],
    };

    expect(correlateGherkinOutlineTrace({ ...input, inventoryComplete: false }).missing).toEqual([
      expect.objectContaining({
        path: 'features/billing.feature',
        line: 22,
        identifier: 'acme/shop#42',
        status: 'unknown',
      }),
    ]);
    expect(correlateGherkinOutlineTrace({ ...input, inventoryComplete: true }).missing).toEqual([
      expect.objectContaining({
        path: 'features/billing.feature',
        line: 22,
        identifier: 'acme/shop#42',
        status: 'missing',
      }),
    ]);
  });

  it('emits no rows for an empty Examples block without leaking block-local references', () => {
    const result = correlateGherkinOutlineTrace({
      outlines: [
        {
          ...baseOutline,
          examples: [
            {
              line: 20,
              name: 'empty block',
              references: [{ kind: 'issue', identifier: 'acme/shop#99' }],
              rows: [],
            },
            {
              line: 30,
              name: 'populated block',
              references: [{ kind: 'issue', identifier: 'acme/shop#43' }],
              rows: [{ line: 32 }],
            },
          ],
        },
      ],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'issue', identifier: 'acme/shop#43' },
      ],
      inventoryComplete: true,
    });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      examplesLine: 30,
      rowLine: 32,
      examplesName: 'populated block',
    });
    expect(result.missing).toEqual([]);
    expect(result.resolved.map((entry) => entry.identifier)).toEqual([
      'acme/shop#42',
      'acme/shop#43',
    ]);
  });

  it('does not leak extra target fields and rejects malformed or unbounded inputs', () => {
    const result = correlateGherkinOutlineTrace({
      outlines: [
        {
          ...baseOutline,
          examples: [{ line: 20, references: [], rows: [{ line: 22 }] }],
        },
      ],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', body: 'PRIVATE SOURCE BODY' } as never,
      ],
      inventoryComplete: true,
    });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');

    expect(() =>
      correlateGherkinOutlineTrace({
        outlines: [{ ...baseOutline, path: '../escape.feature' }],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();
    expect(() =>
      correlateGherkinOutlineTrace({
        outlines: [{ ...baseOutline, line: 0 }],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();
    expect(() =>
      correlateGherkinOutlineTrace({
        outlines: [
          {
            ...baseOutline,
            examples: [{ line: 20, references: [], rows: [{ line: -1 }] }],
          },
        ],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();
    expect(() =>
      correlateGherkinOutlineTrace({
        outlines: [
          {
            ...baseOutline,
            examples: [
              {
                line: 20,
                references: [],
                rows: Array.from({ length: 10001 }, (_, idx) => ({ line: idx + 1 })),
              },
            ],
          },
        ],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();
  });
});

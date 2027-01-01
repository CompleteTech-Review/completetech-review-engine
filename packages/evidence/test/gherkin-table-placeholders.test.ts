import { describe, expect, it } from 'vitest';
import { analyzeGherkinTablePlaceholders } from '../src/gherkin-table-placeholders.js';

const outline = {
  path: 'features/orders.feature',
  line: 10,
  name: 'orders an item',
  references: [{ kind: 'issue' as const, identifier: 'acme/shop#42' }],
  steps: [
    {
      line: 11,
      text: 'Given literal <angle> and item <item>',
      placeholders: ['item'],
      arguments: [
        { kind: 'data_table' as const, line: 13, row: 1, column: 0, placeholders: ['sku', 'sku'] },
        {
          kind: 'data_table' as const,
          line: 14,
          row: 2,
          column: 1,
          placeholders: ['sku', 'missing'],
        },
        { kind: 'doc_string' as const, line: 16, placeholders: ['format'] },
      ],
    },
  ],
  examples: [
    {
      line: 20,
      name: 'first',
      headers: ['item', 'sku'],
      rows: [{ line: 22, cells: ['book', 'A'] }],
    },
    {
      line: 30,
      name: 'second',
      headers: ['item', 'format'],
      rows: [{ line: 32, cells: ['pen', 'json'] }],
    },
  ],
};

describe('gherkin table placeholders', () => {
  it('checks explicit argument placeholders per block and row, retaining trace behavior', () => {
    const result = analyzeGherkinTablePlaceholders({
      outlines: [
        outline,
        {
          path: 'features/refunds.feature',
          line: 40,
          name: 'refunds an item',
          references: [{ kind: 'issue', identifier: 'acme/shop#99' }],
          steps: [{ line: 41, text: 'Given a refund', placeholders: [], arguments: [] }],
          examples: [{ line: 45, headers: [], rows: [{ line: 47, cells: [] }] }],
        },
      ],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'issue', identifier: 'acme/shop#99' },
      ],
      inventoryComplete: true,
    });
    expect(result.usableRows.map((row) => row.path)).toEqual(['features/refunds.feature']);
    const missing = result.diagnostics.filter((d) => d.code === 'missing_placeholder_binding');
    expect(missing).toHaveLength(5);
    expect(missing).toContainEqual(
      expect.objectContaining({
        examplesLine: 20,
        rowLine: 22,
        placeholder: 'format',
        argumentKind: 'doc_string',
        argumentLine: 16,
      }),
    );
    expect(missing).toContainEqual(
      expect.objectContaining({
        examplesLine: 30,
        rowLine: 32,
        placeholder: 'sku',
        argumentKind: 'data_table',
        argumentRow: 1,
        argumentColumn: 0,
      }),
    );
    expect(missing).toContainEqual(
      expect.objectContaining({
        examplesLine: 30,
        rowLine: 32,
        placeholder: 'sku',
        argumentRow: 2,
        argumentColumn: 1,
      }),
    );
    expect(missing).toContainEqual(
      expect.objectContaining({ examplesLine: 20, rowLine: 22, placeholder: 'missing' }),
    );
    expect(missing).toContainEqual(
      expect.objectContaining({ examplesLine: 30, rowLine: 32, placeholder: 'missing' }),
    );
    expect(JSON.stringify(result)).not.toContain('book');
    expect(JSON.stringify(result)).not.toContain('pen');
    expect(result.correlation.resolved).toEqual([
      expect.objectContaining({
        path: 'features/refunds.feature',
        identifier: 'acme/shop#99',
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(result.diagnostics.every((d) => d.evidenceLevel === 'model_inferred')).toBe(true);
  });

  it('distinguishes a known empty argument list from an unknown inventory', () => {
    const known = analyzeGherkinTablePlaceholders({
      outlines: [
        {
          ...outline,
          steps: [{ line: 11, text: 'Given literal <x>', placeholders: [], arguments: [] }],
        },
      ],
      authorizedTargets: [],
      inventoryComplete: false,
    });
    const unknown = analyzeGherkinTablePlaceholders({
      outlines: [{ ...outline, steps: [{ line: 11, text: 'Given step', placeholders: [] }] }],
      authorizedTargets: [],
      inventoryComplete: false,
    });
    expect(known.diagnostics).toEqual([]);
    expect(known.usableRows).toHaveLength(2);
    expect(unknown.diagnostics).toEqual([
      expect.objectContaining({
        code: 'argument_inventory_unknown',
        rowLine: 22,
        argumentStepLine: 11,
      }),
      expect.objectContaining({
        code: 'argument_inventory_unknown',
        rowLine: 32,
        argumentStepLine: 11,
      }),
    ]);
    expect(unknown.usableRows).toEqual([]);
    expect(JSON.stringify(unknown)).not.toContain('__ctr_unknown_argument_inventory');
  });

  it('keeps inherited references local to their blocks and reports unknown inventory separately from complete empty', () => {
    const result = analyzeGherkinTablePlaceholders({
      outlines: [
        {
          ...outline,
          steps: [{ line: 11, text: 'Given something', placeholders: [], arguments: [] }],
          examples: [
            {
              line: 20,
              references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
              headers: [],
              rows: [{ line: 22, cells: [] }],
            },
            {
              line: 30,
              references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
              headers: [],
              rows: [{ line: 32, cells: [] }],
            },
          ],
        },
      ],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
      ],
      inventoryComplete: false,
    });
    expect(result.usableRows.map((row) => row.references)).toEqual([
      [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
      ],
      [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
      ],
    ]);
    expect(result.correlation.resolved).toHaveLength(4);
    expect(result.correlation.missing).toEqual([]);
  });

  it('bounds caller supplied argument inventory', () => {
    expect(() =>
      analyzeGherkinTablePlaceholders({
        outlines: [
          {
            ...outline,
            steps: [
              {
                line: 11,
                text: 'x',
                placeholders: [],
                arguments: Array.from({ length: 10001 }, () => ({
                  kind: 'doc_string' as const,
                  line: 12,
                  placeholders: [],
                })),
              },
            ],
          },
        ],
        authorizedTargets: [],
      }),
    ).toThrow();
  });
});

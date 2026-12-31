import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinExampleBindings,
  GHERKIN_EXAMPLE_BINDINGS_VERSION,
  type GherkinExampleBindingOutline,
} from '../src/gherkin-example-bindings.js';

const validOutline: GherkinExampleBindingOutline = {
  path: 'features/billing.feature',
  line: 10,
  name: 'charges an order',
  references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
  steps: [
    {
      line: 11,
      text: 'Given an order in <currency> for <amount>',
      placeholders: ['currency', 'amount'],
    },
    {
      line: 12,
      text: 'Then the receipt records <amount>',
      placeholders: ['amount'],
    },
  ],
  examples: [
    {
      line: 20,
      name: 'card payments',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      headers: ['currency', 'amount'],
      rows: [
        { line: 22, cells: ['USD', '10.00'] },
        { line: 23, cells: ['EUR', '25.50'] },
      ],
    },
  ],
};

describe('gherkin example bindings', () => {
  it('marks requirements as referenced when an outline has usable examples', () => {
    const result = analyzeGherkinExampleBindings({
      outlines: [validOutline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
      ],
      inventoryComplete: true,
    });

    expect(result.version).toBe(GHERKIN_EXAMPLE_BINDINGS_VERSION);
    expect(result.diagnostics).toEqual([]);
    expect(result.gaps).toEqual([]);
    expect(result.usableRows).toHaveLength(2);
    expect(result.usableRows.every((row) => row.evidenceLevel === 'model_inferred')).toBe(true);
    expect(result.coverage.targets).toEqual([
      expect.objectContaining({
        kind: 'issue',
        identifier: 'acme/shop#42',
        status: 'referenced',
        gaps: [],
      }),
      expect.objectContaining({
        kind: 'project_requirement',
        identifier: 'acme/roadmap/REQ-1',
        status: 'referenced',
        gaps: [],
      }),
    ]);
    expect(result.coverage.targets[0]?.scenarios).toHaveLength(2);
    expect(result.correlation.resolved).toHaveLength(4);
    expect(result.correlation.resolved.every((r) => r.evidenceLevel === 'model_inferred')).toBe(
      true,
    );
    expect(JSON.stringify(result)).not.toMatch(/\b(executed|passed|failed|verified)\b/i);
  });

  it('reports repeated substitutions across blocks without exposing values', () => {
    const outline: GherkinExampleBindingOutline = {
      ...validOutline,
      steps: [
        {
          line: 11,
          text: 'Given <currency> for <amount> and <amount>',
          placeholders: ['currency', 'amount', 'amount'],
        },
      ],
      examples: [
        {
          line: 20,
          headers: ['currency', 'amount', 'note'],
          rows: [
            { line: 22, cells: ['USD', '10.00', 'first metadata'] },
            { line: 23, cells: ['USD', '10.00', 'different metadata'] },
            { line: 24, cells: ['EUR', '10.00', 'same amount'] },
            { line: 25, cells: ['USD', '10.00'] },
          ],
        },
        {
          line: 30,
          name: 'reordered headers',
          headers: ['note', 'amount', 'currency'],
          rows: [{ line: 32, cells: ['another note', '10.00', 'USD'] }],
        },
      ],
    };

    const result = analyzeGherkinExampleBindings({
      outlines: [outline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
      ],
      inventoryComplete: true,
    });

    expect(result.duplicateExamples).toEqual([
      {
        scenario: 'charges an order',
        references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
        first: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 22,
        },
        redundant: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 23,
        },
        evidenceLevel: 'model_inferred',
      },
      {
        scenario: 'charges an order',
        references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
        first: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 22,
        },
        redundant: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 30,
          rowLine: 32,
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'ragged_row', rowLine: 25 }),
    );
    expect(JSON.stringify(result)).not.toMatch(/USD|10\.00|first metadata|different metadata/);

    const reordered = analyzeGherkinExampleBindings({
      outlines: [
        {
          ...outline,
          examples: [...outline.examples].reverse().map((block) => ({
            ...block,
            rows: [...block.rows].reverse(),
          })),
        },
      ],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
      ],
      inventoryComplete: true,
    });
    expect(reordered.duplicateExamples).toEqual(result.duplicateExamples);
  });

  it('keeps different requirement obligations and outlines separate and skips vacuous duplicates', () => {
    const base = {
      ...validOutline,
      steps: [{ line: 11, text: 'Given <x>', placeholders: ['x'] }],
      examples: [
        { line: 20, headers: ['x'], rows: [{ line: 22, cells: ['same'] }] },
        {
          line: 30,
          references: [{ kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-2' }],
          headers: ['x'],
          rows: [{ line: 32, cells: ['same'] }],
        },
      ],
    } satisfies GherkinExampleBindingOutline;
    const noPlaceholders: GherkinExampleBindingOutline = {
      ...base,
      path: 'features/vacuous.feature',
      line: 50,
      name: 'no parameters',
      steps: [{ line: 51, text: 'Given a fixed condition', placeholders: [] }],
      examples: [
        {
          line: 55,
          headers: ['metadata'],
          rows: [
            { line: 56, cells: ['one'] },
            { line: 57, cells: ['one'] },
          ],
        },
      ],
    };
    const separateOutline: GherkinExampleBindingOutline = {
      ...base,
      path: 'features/separate.feature',
      line: 60,
      name: 'separate outline',
      steps: [{ line: 61, text: 'Given <x>', placeholders: ['x'] }],
      examples: [
        {
          line: 65,
          headers: ['x'],
          rows: [
            { line: 66, cells: ['same'] },
            { line: 67, cells: ['same'] },
          ],
        },
      ],
    };
    const result = analyzeGherkinExampleBindings({
      outlines: [base, noPlaceholders, separateOutline],
      authorizedTargets: [],
      inventoryComplete: true,
    });

    expect(result.duplicateExamples).toMatchObject([
      {
        first: { path: 'features/separate.feature', rowLine: 66 },
        redundant: { path: 'features/separate.feature', rowLine: 67 },
      },
    ]);
  });

  it('uses structured keys when placeholder values contain delimiters', () => {
    const outline: GherkinExampleBindingOutline = {
      ...validOutline,
      steps: [{ line: 11, text: 'Given <left> and <right>', placeholders: ['left', 'right'] }],
      examples: [
        {
          line: 20,
          headers: ['left', 'right'],
          rows: [
            { line: 22, cells: ['a|b', 'c'] },
            { line: 23, cells: ['a', 'b|c'] },
            { line: 24, cells: ['a|b', 'c'] },
          ],
        },
      ],
    };
    const result = analyzeGherkinExampleBindings({
      outlines: [outline],
      authorizedTargets: [],
      inventoryComplete: true,
    });
    expect(
      result.duplicateExamples.map(({ first, redundant }) => [first.rowLine, redundant.rowLine]),
    ).toEqual([[22, 24]]);
  });

  it('checks each examples block independently and preserves valid sibling blocks', () => {
    const outline: GherkinExampleBindingOutline = {
      ...validOutline,
      examples: [
        {
          line: 20,
          name: 'valid block',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
          headers: ['currency', 'amount'],
          rows: [{ line: 22, cells: ['USD', '10.00'] }],
        },
        {
          line: 30,
          name: 'missing binding block',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
          headers: ['currency'],
          rows: [{ line: 32, cells: ['GBP'] }],
        },
        {
          line: 40,
          name: 'duplicate column block',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-3' }],
          headers: ['currency', 'amount', 'currency'],
          rows: [{ line: 42, cells: ['JPY', '100', 'USD'] }],
        },
      ],
    };

    const result = analyzeGherkinExampleBindings({
      outlines: [outline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-3' },
      ],
      inventoryComplete: true,
    });

    expect(result.usableRows).toHaveLength(1);
    expect(result.usableRows[0]).toMatchObject({ examplesLine: 20, rowLine: 22 });

    expect(result.diagnostics.map((d) => [d.code, d.examplesLine])).toEqual([
      ['missing_placeholder_binding', 30],
      ['duplicate_column', 40],
    ]);
    expect(result.diagnostics[0]).toMatchObject({
      placeholder: 'amount',
      stepLines: [11, 12],
      evidenceLevel: 'model_inferred',
    });
    expect(result.diagnostics[1]).toMatchObject({
      column: 'currency',
      columnIndices: [0, 2],
      evidenceLevel: 'model_inferred',
    });

    const byId = new Map(result.coverage.targets.map((t) => [t.identifier, t]));
    expect(byId.get('acme/shop#42')?.status).toBe('referenced');
    expect(byId.get('acme/shop#42')?.gaps).toHaveLength(2);
    expect(byId.get('acme/roadmap/REQ-1')?.status).toBe('referenced');
    expect(byId.get('acme/roadmap/REQ-1')?.gaps).toEqual([]);
    expect(byId.get('acme/roadmap/REQ-2')?.status).toBe('uninstantiable');
    expect(byId.get('acme/roadmap/REQ-3')?.status).toBe('uninstantiable');
  });

  it('excludes ragged rows while preserving valid sibling rows in the same block', () => {
    const outline: GherkinExampleBindingOutline = {
      ...validOutline,
      examples: [
        {
          line: 20,
          name: 'mixed rows',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
          headers: ['currency', 'amount'],
          rows: [
            { line: 22, cells: ['USD', '10.00'] },
            { line: 23, cells: ['EUR'] },
            { line: 24, cells: ['GBP', '5.00', 'extra'] },
            { line: 25, cells: ['CAD', '12.00'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleBindings({
      outlines: [outline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
      ],
      inventoryComplete: true,
    });

    expect(result.usableRows.map((r) => r.rowLine)).toEqual([22, 25]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'ragged_row',
        examplesLine: 20,
        rowLine: 23,
        expectedColumns: 2,
        actualColumns: 1,
        evidenceLevel: 'model_inferred',
      }),
      expect.objectContaining({
        code: 'ragged_row',
        examplesLine: 20,
        rowLine: 24,
        expectedColumns: 2,
        actualColumns: 3,
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(result.gaps).toHaveLength(2);
    expect(result.gaps[0]).toMatchObject({
      identifier: 'acme/shop#42',
      examplesLine: 20,
      codes: ['ragged_row'],
      usableRowCount: 2,
    });
  });

  it('deduplicates repeated placeholders and collects all referencing step lines', () => {
    const outline: GherkinExampleBindingOutline = {
      path: 'features/auth.feature',
      line: 5,
      name: 'repeated placeholders',
      references: [{ kind: 'issue', identifier: 'acme/auth#7' }],
      steps: [
        {
          line: 6,
          text: 'Given <role> acts as <role>',
          placeholders: ['role', 'role'],
        },
        {
          line: 7,
          text: 'Then <role> sees <role>',
          placeholders: ['role'],
        },
      ],
      examples: [
        {
          line: 12,
          headers: ['other'],
          rows: [{ line: 14, cells: ['value'] }],
        },
      ],
    };

    const result = analyzeGherkinExampleBindings({
      outlines: [outline],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/auth#7' }],
      inventoryComplete: true,
    });

    expect(result.usableRows).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'missing_placeholder_binding',
      placeholder: 'role',
      stepLines: [6, 7],
    });
    expect(result.coverage.targets[0]?.status).toBe('uninstantiable');
  });

  it('ignores literal angle brackets that the caller did not mark as placeholders', () => {
    const outline: GherkinExampleBindingOutline = {
      path: 'features/compare.feature',
      line: 10,
      name: 'literal angle brackets',
      references: [{ kind: 'issue', identifier: 'acme/shop#50' }],
      steps: [
        {
          line: 11,
          text: 'Given response contains <tag> and x < y and <currency>',
          placeholders: ['currency'],
        },
      ],
      examples: [
        {
          line: 20,
          headers: ['currency'],
          rows: [{ line: 22, cells: ['USD'] }],
        },
      ],
    };

    const result = analyzeGherkinExampleBindings({
      outlines: [outline],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#50' }],
      inventoryComplete: true,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.usableRows).toHaveLength(1);
    expect(result.coverage.targets[0]?.status).toBe('referenced');
  });

  it('distinguishes empty examples blocks and outlines with no examples', () => {
    const result = analyzeGherkinExampleBindings({
      outlines: [
        {
          path: 'features/empty.feature',
          line: 10,
          name: 'empty block',
          references: [{ kind: 'issue', identifier: 'acme/shop#1' }],
          steps: [{ line: 11, text: 'Given <x>', placeholders: ['x'] }],
          examples: [
            {
              line: 15,
              references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-EMPTY' }],
              headers: ['x'],
              rows: [],
            },
          ],
        },
        {
          path: 'features/no-blocks.feature',
          line: 30,
          name: 'no blocks',
          references: [{ kind: 'issue', identifier: 'acme/shop#2' }],
          steps: [{ line: 31, text: 'Given <y>', placeholders: ['y'] }],
          examples: [],
        },
      ],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#1' },
        { kind: 'issue', identifier: 'acme/shop#2' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-EMPTY' },
      ],
      inventoryComplete: true,
    });

    expect(result.usableRows).toEqual([]);
    expect(result.diagnostics.map((d) => [d.code, d.path, d.examplesLine])).toEqual([
      ['empty_examples', 'features/empty.feature', 15],
      ['no_examples', 'features/no-blocks.feature', null],
    ]);
    expect(result.coverage.targets.map((t) => [t.identifier, t.status])).toEqual([
      ['acme/shop#1', 'uninstantiable'],
      ['acme/shop#2', 'uninstantiable'],
      ['acme/roadmap/REQ-EMPTY', 'uninstantiable'],
    ]);
  });

  it('handles empty and incomplete inventories deterministically', () => {
    const emptyComplete = analyzeGherkinExampleBindings({
      outlines: [],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#99' }],
      inventoryComplete: true,
    });
    expect(emptyComplete.coverage.targets[0]?.status).toBe('unreferenced');

    const emptyIncomplete = analyzeGherkinExampleBindings({
      outlines: [],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#99' }],
      inventoryComplete: false,
    });
    expect(emptyIncomplete.coverage.targets[0]?.status).toBe('unknown');

    const unmatchedOutline = analyzeGherkinExampleBindings({
      outlines: [validOutline],
      authorizedTargets: [],
      inventoryComplete: false,
    });
    expect(unmatchedOutline.correlation.missing).toEqual([
      expect.objectContaining({ identifier: 'acme/shop#42', status: 'unknown' }),
      expect.objectContaining({ identifier: 'acme/roadmap/REQ-1', status: 'unknown' }),
      expect.objectContaining({ identifier: 'acme/shop#42', status: 'unknown' }),
      expect.objectContaining({ identifier: 'acme/roadmap/REQ-1', status: 'unknown' }),
    ]);
  });

  it('reports ambiguous targets without promoting them to referenced', () => {
    const result = analyzeGherkinExampleBindings({
      outlines: [validOutline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', source: 'issue-link' },
        { kind: 'issue', identifier: 'acme/shop#42', source: 'project-field' },
      ],
      inventoryComplete: true,
    });

    expect(result.coverage.targets.every((t) => t.status === 'ambiguous')).toBe(true);
    expect(result.coverage.targets[0]?.candidates).toHaveLength(2);
    expect(result.correlation.resolved).toEqual([]);
    expect(result.correlation.ambiguous).toHaveLength(2);
  });

  it('produces identical output regardless of input ordering', () => {
    const reordered: GherkinExampleBindingOutline = {
      ...validOutline,
      steps: [...validOutline.steps].reverse(),
      examples: [
        {
          line: 30,
          name: 'second',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
          headers: ['currency'],
          rows: [{ line: 32, cells: ['USD'] }],
        },
        {
          ...validOutline.examples[0]!,
          rows: [...validOutline.examples[0]!.rows].reverse(),
        },
      ],
    };
    const forward: GherkinExampleBindingOutline = {
      ...reordered,
      steps: [...validOutline.steps],
      examples: [...reordered.examples].reverse(),
    };

    const a = analyzeGherkinExampleBindings({
      outlines: [forward],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#42' }],
      inventoryComplete: true,
    });
    const b = analyzeGherkinExampleBindings({
      outlines: [reordered],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#42' }],
      inventoryComplete: true,
    });

    expect(b).toEqual(a);
  });

  it('strips extra target fields and rejects malformed or unbounded inputs', () => {
    const result = analyzeGherkinExampleBindings({
      outlines: [validOutline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', body: 'PRIVATE BODY' } as never,
      ],
      inventoryComplete: true,
    });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');

    expect(() =>
      analyzeGherkinExampleBindings({
        outlines: [{ ...validOutline, path: '../escape.feature' }],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin example bindings input');

    expect(() =>
      analyzeGherkinExampleBindings({
        outlines: [{ ...validOutline, line: 0 }],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin example bindings input');

    expect(() =>
      analyzeGherkinExampleBindings({
        outlines: [
          {
            ...validOutline,
            examples: [
              {
                line: 20,
                headers: ['currency', 'amount'],
                rows: Array.from({ length: 10001 }, (_, idx) => ({
                  line: idx + 1,
                  cells: ['USD', '1'],
                })),
              },
            ],
          },
        ],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin example bindings input');
  });
});

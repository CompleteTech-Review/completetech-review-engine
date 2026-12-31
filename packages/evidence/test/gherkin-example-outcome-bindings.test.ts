import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinExampleOutcomeBindings,
  type GherkinOutcomeBindingOutline,
} from '../src/gherkin-example-outcome-bindings.js';

const outline = (
  overrides: Partial<GherkinOutcomeBindingOutline> = {},
): GherkinOutcomeBindingOutline => ({
  path: 'features/payments.feature',
  line: 10,
  name: 'process payment',
  references: [{ kind: 'issue', identifier: 'acme/shop#7' }],
  steps: [
    {
      line: 11,
      text: 'Given <currency>',
      placeholders: ['currency'],
      keyword: 'given',
      resolvedKeyword: 'given',
    },
    {
      line: 12,
      text: 'When paying <amount>',
      placeholders: ['amount'],
      keyword: 'when',
      resolvedKeyword: 'when',
    },
    {
      line: 13,
      text: 'Then status is <status>',
      placeholders: ['status'],
      keyword: 'then',
      resolvedKeyword: 'then',
    },
  ],
  examples: [
    {
      line: 20,
      headers: ['currency', 'amount', 'status'],
      rows: [
        { line: 21, cells: ['USD', '10', 'approved'] },
        { line: 22, cells: ['USD', '10', 'declined'] },
      ],
    },
  ],
  ...overrides,
});

const analyze = (outlines: GherkinOutcomeBindingOutline[]) =>
  analyzeGherkinExampleOutcomeBindings({
    outlines,
    authorizedTargets: [
      { kind: 'issue', identifier: 'acme/shop#7' },
      { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7' },
    ],
    inventoryComplete: true,
  });

describe('gherkin example outcome bindings', () => {
  it('finds conflicting outcomes across Examples blocks and preserves both locations and authorized references', () => {
    const result = analyze([
      outline({
        examples: [
          {
            line: 20,
            headers: ['currency', 'amount', 'status'],
            rows: [{ line: 21, cells: ['USD', '10', 'approved'] }],
          },
          {
            line: 30,
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7' }],
            headers: ['currency', 'amount', 'status'],
            rows: [{ line: 31, cells: ['USD', '10', 'declined'] }],
          },
        ],
      }),
    ]);
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        first: expect.objectContaining({ examplesLine: 20, rowLine: 21 }),
        second: expect.objectContaining({ examplesLine: 30, rowLine: 31 }),
        references: [
          { kind: 'issue', identifier: 'acme/shop#7' },
          { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7' },
        ],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('handles reordered columns, exact duplicate rows, and distinct setup/action tuples', () => {
    const result = analyze([
      outline({
        examples: [
          {
            line: 20,
            headers: ['status', 'amount', 'currency'],
            rows: [
              { line: 21, cells: ['approved', '10', 'USD'] },
              { line: 22, cells: ['approved', '10', 'USD'] },
              { line: 23, cells: ['declined', '10', 'USD'] },
              { line: 24, cells: ['declined', '11', 'USD'] },
            ],
          },
        ],
      }),
    ]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts.map(({ first, second }) => [first.rowLine, second.rowLine])).toEqual([
      [21, 23],
    ]);
    expect(JSON.stringify(result)).not.toContain('approved');
    expect(JSON.stringify(result)).not.toContain('declined');
  });

  it('does not treat placeholders from unclassified steps as assertions and preserves unbound coverage', () => {
    const result = analyze([
      outline({
        steps: [
          {
            line: 11,
            text: 'Given <currency>',
            placeholders: ['currency'],
            keyword: 'given',
            resolvedKeyword: 'given',
          },
          {
            line: 12,
            text: 'When paying <amount>',
            placeholders: ['amount'],
            keyword: 'when',
            resolvedKeyword: 'when',
          },
          {
            line: 13,
            text: 'And response includes <status>',
            placeholders: ['status'],
            keyword: 'and',
            resolvedKeyword: 'unknown',
          },
        ],
      }),
    ]);
    expect(result.conflicts).toEqual([]);
    expect(result.bindingAnalysis.usableRows).toHaveLength(2);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('preserves incomplete coverage when an assertion placeholder is unbound', () => {
    const result = analyze([
      outline({
        examples: [
          {
            line: 20,
            headers: ['currency', 'amount'],
            rows: [
              { line: 21, cells: ['USD', '10'] },
              { line: 22, cells: ['USD', '10'] },
            ],
          },
        ],
      }),
    ]);
    expect(result.conflicts).toEqual([]);
    expect(result.bindingAnalysis.usableRows).toEqual([]);
    expect(result.bindingAnalysis.diagnostics).toEqual([
      expect.objectContaining({ code: 'missing_placeholder_binding', placeholder: 'status' }),
    ]);
    expect(result.bindingAnalysis.coverage.targets[0]).toMatchObject({ status: 'uninstantiable' });
  });

  it('keeps separate scenario scopes independent', () => {
    const a = outline({
      line: 10,
      name: 'first scenario',
      examples: [
        {
          line: 20,
          headers: ['currency', 'amount', 'status'],
          rows: [{ line: 21, cells: ['USD', '10', 'approved'] }],
        },
      ],
    });
    const b = outline({
      line: 40,
      name: 'second scenario',
      examples: [
        {
          line: 50,
          headers: ['currency', 'amount', 'status'],
          rows: [{ line: 51, cells: ['USD', '10', 'declined'] }],
        },
      ],
    });
    expect(analyze([a, b]).conflicts).toEqual([]);
  });
});

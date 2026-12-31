import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinConflictingExampleOutcomes,
  GHERKIN_CONFLICTING_EXAMPLE_OUTCOMES_VERSION,
  type GherkinConflictingExampleOutline,
} from '../src/gherkin-conflicting-example-outcomes.js';

const baseOutline: GherkinConflictingExampleOutline = {
  path: 'features/pricing.feature',
  line: 10,
  name: 'calculates order discount',
  references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
  inputColumns: ['tier', 'amount'],
  expectedColumns: ['discount'],
  steps: [
    {
      line: 11,
      text: 'Given a <tier> customer spending <amount>',
      placeholders: ['tier', 'amount'],
    },
    {
      line: 12,
      text: 'Then the discount is <discount>',
      placeholders: ['discount'],
    },
  ],
  examples: [
    {
      line: 20,
      name: 'standard tiers',
      headers: ['tier', 'amount', 'discount'],
      rows: [
        { line: 22, cells: ['gold', '100', '20'] },
        { line: 23, cells: ['gold', '100', '15'] },
      ],
    },
  ],
};

describe('gherkin conflicting example outcomes', () => {
  it('detects contradictory expected tuples for the same input tuple without exposing cell text', () => {
    const result = analyzeGherkinConflictingExampleOutcomes({
      outlines: [baseOutline],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      inventoryComplete: true,
    });

    expect(result.version).toBe(GHERKIN_CONFLICTING_EXAMPLE_OUTCOMES_VERSION);
    expect(result.diagnostics).toEqual([]);
    expect(result.bindingDiagnostics).toEqual([]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toEqual({
      path: 'features/pricing.feature',
      outlineLine: 10,
      scenario: 'calculates order discount',
      kind: 'project_requirement',
      identifier: 'acme/roadmap/REQ-1',
      inputColumns: ['amount', 'tier'],
      expectedColumns: ['discount'],
      rowCount: 2,
      distinctExpectedCount: 2,
      variants: [
        {
          rows: [
            {
              path: 'features/pricing.feature',
              outlineLine: 10,
              examplesLine: 20,
              rowLine: 22,
              scenario: 'calculates order discount',
              examplesName: 'standard tiers',
            },
          ],
          evidenceLevel: 'model_inferred',
        },
        {
          rows: [
            {
              path: 'features/pricing.feature',
              outlineLine: 10,
              examplesLine: 20,
              rowLine: 23,
              scenario: 'calculates order discount',
              examplesName: 'standard tiers',
            },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
      evidenceLevel: 'model_inferred',
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('gold');
    expect(serialized).not.toContain('"20"');
    expect(serialized).not.toContain('"15"');
    expect(serialized).not.toMatch(/\b(executed|passed|failed|verified)\b/i);
    expect(result.summary).toMatchObject({
      outlineCount: 1,
      usableRowCount: 2,
      analyzedRowCount: 2,
      conflictCount: 1,
      diagnosticCount: 0,
      bindingDiagnosticCount: 0,
      evidenceLevel: 'model_inferred',
    });
    expect(result.coverage.targets[0]).toMatchObject({
      identifier: 'acme/roadmap/REQ-1',
      status: 'referenced',
      conflictCount: 1,
    });
  });

  it('handles column reordering across separate Examples blocks', () => {
    const outline: GherkinConflictingExampleOutline = {
      ...baseOutline,
      examples: [
        {
          line: 20,
          name: 'first order',
          headers: ['tier', 'amount', 'discount'],
          rows: [{ line: 22, cells: ['silver', '50', '5'] }],
        },
        {
          line: 30,
          name: 'reordered headers',
          headers: ['discount', 'amount', 'tier'],
          rows: [{ line: 32, cells: ['10', '50', 'silver'] }],
        },
      ],
    };

    const result = analyzeGherkinConflictingExampleOutcomes({
      outlines: [outline],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      inventoryComplete: true,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]?.variants.map((v) => v.rows[0]?.rowLine)).toEqual([22, 32]);
    expect(result.conflicts[0]?.variants.map((v) => v.rows[0]?.examplesLine)).toEqual([20, 30]);
    expect(JSON.stringify(result)).not.toContain('silver');
  });

  it('does not flag duplicate equivalent rows as contradictory', () => {
    const outline: GherkinConflictingExampleOutline = {
      ...baseOutline,
      examples: [
        {
          line: 20,
          name: 'block one',
          headers: ['tier', 'amount', 'discount'],
          rows: [
            { line: 22, cells: ['gold', '100', '20'] },
            { line: 23, cells: ['gold', '100', '20'] },
          ],
        },
        {
          line: 30,
          name: 'block two reordered',
          headers: ['discount', 'tier', 'amount'],
          rows: [{ line: 32, cells: ['20', 'gold', '100'] }],
        },
      ],
    };

    const result = analyzeGherkinConflictingExampleOutcomes({
      outlines: [outline],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      inventoryComplete: true,
    });

    expect(result.conflicts).toEqual([]);
    expect(result.summary.conflictCount).toBe(0);
    expect(result.coverage.targets[0]).toMatchObject({
      status: 'referenced',
      conflictCount: 0,
    });
  });

  it('groups duplicate agreeing rows together in variants when a third row conflicts', () => {
    const outline: GherkinConflictingExampleOutline = {
      ...baseOutline,
      examples: [
        {
          line: 20,
          headers: ['tier', 'amount', 'discount'],
          rows: [
            { line: 22, cells: ['gold', '100', '20'] },
            { line: 23, cells: ['gold', '100', '15'] },
            { line: 24, cells: ['gold', '100', '20'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinConflictingExampleOutcomes({
      outlines: [outline],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      inventoryComplete: true,
    });

    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]?.rowCount).toBe(3);
    expect(result.conflicts[0]?.distinctExpectedCount).toBe(2);
    expect(result.conflicts[0]?.variants.map((v) => v.rows.map((r) => r.rowLine))).toEqual([
      [22, 24],
      [23],
    ]);
  });

  it('avoids collisions on delimiter-containing cell values', () => {
    const outline: GherkinConflictingExampleOutline = {
      ...baseOutline,
      examples: [
        {
          line: 20,
          headers: ['tier', 'amount', 'discount'],
          rows: [
            { line: 22, cells: ['a|b', 'c', '10'] },
            { line: 23, cells: ['a', 'b|c', '20'] },
            { line: 24, cells: ['a\0b', 'c', '30'] },
            { line: 25, cells: ['a', 'b\0c', '40'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinConflictingExampleOutcomes({
      outlines: [outline],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      inventoryComplete: true,
    });

    expect(result.conflicts).toEqual([]);
  });

  it('keeps rows grouped separately across different requirements and outlines', () => {
    const outline: GherkinConflictingExampleOutline = {
      ...baseOutline,
      references: [],
      examples: [
        {
          line: 20,
          name: 'req one',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
          headers: ['tier', 'amount', 'discount'],
          rows: [{ line: 22, cells: ['gold', '100', '20'] }],
        },
        {
          line: 30,
          name: 'req two',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
          headers: ['tier', 'amount', 'discount'],
          rows: [{ line: 32, cells: ['gold', '100', '15'] }],
        },
      ],
    };

    const secondOutline: GherkinConflictingExampleOutline = {
      ...baseOutline,
      line: 50,
      name: 'calculates holiday discount',
      examples: [
        {
          line: 60,
          headers: ['tier', 'amount', 'discount'],
          rows: [{ line: 62, cells: ['gold', '100', '30'] }],
        },
      ],
    };

    const result = analyzeGherkinConflictingExampleOutcomes({
      outlines: [outline, secondOutline],
      authorizedTargets: [
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
      ],
      inventoryComplete: true,
    });

    expect(result.conflicts).toEqual([]);
  });

  it('ignores malformed sibling rows while still flagging conflicts among valid rows', () => {
    const outline: GherkinConflictingExampleOutline = {
      ...baseOutline,
      examples: [
        {
          line: 20,
          headers: ['tier', 'amount', 'discount'],
          rows: [
            { line: 22, cells: ['gold', '100', '20'] },
            { line: 23, cells: ['gold', '100'] },
            { line: 24, cells: ['gold', '100', '15'] },
          ],
        },
        {
          line: 30,
          headers: ['tier', 'amount', 'discount', 'tier'],
          rows: [{ line: 32, cells: ['gold', '100', '99', 'silver'] }],
        },
      ],
    };

    const result = analyzeGherkinConflictingExampleOutcomes({
      outlines: [outline],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      inventoryComplete: true,
    });

    expect(result.bindingDiagnostics.map((d) => d.code)).toEqual([
      'ragged_row',
      'duplicate_column',
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]?.variants.map((v) => v.rows.map((r) => r.rowLine))).toEqual([
      [22],
      [24],
    ]);
  });

  it('preserves unknown coverage for incomplete inventories and ambiguous targets', () => {
    const incomplete = analyzeGherkinConflictingExampleOutcomes({
      outlines: [],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-9' }],
      inventoryComplete: false,
    });
    expect(incomplete.coverage.targets[0]?.status).toBe('unknown');

    const ambiguous = analyzeGherkinConflictingExampleOutcomes({
      outlines: [baseOutline],
      authorizedTargets: [
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1', source: 'project-field' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1', source: 'issue-link' },
      ],
      inventoryComplete: true,
    });
    expect(ambiguous.conflicts).toEqual([]);
    expect(ambiguous.coverage.targets.every((t) => t.status === 'ambiguous')).toBe(true);
  });

  it('reports unsupported bindings and preserves unknown coverage for missing classified columns and unstable headers', () => {
    const missingColumnOutline: GherkinConflictingExampleOutline = {
      ...baseOutline,
      expectedColumns: ['missing_discount'],
      examples: [
        {
          line: 20,
          headers: ['tier', 'amount', 'discount'],
          rows: [{ line: 22, cells: ['gold', '100', '20'] }],
        },
      ],
    };

    const missingResult = analyzeGherkinConflictingExampleOutcomes({
      outlines: [missingColumnOutline],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      inventoryComplete: true,
    });

    expect(missingResult.conflicts).toEqual([]);
    expect(missingResult.diagnostics).toEqual([
      expect.objectContaining({
        code: 'missing_classified_column',
        examplesLine: 20,
        columns: ['missing_discount'],
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(missingResult.coverage.targets[0]?.status).toBe('unknown');

    const unstableHeaderOutline: GherkinConflictingExampleOutline = {
      ...baseOutline,
      examples: [
        {
          line: 20,
          headers: ['tier', 'amount', 'discount'],
          rows: [{ line: 22, cells: ['gold', '100', '20'] }],
        },
        {
          line: 30,
          headers: ['tier', 'amount', 'discount', 'region'],
          rows: [{ line: 32, cells: ['gold', '100', '15', 'US'] }],
        },
      ],
    };

    const unstableResult = analyzeGherkinConflictingExampleOutcomes({
      outlines: [unstableHeaderOutline],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      inventoryComplete: true,
    });

    expect(unstableResult.conflicts).toEqual([]);
    expect(unstableResult.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unstable_headers',
        examplesLine: null,
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(unstableResult.coverage.targets[0]?.status).toBe('unknown');
  });

  it('rejects overlapping, duplicate, empty, or unbounded column classifications', () => {
    expect(() =>
      analyzeGherkinConflictingExampleOutcomes({
        outlines: [
          {
            ...baseOutline,
            inputColumns: ['tier', 'discount'],
            expectedColumns: ['discount'],
          },
        ],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin conflicting example outcomes input');

    expect(() =>
      analyzeGherkinConflictingExampleOutcomes({
        outlines: [
          {
            ...baseOutline,
            inputColumns: ['tier', 'tier'],
            expectedColumns: ['discount'],
          },
        ],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin conflicting example outcomes input');

    expect(() =>
      analyzeGherkinConflictingExampleOutcomes({
        outlines: [
          {
            ...baseOutline,
            inputColumns: [],
            expectedColumns: ['discount'],
          },
        ],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin conflicting example outcomes input');

    expect(() =>
      analyzeGherkinConflictingExampleOutcomes({
        outlines: [
          {
            ...baseOutline,
            inputColumns: Array.from({ length: 10001 }, (_, idx) => `col_${idx}`),
            expectedColumns: ['discount'],
          },
        ],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin conflicting example outcomes input');
  });

  it('produces identical output regardless of input ordering', () => {
    const forward = analyzeGherkinConflictingExampleOutcomes({
      outlines: [
        {
          ...baseOutline,
          inputColumns: ['tier', 'amount'],
          examples: [
            {
              line: 20,
              name: 'a',
              headers: ['tier', 'amount', 'discount'],
              rows: [
                { line: 22, cells: ['gold', '100', '20'] },
                { line: 23, cells: ['gold', '100', '15'] },
              ],
            },
            {
              line: 30,
              name: 'b',
              headers: ['discount', 'amount', 'tier'],
              rows: [{ line: 32, cells: ['20', '100', 'gold'] }],
            },
          ],
        },
      ],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      inventoryComplete: true,
    });

    const reversed = analyzeGherkinConflictingExampleOutcomes({
      outlines: [
        {
          ...baseOutline,
          inputColumns: ['amount', 'tier'],
          examples: [
            {
              line: 30,
              name: 'b',
              headers: ['discount', 'amount', 'tier'],
              rows: [{ line: 32, cells: ['20', '100', 'gold'] }],
            },
            {
              line: 20,
              name: 'a',
              headers: ['tier', 'amount', 'discount'],
              rows: [
                { line: 23, cells: ['gold', '100', '15'] },
                { line: 22, cells: ['gold', '100', '20'] },
              ],
            },
          ],
        },
      ],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      inventoryComplete: true,
    });

    expect(reversed).toEqual(forward);
  });
});

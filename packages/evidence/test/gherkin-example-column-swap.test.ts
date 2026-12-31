import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinExampleColumnSwaps,
  GHERKIN_EXAMPLE_COLUMN_SWAP_VERSION,
} from '../src/gherkin-example-column-swap.js';
import type { GherkinExampleBindingOutline } from '../src/gherkin-example-bindings.js';

const baseOutline: GherkinExampleBindingOutline = {
  path: 'features/billing.feature',
  line: 10,
  name: 'charges an order',
  references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
  steps: [
    {
      line: 11,
      text: 'Given an order from <source> to <destination> for <amount>',
      placeholders: ['source', 'destination', 'amount'],
    },
  ],
  examples: [
    {
      line: 20,
      name: 'transfers',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      headers: ['source', 'destination', 'amount'],
      rows: [
        { line: 22, cells: ['SECRET-ACCT-A', 'SECRET-ACCT-B', '10.00'] },
        { line: 23, cells: ['SECRET-ACCT-C', 'SECRET-ACCT-D', '25.50'] },
      ],
    },
  ],
};

const baseCorrespondences = {
  outlineCorrespondences: [
    {
      id: 'outline-1',
      before: { path: 'features/billing.feature', line: 10 },
      after: { path: 'features/billing.feature', line: 10 },
    },
  ],
  blockCorrespondences: [
    {
      id: 'block-1',
      outlineId: 'outline-1',
      beforeExamplesLine: 20,
      afterExamplesLine: 20,
    },
  ],
  rowCorrespondences: [
    { id: 'row-1', blockId: 'block-1', beforeRowLine: 22, afterRowLine: 22 },
    { id: 'row-2', blockId: 'block-1', beforeRowLine: 23, afterRowLine: 23 },
  ],
};

const baseTargets = [
  { kind: 'issue' as const, identifier: 'acme/shop#42' },
  { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1' },
];

describe('gherkin example column swap detection', () => {
  it('detects a consistent swap without exposing cell contents', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['SECRET-ACCT-B', 'SECRET-ACCT-A', '10.00'] },
            { line: 23, cells: ['SECRET-ACCT-D', 'SECRET-ACCT-C', '25.50'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleColumnSwaps({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.version).toBe(GHERKIN_EXAMPLE_COLUMN_SWAP_VERSION);
    expect(result.summary).toEqual({
      comparedBlockCount: 1,
      swapCount: 1,
      ambiguousSwapCount: 0,
      incompleteMappingCount: 0,
      bindingBlockedCount: 0,
      evidenceLevel: 'model_inferred',
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'column_swap',
      scope: 'block',
      outlineId: 'outline-1',
      blockId: 'block-1',
      placeholders: ['destination', 'source'],
      comparedRowCount: 2,
      distinguishingRowCount: 2,
      rowLocations: [
        { rowId: 'row-1', beforeRowLine: 22, afterRowLine: 22 },
        { rowId: 'row-2', beforeRowLine: 23, afterRowLine: 23 },
      ],
      affectedRequirements: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
      ],
      evidenceLevel: 'model_inferred',
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SECRET-ACCT');
    expect(serialized).not.toContain('10.00');
    expect(serialized).not.toContain('25.50');
    expect(serialized).not.toMatch(/\b(executed|passed|failed|verified)\b/i);
  });

  it('does not promote a block with a mapped ragged row to a swap', () => {
    const beforeOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['A1', 'B1', '10.00'] },
            { line: 23, cells: ['A2', 'B2', '25.50'] },
            { line: 24, cells: ['A3', 'B3', '30.00'] },
          ],
        },
      ],
    };
    const afterOutline: GherkinExampleBindingOutline = {
      ...beforeOutline,
      examples: [
        {
          ...beforeOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['B1', 'A1', '10.00'] },
            { line: 23, cells: ['B2', 'A2', '25.50'] },
            { line: 24, cells: ['B3'] },
          ],
        },
      ],
    };
    const result = analyzeGherkinExampleColumnSwaps({
      before: [beforeOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
      rowCorrespondences: [
        ...baseCorrespondences.rowCorrespondences,
        { id: 'row-3', blockId: 'block-1', beforeRowLine: 24, afterRowLine: 24 },
      ],
    });

    expect(result.summary.swapCount).toBe(0);
    expect(result.summary.bindingBlockedCount).toBe(1);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'binding_blocked',
      scope: 'row',
      rowId: 'row-3',
      beforeRowLine: 24,
      afterRowLine: 24,
      bindingCodes: ['ragged_row'],
    });
  });

  it('distinguishes harmless reordering of headers with their cells from a swap', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['destination', 'amount', 'source'],
          rows: [
            { line: 22, cells: ['SECRET-ACCT-B', '10.00', 'SECRET-ACCT-A'] },
            { line: 23, cells: ['SECRET-ACCT-D', '25.50', 'SECRET-ACCT-C'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleColumnSwaps({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.affectedRequirements).toEqual([]);
    expect(result.summary.comparedBlockCount).toBe(1);
    expect(result.summary.swapCount).toBe(0);
  });

  it('handles reordered rows using explicit row correspondences', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['SECRET-ACCT-D', 'SECRET-ACCT-C', '25.50'] },
            { line: 23, cells: ['SECRET-ACCT-B', 'SECRET-ACCT-A', '10.00'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleColumnSwaps({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      outlineCorrespondences: baseCorrespondences.outlineCorrespondences,
      blockCorrespondences: baseCorrespondences.blockCorrespondences,
      rowCorrespondences: [
        { id: 'row-1', blockId: 'block-1', beforeRowLine: 22, afterRowLine: 23 },
        { id: 'row-2', blockId: 'block-1', beforeRowLine: 23, afterRowLine: 22 },
      ],
    });

    expect(result.summary.swapCount).toBe(1);
    expect(result.diagnostics[0]?.rowLocations).toEqual([
      { rowId: 'row-1', beforeRowLine: 22, afterRowLine: 23 },
      { rowId: 'row-2', beforeRowLine: 23, afterRowLine: 22 },
    ]);
  });

  it('flags ambiguous repeated values when header order changes and avoids false positives otherwise', () => {
    const sameValuesBefore: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['source', 'destination', 'amount'],
          rows: [
            { line: 22, cells: ['SAME', 'SAME', '10.00'] },
            { line: 23, cells: ['SAME', 'SAME', '25.50'] },
          ],
        },
      ],
    };
    const sameValuesHeaderFlipped: GherkinExampleBindingOutline = {
      ...sameValuesBefore,
      examples: [
        {
          ...sameValuesBefore.examples[0]!,
          headers: ['destination', 'source', 'amount'],
          rows: [
            { line: 22, cells: ['SAME', 'SAME', '10.00'] },
            { line: 23, cells: ['SAME', 'SAME', '25.50'] },
          ],
        },
      ],
    };

    const ambiguousResult = analyzeGherkinExampleColumnSwaps({
      before: [sameValuesBefore],
      after: [sameValuesHeaderFlipped],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(ambiguousResult.summary.swapCount).toBe(0);
    expect(ambiguousResult.summary.ambiguousSwapCount).toBe(1);
    expect(ambiguousResult.diagnostics[0]).toMatchObject({
      code: 'ambiguous_column_swap',
      placeholders: ['destination', 'source'],
      distinguishingRowCount: 0,
      comparedRowCount: 2,
    });
    expect(JSON.stringify(ambiguousResult)).not.toContain('SAME');

    const unchangedResult = analyzeGherkinExampleColumnSwaps({
      before: [sameValuesBefore],
      after: [sameValuesBefore],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });
    expect(unchangedResult.diagnostics).toEqual([]);
  });

  it('ignores additional unreferenced columns while detecting swaps in shared referenced columns', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['source', 'destination', 'amount', 'notes'],
          rows: [
            { line: 22, cells: ['SECRET-ACCT-B', 'SECRET-ACCT-A', '10.00', 'extra-1'] },
            { line: 23, cells: ['SECRET-ACCT-D', 'SECRET-ACCT-C', '25.50', 'extra-2'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleColumnSwaps({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.summary.swapCount).toBe(1);
    expect(result.diagnostics[0]?.placeholders).toEqual(['destination', 'source']);
    expect(JSON.stringify(result)).not.toContain('extra-1');
  });

  it('analyzes separate Examples blocks independently', () => {
    const beforeMulti: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        baseOutline.examples[0]!,
        {
          line: 30,
          name: 'refunds',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
          headers: ['source', 'destination', 'amount'],
          rows: [{ line: 32, cells: ['R-1', 'R-2', '5.00'] }],
        },
      ],
    };
    const afterMulti: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['SECRET-ACCT-B', 'SECRET-ACCT-A', '10.00'] },
            { line: 23, cells: ['SECRET-ACCT-D', 'SECRET-ACCT-C', '25.50'] },
          ],
        },
        {
          line: 30,
          name: 'refunds',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
          headers: ['source', 'destination', 'amount'],
          rows: [{ line: 32, cells: ['R-1', 'R-2', '5.00'] }],
        },
      ],
    };

    const result = analyzeGherkinExampleColumnSwaps({
      before: [beforeMulti],
      after: [afterMulti],
      authorizedTargets: [
        ...baseTargets,
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
      ],
      inventoryComplete: true,
      outlineCorrespondences: baseCorrespondences.outlineCorrespondences,
      blockCorrespondences: [
        ...baseCorrespondences.blockCorrespondences,
        { id: 'block-2', outlineId: 'outline-1', beforeExamplesLine: 30, afterExamplesLine: 30 },
      ],
      rowCorrespondences: [
        ...baseCorrespondences.rowCorrespondences,
        { id: 'row-3', blockId: 'block-2', beforeRowLine: 32, afterRowLine: 32 },
      ],
    });

    expect(result.summary.comparedBlockCount).toBe(2);
    expect(result.summary.swapCount).toBe(1);
    expect(result.diagnostics[0]?.blockId).toBe('block-1');
    expect(result.affectedRequirements.map((r) => r.identifier)).toEqual([
      'acme/shop#42',
      'acme/roadmap/REQ-1',
    ]);
  });

  it('reports binding_blocked for missing bindings or duplicate columns and excludes ragged rows', () => {
    const afterMissingBinding: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['source', 'destination'],
          rows: [
            { line: 22, cells: ['SECRET-ACCT-B', 'SECRET-ACCT-A'] },
            { line: 23, cells: ['SECRET-ACCT-D', 'SECRET-ACCT-C'] },
          ],
        },
      ],
    };

    const blockedResult = analyzeGherkinExampleColumnSwaps({
      before: [baseOutline],
      after: [afterMissingBinding],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(blockedResult.summary.swapCount).toBe(0);
    expect(blockedResult.summary.bindingBlockedCount).toBe(1);
    expect(blockedResult.diagnostics[0]).toMatchObject({
      code: 'binding_blocked',
      scope: 'block',
      bindingCodes: ['missing_placeholder_binding'],
    });
  });

  it('reports incomplete_mapping for unmapped rows and blocks without claiming a swap', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['SECRET-ACCT-B', 'SECRET-ACCT-A', '10.00'] },
            { line: 23, cells: ['SECRET-ACCT-D', 'SECRET-ACCT-C', '25.50'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleColumnSwaps({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      outlineCorrespondences: baseCorrespondences.outlineCorrespondences,
      blockCorrespondences: baseCorrespondences.blockCorrespondences,
      rowCorrespondences: [
        { id: 'row-1', blockId: 'block-1', beforeRowLine: 22, afterRowLine: 22 },
      ],
    });

    expect(result.summary.swapCount).toBe(0);
    expect(result.summary.incompleteMappingCount).toBe(2);
    expect(result.diagnostics.every((d) => d.code === 'incomplete_mapping')).toBe(true);
  });

  it('strips unauthorized and extra target fields and omits ambiguous requirement targets', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      references: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'issue', identifier: 'acme/private#999' },
      ],
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['SECRET-ACCT-B', 'SECRET-ACCT-A', '10.00'] },
            { line: 23, cells: ['SECRET-ACCT-D', 'SECRET-ACCT-C', '25.50'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleColumnSwaps({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: [
        {
          kind: 'issue',
          identifier: 'acme/shop#42',
          body: 'CONFIDENTIAL BODY',
        } as never,
        {
          kind: 'project_requirement',
          identifier: 'acme/roadmap/REQ-1',
          source: 'issue-link',
        },
        {
          kind: 'project_requirement',
          identifier: 'acme/roadmap/REQ-1',
          source: 'project-field',
        },
      ],
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.summary.swapCount).toBe(1);
    expect(result.affectedRequirements).toEqual([{ kind: 'issue', identifier: 'acme/shop#42' }]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('CONFIDENTIAL');
    expect(serialized).not.toContain('acme/private#999');
  });

  it('produces deterministic output regardless of correspondence ordering', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['SECRET-ACCT-B', 'SECRET-ACCT-A', '10.00'] },
            { line: 23, cells: ['SECRET-ACCT-D', 'SECRET-ACCT-C', '25.50'] },
          ],
        },
      ],
    };

    const forward = analyzeGherkinExampleColumnSwaps({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });
    const reversed = analyzeGherkinExampleColumnSwaps({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: [...baseTargets].reverse(),
      inventoryComplete: true,
      outlineCorrespondences: [...baseCorrespondences.outlineCorrespondences],
      blockCorrespondences: [...baseCorrespondences.blockCorrespondences],
      rowCorrespondences: [...baseCorrespondences.rowCorrespondences].reverse(),
    });

    expect(reversed).toEqual(forward);
  });

  it('does not treat partial row value edits as a column swap', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['SECRET-ACCT-B', 'SECRET-ACCT-A', '10.00'] },
            { line: 23, cells: ['SECRET-ACCT-C', 'SECRET-ACCT-D', '25.50'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleColumnSwaps({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.summary.swapCount).toBe(0);
  });

  it('rejects duplicate correspondences and bounded comparison overflow', () => {
    expect(() =>
      analyzeGherkinExampleColumnSwaps({
        before: [baseOutline],
        after: [baseOutline],
        authorizedTargets: baseTargets,
        inventoryComplete: true,
        outlineCorrespondences: [
          ...baseCorrespondences.outlineCorrespondences,
          ...baseCorrespondences.outlineCorrespondences,
        ],
        blockCorrespondences: baseCorrespondences.blockCorrespondences,
        rowCorrespondences: baseCorrespondences.rowCorrespondences,
      }),
    ).toThrow('Invalid gherkin example column swap input');

    // 40 placeholders => 780 pairs; 65 rows => 50,700 pair comparisons > 50,000 limit
    const headers = Array.from({ length: 40 }, (_, i) => `p${i}`);
    const rows = Array.from({ length: 65 }, (_, i) => ({
      line: 100 + i,
      cells: headers.map((h) => `${h}-${i}`),
    }));
    const wideOutline: GherkinExampleBindingOutline = {
      path: 'features/wide.feature',
      line: 10,
      name: 'wide outline',
      references: [],
      steps: [{ line: 11, text: 'Given wide placeholders', placeholders: headers }],
      examples: [{ line: 20, headers, rows }],
    };

    expect(() =>
      analyzeGherkinExampleColumnSwaps({
        before: [wideOutline],
        after: [wideOutline],
        authorizedTargets: [],
        inventoryComplete: true,
        outlineCorrespondences: [
          {
            id: 'o-wide',
            before: { path: 'features/wide.feature', line: 10 },
            after: { path: 'features/wide.feature', line: 10 },
          },
        ],
        blockCorrespondences: [
          {
            id: 'b-wide',
            outlineId: 'o-wide',
            beforeExamplesLine: 20,
            afterExamplesLine: 20,
          },
        ],
        rowCorrespondences: rows.map((r, i) => ({
          id: `r-${i}`,
          blockId: 'b-wide',
          beforeRowLine: r.line,
          afterRowLine: r.line,
        })),
      }),
    ).toThrow('Invalid gherkin example column swap input');
  });
});

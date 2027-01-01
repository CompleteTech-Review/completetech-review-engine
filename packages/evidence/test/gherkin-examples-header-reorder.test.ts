import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinExamplesHeaderReorders,
  GHERKIN_EXAMPLES_HEADER_REORDER_VERSION,
} from '../src/gherkin-examples-header-reorder.js';
import type { GherkinExampleBindingOutline } from '../src/gherkin-example-bindings.js';

const baseOutline: GherkinExampleBindingOutline = {
  path: 'features/transfer.feature',
  line: 10,
  name: 'transfers funds',
  references: [{ kind: 'issue', identifier: 'acme/bank#101' }],
  steps: [
    {
      line: 11,
      text: 'Given an account <source> transferring to <destination>',
      placeholders: ['source', 'destination'],
    },
    {
      line: 12,
      text: 'When the amount is <amount>',
      placeholders: ['amount'],
    },
  ],
  examples: [
    {
      line: 20,
      name: 'valid transfers',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7' }],
      headers: ['source', 'destination', 'amount'],
      rows: [
        { line: 22, cells: ['SECRET-SRC-1', 'SECRET-DST-1', '100.00'] },
        { line: 23, cells: ['SECRET-SRC-2', 'SECRET-DST-2', '250.50'] },
      ],
    },
  ],
};

const baseTargets = [
  { kind: 'issue' as const, identifier: 'acme/bank#101' },
  { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-7' },
];

describe('gherkin examples header reorder detection', () => {
  it('detects a three-column header rotation leaving body cells in place without exposing cell contents', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          // col 0: source -> amount, col 1: destination -> source, col 2: amount -> destination
          headers: ['amount', 'source', 'destination'],
        },
      ],
    };

    const result = analyzeGherkinExamplesHeaderReorders({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });

    expect(result.version).toBe(GHERKIN_EXAMPLES_HEADER_REORDER_VERSION);
    expect(result.summary).toEqual({
      comparedBlockCount: 1,
      headerRotationCount: 1,
      bindingBlockedCount: 0,
      ambiguousIdentityCount: 0,
      unresolvedTargetCount: 0,
      evidenceLevel: 'model_inferred',
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'header_rotation',
      scope: 'block',
      path: 'features/transfer.feature',
      beforeOutlineLine: 10,
      afterOutlineLine: 10,
      beforeExamplesLine: 20,
      afterExamplesLine: 20,
      scenario: 'transfers funds',
      examplesName: 'valid transfers',
      cycleHeaders: ['amount', 'destination', 'source'],
      affectedPlaceholders: ['amount', 'destination', 'source'],
      stepLines: [11, 12],
      cycleLength: 3,
      comparedRowCount: 2,
      affectedRequirements: [
        { kind: 'issue', identifier: 'acme/bank#101' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7' },
      ],
      evidenceLevel: 'model_inferred',
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SECRET-SRC');
    expect(serialized).not.toContain('SECRET-DST');
    expect(serialized).not.toContain('100.00');
    expect(serialized).not.toContain('250.50');
    expect(serialized).not.toMatch(/\b(executed|passed|failed|verified)\b/i);
  });

  it('detects a four-column header rotation', () => {
    const beforeOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      steps: [
        {
          line: 11,
          text: 'Given <a> <b> <c> <d>',
          placeholders: ['a', 'b', 'c', 'd'],
        },
      ],
      examples: [
        {
          line: 20,
          name: 'quad',
          headers: ['a', 'b', 'c', 'd'],
          rows: [{ line: 22, cells: ['1', '2', '3', '4'] }],
        },
      ],
    };
    const afterOutline: GherkinExampleBindingOutline = {
      ...beforeOutline,
      examples: [
        {
          ...beforeOutline.examples[0]!,
          headers: ['d', 'a', 'b', 'c'],
        },
      ],
    };

    const result = analyzeGherkinExamplesHeaderReorders({
      before: [beforeOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });

    expect(result.summary.headerRotationCount).toBe(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'header_rotation',
      cycleLength: 4,
      cycleHeaders: ['a', 'd', 'c', 'b'],
      affectedPlaceholders: ['a', 'b', 'c', 'd'],
    });
  });

  it('ignores pairwise column swaps (cycles of length 2)', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['destination', 'source', 'amount'],
        },
      ],
    };

    const result = analyzeGherkinExamplesHeaderReorders({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });

    expect(result.summary.comparedBlockCount).toBe(1);
    expect(result.summary.headerRotationCount).toBe(0);
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores harmless simultaneous column moves where cells move with their headers', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['amount', 'source', 'destination'],
          rows: [
            { line: 22, cells: ['100.00', 'SECRET-SRC-1', 'SECRET-DST-1'] },
            { line: 23, cells: ['250.50', 'SECRET-SRC-2', 'SECRET-DST-2'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExamplesHeaderReorders({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });

    expect(result.summary.comparedBlockCount).toBe(1);
    expect(result.summary.headerRotationCount).toBe(0);
    expect(result.diagnostics).toEqual([]);
  });

  it('detects a three-column rotation even when other columns move harmlessly', () => {
    const beforeOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      steps: [
        ...baseOutline.steps,
        { line: 13, text: 'Then currency is <currency>', placeholders: ['currency'] },
      ],
      examples: [
        {
          line: 20,
          name: 'valid transfers',
          headers: ['source', 'destination', 'amount', 'currency', 'note'],
          rows: [
            { line: 22, cells: ['A1', 'B1', '10', 'USD', 'first'] },
            { line: 23, cells: ['A2', 'B2', '20', 'EUR', 'second'] },
          ],
        },
      ],
    };
    const afterOutline: GherkinExampleBindingOutline = {
      ...beforeOutline,
      examples: [
        {
          line: 20,
          name: 'valid transfers',
          // First 3 rotate with cells left in place; last 2 swap harmlessly with their cells.
          headers: ['amount', 'source', 'destination', 'note', 'currency'],
          rows: [
            { line: 22, cells: ['A1', 'B1', '10', 'first', 'USD'] },
            { line: 23, cells: ['A2', 'B2', '20', 'second', 'EUR'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExamplesHeaderReorders({
      before: [beforeOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });

    expect(result.summary.headerRotationCount).toBe(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'header_rotation',
      cycleHeaders: ['amount', 'destination', 'source'],
      affectedPlaceholders: ['amount', 'destination', 'source'],
    });
  });

  it('ignores repeated equal values where effective substitutions do not change', () => {
    const beforeOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['same', 'same', 'same'] },
            { line: 23, cells: ['other', 'other', 'other'] },
          ],
        },
      ],
    };
    const afterOutline: GherkinExampleBindingOutline = {
      ...beforeOutline,
      examples: [
        {
          ...beforeOutline.examples[0]!,
          headers: ['amount', 'source', 'destination'],
        },
      ],
    };

    const result = analyzeGherkinExamplesHeaderReorders({
      before: [beforeOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });

    expect(result.summary.comparedBlockCount).toBe(1);
    expect(result.summary.headerRotationCount).toBe(0);
  });

  it('ignores cyclic-symmetric rows but preserves row multiplicity when symmetry is broken', () => {
    const symmetricBefore: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['source', 'destination', 'amount'],
          rows: [
            { line: 22, cells: ['1', '2', '3'] },
            { line: 23, cells: ['2', '3', '1'] },
            { line: 24, cells: ['3', '1', '2'] },
          ],
        },
      ],
    };
    const symmetricAfter: GherkinExampleBindingOutline = {
      ...symmetricBefore,
      examples: [
        {
          ...symmetricBefore.examples[0]!,
          headers: ['amount', 'source', 'destination'],
        },
      ],
    };

    const symmetricResult = analyzeGherkinExamplesHeaderReorders({
      before: [symmetricBefore],
      after: [symmetricAfter],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });
    expect(symmetricResult.summary.headerRotationCount).toBe(0);

    // Duplicating one row breaks symmetry in the multiset (a Set would miss this).
    const asymmetricBefore: GherkinExampleBindingOutline = {
      ...symmetricBefore,
      examples: [
        {
          ...symmetricBefore.examples[0]!,
          rows: [...symmetricBefore.examples[0]!.rows, { line: 25, cells: ['1', '2', '3'] }],
        },
      ],
    };
    const asymmetricAfter: GherkinExampleBindingOutline = {
      ...asymmetricBefore,
      examples: [
        {
          ...asymmetricBefore.examples[0]!,
          headers: ['amount', 'source', 'destination'],
        },
      ],
    };

    const asymmetricResult = analyzeGherkinExamplesHeaderReorders({
      before: [asymmetricBefore],
      after: [asymmetricAfter],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });
    expect(asymmetricResult.summary.headerRotationCount).toBe(1);
    expect(asymmetricResult.diagnostics[0]?.comparedRowCount).toBe(4);
  });

  it('does not report when row multiplicity changes between revisions', () => {
    const beforeOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['1', '2', '3'] },
            { line: 23, cells: ['1', '2', '3'] },
            { line: 24, cells: ['2', '3', '1'] },
          ],
        },
      ],
    };
    const afterOutline: GherkinExampleBindingOutline = {
      ...beforeOutline,
      examples: [
        {
          ...beforeOutline.examples[0]!,
          headers: ['amount', 'source', 'destination'],
          rows: [
            { line: 22, cells: ['1', '2', '3'] },
            { line: 23, cells: ['2', '3', '1'] },
            { line: 24, cells: ['2', '3', '1'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExamplesHeaderReorders({
      before: [beforeOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });

    expect(result.summary.headerRotationCount).toBe(0);
  });

  it('handles unused columns in rotated cycles', () => {
    const allUnusedBefore: GherkinExampleBindingOutline = {
      ...baseOutline,
      steps: [{ line: 11, text: 'Given a fixed step', placeholders: [] }],
      examples: [
        {
          line: 20,
          name: 'unused',
          headers: ['u1', 'u2', 'u3'],
          rows: [{ line: 22, cells: ['x', 'y', 'z'] }],
        },
      ],
    };
    const allUnusedAfter: GherkinExampleBindingOutline = {
      ...allUnusedBefore,
      examples: [{ ...allUnusedBefore.examples[0]!, headers: ['u3', 'u1', 'u2'] }],
    };

    const unusedResult = analyzeGherkinExamplesHeaderReorders({
      before: [allUnusedBefore],
      after: [allUnusedAfter],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });
    expect(unusedResult.summary.headerRotationCount).toBe(0);

    const partialBefore: GherkinExampleBindingOutline = {
      ...baseOutline,
      steps: [
        {
          line: 11,
          text: 'Given <source> to <destination>',
          placeholders: ['source', 'destination'],
        },
      ],
      examples: [
        {
          line: 20,
          name: 'partial',
          headers: ['source', 'destination', 'unused'],
          rows: [{ line: 22, cells: ['A', 'B', 'C'] }],
        },
      ],
    };
    const partialAfter: GherkinExampleBindingOutline = {
      ...partialBefore,
      examples: [{ ...partialBefore.examples[0]!, headers: ['unused', 'source', 'destination'] }],
    };

    const partialResult = analyzeGherkinExamplesHeaderReorders({
      before: [partialBefore],
      after: [partialAfter],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });
    expect(partialResult.summary.headerRotationCount).toBe(1);
    expect(partialResult.diagnostics[0]).toMatchObject({
      cycleHeaders: ['destination', 'source', 'unused'],
      affectedPlaceholders: ['destination', 'source'],
      stepLines: [11],
    });
  });

  it('detects rotations when rows are reordered', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['amount', 'source', 'destination'],
          rows: [
            { line: 22, cells: ['SECRET-SRC-2', 'SECRET-DST-2', '250.50'] },
            { line: 23, cells: ['SECRET-SRC-1', 'SECRET-DST-1', '100.00'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExamplesHeaderReorders({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });

    expect(result.summary.headerRotationCount).toBe(1);
    expect(result.diagnostics[0]?.code).toBe('header_rotation');
  });

  it('blocks comparison on duplicate headers and ragged rows', () => {
    const duplicateAfter: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['source', 'source', 'amount'],
        },
      ],
    };

    const duplicateResult = analyzeGherkinExamplesHeaderReorders({
      before: [baseOutline],
      after: [duplicateAfter],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });

    expect(duplicateResult.summary.headerRotationCount).toBe(0);
    expect(duplicateResult.summary.bindingBlockedCount).toBe(1);
    expect(duplicateResult.diagnostics[0]).toMatchObject({
      code: 'binding_blocked',
      bindingCodes: ['duplicate_column', 'missing_placeholder_binding'],
      evidenceLevel: 'model_inferred',
    });

    const raggedAfter: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['amount', 'source', 'destination'],
          rows: [
            { line: 22, cells: ['SECRET-SRC-1', 'SECRET-DST-1'] },
            { line: 23, cells: ['SECRET-SRC-2', 'SECRET-DST-2', '250.50'] },
          ],
        },
      ],
    };

    const raggedResult = analyzeGherkinExamplesHeaderReorders({
      before: [baseOutline],
      after: [raggedAfter],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });

    expect(raggedResult.summary.headerRotationCount).toBe(0);
    expect(raggedResult.summary.bindingBlockedCount).toBe(1);
    expect(raggedResult.diagnostics[0]?.bindingCodes).toContain('ragged_row');
  });

  it('reports ambiguous outline and block identities without comparing them', () => {
    const duplicateOutlines: GherkinExampleBindingOutline[] = [
      baseOutline,
      { ...baseOutline, line: 40 },
    ];
    const outlineResult = analyzeGherkinExamplesHeaderReorders({
      before: duplicateOutlines,
      after: [baseOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });
    expect(outlineResult.summary.ambiguousIdentityCount).toBe(1);
    expect(outlineResult.summary.headerRotationCount).toBe(0);
    expect(outlineResult.diagnostics[0]).toMatchObject({
      code: 'ambiguous_identity',
      scope: 'outline',
    });

    const duplicateBlockAfter: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['amount', 'source', 'destination'],
        },
        {
          ...baseOutline.examples[0]!,
          line: 30,
          headers: ['amount', 'source', 'destination'],
        },
      ],
    };
    const blockResult = analyzeGherkinExamplesHeaderReorders({
      before: [baseOutline],
      after: [duplicateBlockAfter],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
    });
    expect(blockResult.summary.ambiguousIdentityCount).toBe(1);
    expect(blockResult.summary.headerRotationCount).toBe(0);
    expect(blockResult.diagnostics[0]).toMatchObject({
      code: 'ambiguous_identity',
      scope: 'block',
      examplesName: 'valid transfers',
    });
  });

  it('omits unresolved and ambiguous trace targets and strips extra target metadata', () => {
    const outlineWithUnresolved: GherkinExampleBindingOutline = {
      ...baseOutline,
      references: [
        { kind: 'issue', identifier: 'acme/bank#101' },
        { kind: 'issue', identifier: 'acme/private#999' },
      ],
      examples: [
        {
          ...baseOutline.examples[0]!,
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7' }],
        },
      ],
    };
    const afterOutline: GherkinExampleBindingOutline = {
      ...outlineWithUnresolved,
      examples: [
        {
          ...outlineWithUnresolved.examples[0]!,
          headers: ['amount', 'source', 'destination'],
        },
      ],
    };

    const authorizedWithExtra = [
      {
        kind: 'issue' as const,
        identifier: 'acme/bank#101',
        source: 'github',
        body: 'SENSITIVE-ISSUE-BODY',
      },
      // Ambiguous across two sources: must be excluded from affectedRequirements.
      {
        kind: 'project_requirement' as const,
        identifier: 'acme/roadmap/REQ-7',
        source: 'source-a',
      },
      {
        kind: 'project_requirement' as const,
        identifier: 'acme/roadmap/REQ-7',
        source: 'source-b',
      },
    ];

    const result = analyzeGherkinExamplesHeaderReorders({
      before: [outlineWithUnresolved],
      after: [afterOutline],
      authorizedTargets: authorizedWithExtra,
      inventoryComplete: true,
    });

    expect(result.summary.headerRotationCount).toBe(1);
    expect(result.summary.unresolvedTargetCount).toBe(2);
    expect(result.affectedRequirements).toEqual([
      { kind: 'issue', identifier: 'acme/bank#101', source: 'github' },
    ]);
    expect(JSON.stringify(result)).not.toContain('SENSITIVE-ISSUE-BODY');
    expect(JSON.stringify(result)).not.toContain('acme/private#999');
  });

  it('rejects malformed top-level input', () => {
    expect(() =>
      analyzeGherkinExamplesHeaderReorders({
        before: [],
        after: [],
        authorizedTargets: [{ kind: 'issue', identifier: 'invalid-no-slash' }],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin examples header reorder input');
  });
});

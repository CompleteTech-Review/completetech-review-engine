import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinOutlineOutcomeCollapse,
  GHERKIN_OUTLINE_OUTCOME_COLLAPSE_VERSION,
  MAX_SINGLE_STEP_CHARS,
  type GherkinOutlineOutcomeCollapseInput,
  type GherkinOutcomeCollapseOutline,
  type GherkinOutcomeCollapseStep,
} from '../src/gherkin-outline-outcome-collapse.js';

const issueTarget = { kind: 'issue' as const, identifier: 'acme/shop#42', source: 'github' };

function spanFor(text: string, name: string) {
  const token = `<${name}>`;
  const start = text.indexOf(token);
  if (start === -1) throw new Error(`Missing token ${token} in "${text}"`);
  return { start, end: start + token.length, name };
}

function makeStep(
  line: number,
  keyword: GherkinOutcomeCollapseStep['keyword'],
  resolvedKeyword: GherkinOutcomeCollapseStep['resolvedKeyword'],
  text: string,
  placeholders: readonly string[] = [],
  argumentKind: GherkinOutcomeCollapseStep['argumentKind'] = 'none',
): GherkinOutcomeCollapseStep {
  return {
    line,
    keyword,
    resolvedKeyword,
    text,
    placeholders,
    placeholderSpans: placeholders.map((name) => spanFor(text, name)),
    argumentKind,
  };
}

function makePreviousOutline(
  overrides: Partial<GherkinOutcomeCollapseOutline> = {},
): GherkinOutcomeCollapseOutline {
  return {
    id: 'outline-charge',
    path: 'features/billing.feature',
    line: 10,
    name: 'authorizes a payment',
    references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
    steps: [
      makeStep(11, 'given', 'given', 'a card order of <amount>', ['amount']),
      makeStep(12, 'when', 'when', 'the gateway processes <method>', ['method']),
      makeStep(13, 'then', 'then', 'the payment status is <status>', ['status']),
    ],
    examples: [
      {
        line: 20,
        name: 'card outcomes',
        headers: ['amount', 'method', 'status'],
        rows: [
          { line: 22, cells: ['10.00', 'debit', 'approved_secret'] },
          { line: 23, cells: ['999.00', 'credit', 'declined_secret'] },
        ],
      },
    ],
    ...overrides,
  };
}

function makeHeadOutline(
  overrides: Partial<GherkinOutcomeCollapseOutline> = {},
): GherkinOutcomeCollapseOutline {
  return {
    id: 'outline-charge',
    path: 'features/billing.feature',
    line: 10,
    name: 'authorizes a payment',
    references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
    steps: [
      makeStep(11, 'given', 'given', 'a card order of <amount>', ['amount']),
      makeStep(12, 'when', 'when', 'the gateway processes <method>', ['method']),
      makeStep(13, 'then', 'then', 'the payment status is ok', []),
    ],
    examples: [
      {
        line: 20,
        name: 'card outcomes',
        headers: ['amount', 'method', 'status'],
        rows: [
          { line: 22, cells: ['10.00', 'debit', 'approved_secret'] },
          { line: 23, cells: ['999.00', 'credit', 'declined_secret'] },
        ],
      },
    ],
    ...overrides,
  };
}

function makeBaseInput(
  overrides: Partial<GherkinOutlineOutcomeCollapseInput> = {},
): GherkinOutlineOutcomeCollapseInput {
  return {
    previous: {
      outlines: [makePreviousOutline()],
      authorizedTargets: [
        { ...issueTarget, body: 'CONFIDENTIAL_TARGET_BODY' } as typeof issueTarget,
      ],
      inventoryComplete: true,
      parseComplete: true,
      dialectKnown: true,
    },
    head: {
      outlines: [makeHeadOutline()],
      authorizedTargets: [
        { ...issueTarget, body: 'CONFIDENTIAL_TARGET_BODY' } as typeof issueTarget,
      ],
      inventoryComplete: true,
      parseComplete: true,
      dialectKnown: true,
    },
    outlineCorrespondences: [
      {
        id: 'o1',
        previous: { path: 'features/billing.feature', line: 10 },
        head: { path: 'features/billing.feature', line: 10 },
      },
    ],
    blockCorrespondences: [
      {
        id: 'b1',
        outlineId: 'o1',
        previousExamplesLine: 20,
        headExamplesLine: 20,
      },
    ],
    rowCorrespondences: [
      { id: 'r1', blockId: 'b1', previousRowLine: 22, headRowLine: 22 },
      { id: 'r2', blockId: 'b1', previousRowLine: 23, headRowLine: 23 },
    ],
    ...overrides,
  };
}

describe('gherkin outline outcome collapse', () => {
  it('detects a two-row collapse when a Then placeholder is replaced by a constant', () => {
    const result = analyzeGherkinOutlineOutcomeCollapse(makeBaseInput());

    expect(result.version).toBe(GHERKIN_OUTLINE_OUTCOME_COLLAPSE_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.representsTestExecution).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(result.summary).toEqual({
      comparedOutlineCount: 1,
      comparedRowCount: 2,
      collapseCount: 1,
      diagnosticCount: 0,
      evidenceLevel: 'model_inferred',
    });
    expect(result.collapses).toEqual([
      {
        code: 'outcome_collapse',
        outlineId: 'o1',
        scenario: 'authorizes a payment',
        previousPath: 'features/billing.feature',
        previousOutlineLine: 10,
        headPath: 'features/billing.feature',
        headOutlineLine: 10,
        requirement: issueTarget,
        rows: [
          {
            rowId: 'r1',
            blockId: 'b1',
            previousExamplesLine: 20,
            headExamplesLine: 20,
            previousRowLine: 22,
            headRowLine: 22,
            examplesName: 'card outcomes',
          },
          {
            rowId: 'r2',
            blockId: 'b1',
            previousExamplesLine: 20,
            headExamplesLine: 20,
            previousRowLine: 23,
            headRowLine: 23,
            examplesName: 'card outcomes',
          },
        ],
        rowCount: 2,
        previousDistinctOutcomeCount: 2,
        headDistinctOutcomeCount: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('10.00');
    expect(serialized).not.toContain('999.00');
    expect(serialized).not.toContain('debit');
    expect(serialized).not.toContain('credit');
    expect(serialized).not.toContain('approved_secret');
    expect(serialized).not.toContain('declined_secret');
    expect(serialized).not.toContain('CONFIDENTIAL_TARGET_BODY');
    expect(serialized).not.toContain('payment status');
    expect(serialized).not.toMatch(/\b(executed|passed|failed|verified)\b/i);
  });

  it('preserves And and But steps resolved as outcome assertions', () => {
    const previous = makePreviousOutline({
      steps: [
        makeStep(11, 'given', 'given', 'a card order of <amount>', ['amount']),
        makeStep(12, 'then', 'then', 'a receipt is emitted', []),
        makeStep(13, 'and', 'then', 'the receipt status is <status>', ['status']),
        makeStep(14, 'but', 'then', 'no error code is <code>', ['code']),
      ],
      examples: [
        {
          line: 20,
          headers: ['amount', 'status', 'code'],
          rows: [
            { line: 22, cells: ['10.00', 'paid', 'none'] },
            { line: 23, cells: ['20.00', 'queued', 'pending'] },
          ],
        },
      ],
    });
    const head = makeHeadOutline({
      steps: [
        makeStep(11, 'given', 'given', 'a card order of <amount>', ['amount']),
        makeStep(12, 'then', 'then', 'a receipt is emitted', []),
        makeStep(13, 'and', 'then', 'the receipt status is ok', []),
        makeStep(14, 'but', 'then', 'no error code is raised', []),
      ],
      examples: [
        {
          line: 20,
          headers: ['amount', 'status', 'code'],
          rows: [
            { line: 22, cells: ['10.00', 'paid', 'none'] },
            { line: 23, cells: ['20.00', 'queued', 'pending'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        previous: {
          outlines: [previous],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
        head: {
          outlines: [head],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
      }),
    );

    expect(result.collapses).toHaveLength(1);
    expect(result.collapses[0]?.previousDistinctOutcomeCount).toBe(2);
    expect(result.collapses[0]?.headDistinctOutcomeCount).toBe(1);
  });

  it('does not report collapse when outcome steps are reordered without losing distinction', () => {
    const previous = makePreviousOutline({
      steps: [
        makeStep(11, 'given', 'given', 'a card order of <amount>', ['amount']),
        makeStep(12, 'then', 'then', 'the payment status is <status>', ['status']),
        makeStep(13, 'and', 'then', 'the audit log records entry', []),
      ],
      examples: [
        {
          line: 20,
          headers: ['amount', 'status'],
          rows: [
            { line: 22, cells: ['10.00', 'approved'] },
            { line: 23, cells: ['20.00', 'declined'] },
          ],
        },
      ],
    });
    const head = makeHeadOutline({
      steps: [
        makeStep(11, 'given', 'given', 'a card order of <amount>', ['amount']),
        makeStep(12, 'then', 'then', 'the audit log records entry', []),
        makeStep(13, 'and', 'then', 'the payment status is <status>', ['status']),
      ],
      examples: [
        {
          line: 20,
          headers: ['amount', 'status'],
          rows: [
            { line: 22, cells: ['10.00', 'approved'] },
            { line: 23, cells: ['20.00', 'declined'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        previous: {
          outlines: [previous],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
        head: {
          outlines: [head],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
      }),
    );

    expect(result.collapses).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not report collapse when prior expectations were already identical', () => {
    const previous = makePreviousOutline({
      examples: [
        {
          line: 20,
          headers: ['amount', 'method', 'status'],
          rows: [
            { line: 22, cells: ['10.00', 'debit', 'accepted'] },
            { line: 23, cells: ['20.00', 'credit', 'accepted'] },
          ],
        },
      ],
    });
    const head = makeHeadOutline({
      examples: [
        {
          line: 20,
          headers: ['amount', 'method', 'status'],
          rows: [
            { line: 22, cells: ['10.00', 'debit', 'accepted'] },
            { line: 23, cells: ['20.00', 'credit', 'accepted'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        previous: {
          outlines: [previous],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
        head: {
          outlines: [head],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
      }),
    );

    expect(result.collapses).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not report collapse when a second assertion keeps rows distinct', () => {
    const previous = makePreviousOutline({
      steps: [
        makeStep(11, 'given', 'given', 'a card order of <amount>', ['amount']),
        makeStep(12, 'then', 'then', 'the payment status is <status>', ['status']),
        makeStep(13, 'and', 'then', 'the error reason is <reason>', ['reason']),
      ],
      examples: [
        {
          line: 20,
          headers: ['amount', 'status', 'reason'],
          rows: [
            { line: 22, cells: ['10.00', 'approved', 'none'] },
            { line: 23, cells: ['20.00', 'declined', 'insufficient_funds'] },
          ],
        },
      ],
    });
    const head = makeHeadOutline({
      steps: [
        makeStep(11, 'given', 'given', 'a card order of <amount>', ['amount']),
        makeStep(12, 'then', 'then', 'the payment status is ok', []),
        makeStep(13, 'and', 'then', 'the error reason is <reason>', ['reason']),
      ],
      examples: [
        {
          line: 20,
          headers: ['amount', 'status', 'reason'],
          rows: [
            { line: 22, cells: ['10.00', 'approved', 'none'] },
            { line: 23, cells: ['20.00', 'declined', 'insufficient_funds'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        previous: {
          outlines: [previous],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
        head: {
          outlines: [head],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
      }),
    );

    expect(result.collapses).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports input_changed and suppresses collapse when an input row changed between revisions', () => {
    const head = makeHeadOutline({
      examples: [
        {
          line: 20,
          name: 'card outcomes',
          headers: ['amount', 'method', 'status'],
          rows: [
            { line: 22, cells: ['10.00', 'debit', 'approved_secret'] },
            { line: 23, cells: ['10.00', 'debit', 'declined_secret'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        head: {
          outlines: [head],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
      }),
    );

    expect(result.collapses).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('input_changed');
    expect(result.diagnostics[0]?.rowId).toBe('r2');
  });

  it('reports ambiguous_target and does not attribute collapse to ambiguous authorized targets', () => {
    const ambiguousTargets = [
      { kind: 'issue' as const, identifier: 'acme/shop#42', source: 'github' },
      { kind: 'issue' as const, identifier: 'acme/shop#42', source: 'jira' },
    ];

    const result = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        previous: {
          outlines: [makePreviousOutline()],
          authorizedTargets: ambiguousTargets,
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
        head: {
          outlines: [makeHeadOutline()],
          authorizedTargets: ambiguousTargets,
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
      }),
    );

    expect(result.collapses).toEqual([]);
    expect(result.diagnostics.some((d) => d.code === 'ambiguous_target')).toBe(true);
  });

  it('reports incomplete_expansion for unsupported arguments, unresolved keywords, and dynamic expansion', () => {
    const withDataTable = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        head: {
          outlines: [
            makeHeadOutline({
              steps: [
                makeStep(11, 'given', 'given', 'a card order of <amount>', ['amount']),
                makeStep(12, 'then', 'then', 'the payment status is ok', [], 'data_table'),
              ],
            }),
          ],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
      }),
    );

    expect(withDataTable.collapses).toEqual([]);
    expect(withDataTable.diagnostics).toHaveLength(1);
    expect(withDataTable.diagnostics[0]?.code).toBe('incomplete_expansion');
    expect(withDataTable.diagnostics[0]?.reasons).toContain('unsupported_step_argument');

    const withUnresolvedKeyword = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        head: {
          outlines: [
            makeHeadOutline({
              steps: [
                makeStep(11, 'given', 'given', 'a card order of <amount>', ['amount']),
                makeStep(12, 'and', 'unknown', 'the payment status is ok', []),
              ],
            }),
          ],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
      }),
    );

    expect(withUnresolvedKeyword.collapses).toEqual([]);
    expect(withUnresolvedKeyword.diagnostics[0]?.code).toBe('incomplete_expansion');
    expect(withUnresolvedKeyword.diagnostics[0]?.reasons).toContain('unresolved_step_keyword');

    const withDynamicExpansion = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        head: {
          outlines: [makeHeadOutline({ dynamicExpansion: true })],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
      }),
    );

    expect(withDynamicExpansion.collapses).toEqual([]);
    expect(withDynamicExpansion.diagnostics[0]?.code).toBe('incomplete_expansion');
    expect(withDynamicExpansion.diagnostics[0]?.reasons).toContain('dynamic_expansion');
  });

  it('requires explicit row correspondence and emits incomplete_mapping for unmapped rows', () => {
    const result = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        rowCorrespondences: [{ id: 'r1', blockId: 'b1', previousRowLine: 22, headRowLine: 22 }],
      }),
    );

    expect(result.collapses).toEqual([]);
    expect(result.diagnostics.filter((d) => d.code === 'incomplete_mapping')).toHaveLength(2);
  });

  it('excludes ragged rows and reports binding_blocked from gherkin-example-bindings', () => {
    const head = makeHeadOutline({
      examples: [
        {
          line: 20,
          name: 'card outcomes',
          headers: ['amount', 'method', 'status'],
          rows: [
            { line: 22, cells: ['10.00', 'debit', 'approved_secret'] },
            { line: 23, cells: ['999.00', 'credit'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        head: {
          outlines: [head],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
      }),
    );

    expect(result.collapses).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('binding_blocked');
    expect(result.diagnostics[0]?.bindingCodes).toEqual(['ragged_row']);
  });

  it('does not re-scan placeholder tokens inside substituted cell values', () => {
    const previous = makePreviousOutline({
      steps: [
        makeStep(11, 'given', 'given', 'a value <first> and <second>', ['first', 'second']),
        makeStep(12, 'then', 'then', 'the status is <status>', ['status']),
      ],
      examples: [
        {
          line: 20,
          headers: ['first', 'second', 'status'],
          rows: [
            { line: 22, cells: ['<second>', 'alpha', 'ok_one'] },
            { line: 23, cells: ['alpha', '<first>', 'ok_two'] },
          ],
        },
      ],
    });
    const head = makeHeadOutline({
      steps: [
        makeStep(11, 'given', 'given', 'a value <first> and <second>', ['first', 'second']),
        makeStep(12, 'then', 'then', 'the status is ok', []),
      ],
      examples: [
        {
          line: 20,
          headers: ['first', 'second', 'status'],
          rows: [
            { line: 22, cells: ['<second>', 'alpha', 'ok_one'] },
            { line: 23, cells: ['alpha', '<first>', 'ok_two'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        previous: {
          outlines: [previous],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
        head: {
          outlines: [head],
          authorizedTargets: [issueTarget],
          inventoryComplete: true,
          parseComplete: true,
          dialectKnown: true,
        },
      }),
    );

    expect(result.collapses).toHaveLength(1);
  });

  it('produces deterministic output regardless of row correspondence order', () => {
    const forward = analyzeGherkinOutlineOutcomeCollapse(makeBaseInput());
    const reversed = analyzeGherkinOutlineOutcomeCollapse(
      makeBaseInput({
        rowCorrespondences: [
          { id: 'r2', blockId: 'b1', previousRowLine: 23, headRowLine: 23 },
          { id: 'r1', blockId: 'b1', previousRowLine: 22, headRowLine: 22 },
        ],
      }),
    );

    expect(reversed).toEqual(forward);
  });

  it('fails closed when expansion exceeds MAX_SINGLE_STEP_CHARS or correspondences duplicate', () => {
    const repeatedToken = Array.from({ length: 17 }, () => '<a>').join(' ');
    const spans = Array.from({ length: 17 }, (_, idx) => ({
      start: idx * 4,
      end: idx * 4 + 3,
      name: 'a',
    }));
    const cellValue = 'x'.repeat(500);
    expect(cellValue.length * 17).toBeGreaterThan(MAX_SINGLE_STEP_CHARS);

    expect(() =>
      analyzeGherkinOutlineOutcomeCollapse(
        makeBaseInput({
          previous: {
            outlines: [
              makePreviousOutline({
                steps: [
                  {
                    line: 11,
                    keyword: 'given',
                    resolvedKeyword: 'given',
                    text: repeatedToken,
                    placeholders: ['a'],
                    placeholderSpans: spans,
                    argumentKind: 'none',
                  },
                  makeStep(12, 'then', 'then', 'the status is ok', []),
                ],
                examples: [
                  {
                    line: 20,
                    headers: ['a'],
                    rows: [
                      { line: 22, cells: [cellValue] },
                      { line: 23, cells: ['short'] },
                    ],
                  },
                ],
              }),
            ],
            authorizedTargets: [issueTarget],
            inventoryComplete: true,
            parseComplete: true,
            dialectKnown: true,
          },
        }),
      ),
    ).toThrow(/Invalid gherkin outline outcome collapse input/);

    expect(() =>
      analyzeGherkinOutlineOutcomeCollapse(
        makeBaseInput({
          rowCorrespondences: [
            { id: 'r1', blockId: 'b1', previousRowLine: 22, headRowLine: 22 },
            { id: 'r1', blockId: 'b1', previousRowLine: 23, headRowLine: 23 },
          ],
        }),
      ),
    ).toThrow(/Invalid gherkin outline outcome collapse input/);
  });
});

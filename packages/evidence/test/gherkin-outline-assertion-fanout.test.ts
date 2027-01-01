import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinOutlineAssertionFanout,
  GHERKIN_OUTLINE_ASSERTION_FANOUT_VERSION,
  MAX_SINGLE_STEP_CHARS,
  MAX_TOTAL_RENDERED_CHARS,
  MAX_TOTAL_RENDERED_STEPS,
  type GherkinAssertionOutline,
} from '../src/gherkin-outline-assertion-fanout.js';

function makeOutline(overrides: Partial<GherkinAssertionOutline> = {}): GherkinAssertionOutline {
  return {
    featureId: 'feat-billing',
    featurePath: 'features/billing.feature',
    scenarioId: 'scen-charge',
    scenarioName: 'charges an order',
    inputColumns: ['currency', 'amount'],
    expectationColumns: ['status'],
    thenSteps: [
      {
        id: 'then-status',
        line: 12,
        segments: [
          { kind: 'literal', text: 'the payment status is ' },
          { kind: 'placeholder', column: 'status' },
        ],
      },
    ],
    examples: [
      {
        examplesId: 'ex-card',
        name: 'card payments',
        line: 20,
        headers: ['currency', 'amount', 'status'],
        rows: [
          { rowId: 'r-1', line: 22, cells: ['USD', '10.00', 'approved'] },
          { rowId: 'r-2', line: 23, cells: ['EUR', '99.00', 'declined'] },
        ],
      },
    ],
    ...overrides,
  };
}

describe('gherkin outline assertion fanout', () => {
  it('detects a hardcoded assertion replacing a placeholder without exposing values', () => {
    const before = makeOutline();
    const after = makeOutline({
      thenSteps: [
        {
          id: 'then-status',
          line: 12,
          segments: [{ kind: 'literal', text: 'the payment status is approved' }],
        },
      ],
    });

    const result = analyzeGherkinOutlineAssertionFanout({
      before: [before],
      after: [after],
    });

    expect(result).toEqual({
      version: GHERKIN_OUTLINE_ASSERTION_FANOUT_VERSION,
      evidenceLevel: 'model_inferred',
      representsTestExecution: false,
      summary: {
        matchedScenarioCount: 1,
        matchedRowCount: 2,
        affectedGroupCount: 1,
        affectedRowCount: 2,
        unresolvedRowCount: 0,
      },
      groups: [
        {
          featureId: 'feat-billing',
          featurePath: 'features/billing.feature',
          scenarioId: 'scen-charge',
          scenarioName: 'charges an order',
          beforeDistinctAssertionCount: 2,
          distinctInputCount: 2,
          distinctExpectedCount: 2,
          affectedRowCount: 2,
          rows: [
            {
              rowId: 'r-1',
              beforeExamplesId: 'ex-card',
              beforeExamplesName: 'card payments',
              beforeLine: 22,
              afterExamplesId: 'ex-card',
              afterExamplesName: 'card payments',
              afterLine: 22,
            },
            {
              rowId: 'r-2',
              beforeExamplesId: 'ex-card',
              beforeExamplesName: 'card payments',
              beforeLine: 23,
              afterExamplesId: 'ex-card',
              afterExamplesName: 'card payments',
              afterLine: 23,
            },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
      unresolvedRows: [],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('USD');
    expect(serialized).not.toContain('EUR');
    expect(serialized).not.toContain('10.00');
    expect(serialized).not.toContain('99.00');
    expect(serialized).not.toContain('approved');
    expect(serialized).not.toContain('declined');
    expect(serialized).not.toContain('payment status');
    expect(serialized).not.toMatch(/\b(executed|passed|failed|verified)\b/i);
  });

  it('does not report collapse when an unaffected second assertion retains distinction', () => {
    const before = makeOutline({
      expectationColumns: ['status', 'code'],
      thenSteps: [
        {
          id: 'then-status',
          segments: [
            { kind: 'literal', text: 'status is ' },
            { kind: 'placeholder', column: 'status' },
          ],
        },
        {
          id: 'then-code',
          segments: [
            { kind: 'literal', text: 'code is ' },
            { kind: 'placeholder', column: 'code' },
          ],
        },
      ],
      examples: [
        {
          examplesId: 'ex-card',
          headers: ['currency', 'amount', 'status', 'code'],
          rows: [
            { rowId: 'r-1', cells: ['USD', '10.00', 'approved', '200'] },
            { rowId: 'r-2', cells: ['EUR', '99.00', 'declined', '402'] },
          ],
        },
      ],
    });

    const after = makeOutline({
      expectationColumns: ['status', 'code'],
      thenSteps: [
        {
          id: 'then-status',
          segments: [{ kind: 'literal', text: 'status is approved' }],
        },
        {
          id: 'then-code',
          segments: [
            { kind: 'literal', text: 'code is ' },
            { kind: 'placeholder', column: 'code' },
          ],
        },
      ],
      examples: before.examples,
    });

    const result = analyzeGherkinOutlineAssertionFanout({
      before: [before],
      after: [after],
    });

    expect(result.groups).toEqual([]);
    expect(result.summary.affectedGroupCount).toBe(0);
    expect(result.summary.affectedRowCount).toBe(0);
  });

  it('does not report groups consisting only of duplicate inputs', () => {
    const before = makeOutline({
      examples: [
        {
          examplesId: 'ex-card',
          headers: ['currency', 'amount', 'status'],
          rows: [
            { rowId: 'r-1', cells: ['USD', '10.00', 'approved'] },
            { rowId: 'r-2', cells: ['USD', '10.00', 'declined'] },
          ],
        },
      ],
    });
    const after = makeOutline({
      thenSteps: [
        {
          id: 'then-status',
          segments: [{ kind: 'literal', text: 'the payment status is approved' }],
        },
      ],
      examples: before.examples,
    });

    const result = analyzeGherkinOutlineAssertionFanout({
      before: [before],
      after: [after],
    });

    expect(result.groups).toEqual([]);
    expect(result.summary.affectedGroupCount).toBe(0);
  });

  it('produces deterministic output when rows, blocks, and outlines are reordered', () => {
    const beforeA = makeOutline({
      featureId: 'feat-a',
      featurePath: 'features/a.feature',
      scenarioId: 'scen-a',
      scenarioName: 'alpha',
      examples: [
        {
          examplesId: 'ex-1',
          headers: ['currency', 'amount', 'status'],
          rows: [
            { rowId: 'r-2', cells: ['EUR', '20.00', 'declined'] },
            { rowId: 'r-1', cells: ['USD', '10.00', 'approved'] },
          ],
        },
        {
          examplesId: 'ex-2',
          headers: ['currency', 'amount', 'status'],
          rows: [{ rowId: 'r-3', cells: ['GBP', '30.00', 'pending'] }],
        },
      ],
    });
    const afterA = makeOutline({
      featureId: 'feat-a',
      featurePath: 'features/a.feature',
      scenarioId: 'scen-a',
      scenarioName: 'alpha',
      thenSteps: [
        {
          id: 'then-status',
          segments: [{ kind: 'literal', text: 'the payment status is approved' }],
        },
      ],
      examples: [
        {
          examplesId: 'ex-2',
          headers: ['currency', 'amount', 'status'],
          rows: [{ rowId: 'r-3', cells: ['GBP', '30.00', 'pending'] }],
        },
        {
          examplesId: 'ex-1',
          headers: ['currency', 'amount', 'status'],
          rows: [
            { rowId: 'r-1', cells: ['USD', '10.00', 'approved'] },
            { rowId: 'r-2', cells: ['EUR', '20.00', 'declined'] },
          ],
        },
      ],
    });
    const beforeB = makeOutline({
      featureId: 'feat-b',
      featurePath: 'features/b.feature',
      scenarioId: 'scen-b',
      scenarioName: 'beta',
    });
    const afterB = makeOutline({
      featureId: 'feat-b',
      featurePath: 'features/b.feature',
      scenarioId: 'scen-b',
      scenarioName: 'beta',
      thenSteps: [
        {
          id: 'then-status',
          segments: [{ kind: 'literal', text: 'the payment status is approved' }],
        },
      ],
    });

    const first = analyzeGherkinOutlineAssertionFanout({
      before: [beforeB, beforeA],
      after: [afterA, afterB],
    });
    const second = analyzeGherkinOutlineAssertionFanout({
      before: [beforeA, beforeB],
      after: [afterB, afterA],
    });

    expect(first).toEqual(second);
    expect(first.groups.map((g) => g.featureId)).toEqual(['feat-a', 'feat-b']);
    expect(first.groups[0]?.rows.map((r) => [r.afterExamplesId, r.rowId])).toEqual([
      ['ex-1', 'r-1'],
      ['ex-1', 'r-2'],
      ['ex-2', 'r-3'],
    ]);
  });

  it('excludes and reports rows with unresolved placeholders without exposing values', () => {
    const before = makeOutline({
      examples: [
        {
          examplesId: 'ex-complete',
          headers: ['currency', 'amount', 'status', 'extra'],
          rows: [
            { rowId: 'r-1', cells: ['USD', '10.00', 'approved', 'SECRET_EXTRA_1'] },
            { rowId: 'r-2', cells: ['EUR', '20.00', 'declined', 'SECRET_EXTRA_2'] },
          ],
        },
        {
          examplesId: 'ex-missing',
          headers: ['currency', 'amount', 'status'],
          rows: [{ rowId: 'r-3', cells: ['GBP', '30.00', 'SECRET_STATUS'] }],
        },
      ],
    });
    const after = makeOutline({
      thenSteps: [
        {
          id: 'then-status',
          segments: [
            { kind: 'literal', text: 'status is ' },
            { kind: 'placeholder', column: 'missing_col' },
          ],
        },
      ],
      examples: before.examples,
    });

    const result = analyzeGherkinOutlineAssertionFanout({
      before: [before],
      after: [after],
    });

    expect(result.groups).toEqual([]);
    expect(result.summary.unresolvedRowCount).toBe(3);
    expect(result.unresolvedRows).toEqual([
      {
        stage: 'after',
        featureId: 'feat-billing',
        featurePath: 'features/billing.feature',
        scenarioId: 'scen-charge',
        examplesId: 'ex-complete',
        rowId: 'r-1',
        reason: 'unresolved_placeholder',
        unresolvedColumns: ['missing_col'],
        evidenceLevel: 'model_inferred',
      },
      {
        stage: 'after',
        featureId: 'feat-billing',
        featurePath: 'features/billing.feature',
        scenarioId: 'scen-charge',
        examplesId: 'ex-complete',
        rowId: 'r-2',
        reason: 'unresolved_placeholder',
        unresolvedColumns: ['missing_col'],
        evidenceLevel: 'model_inferred',
      },
      {
        stage: 'after',
        featureId: 'feat-billing',
        featurePath: 'features/billing.feature',
        scenarioId: 'scen-charge',
        examplesId: 'ex-missing',
        rowId: 'r-3',
        reason: 'unresolved_placeholder',
        unresolvedColumns: ['missing_col'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('SECRET_EXTRA_1');
    expect(JSON.stringify(result)).not.toContain('SECRET_STATUS');
  });

  it('does not report groups that already coincided before the edit', () => {
    const hardcoded = makeOutline({
      thenSteps: [
        {
          id: 'then-status',
          segments: [{ kind: 'literal', text: 'the payment status is approved' }],
        },
      ],
    });

    const result = analyzeGherkinOutlineAssertionFanout({
      before: [hardcoded],
      after: [hardcoded],
    });

    expect(result.groups).toEqual([]);
  });

  it('does not report groups whose expected values also became identical', () => {
    const before = makeOutline();
    const after = makeOutline({
      thenSteps: [
        {
          id: 'then-status',
          segments: [{ kind: 'literal', text: 'the payment status is approved' }],
        },
      ],
      examples: [
        {
          examplesId: 'ex-card',
          headers: ['currency', 'amount', 'status'],
          rows: [
            { rowId: 'r-1', cells: ['USD', '10.00', 'approved'] },
            { rowId: 'r-2', cells: ['EUR', '99.00', 'approved'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineAssertionFanout({
      before: [before],
      after: [after],
    });

    expect(result.groups).toEqual([]);
  });

  it('prevents angle-bracket re-scanning and newline boundary collisions', () => {
    const before = makeOutline({
      expectationColumns: ['left', 'right'],
      thenSteps: [
        { id: 't1', segments: [{ kind: 'placeholder', column: 'left' }] },
        { id: 't2', segments: [{ kind: 'placeholder', column: 'right' }] },
      ],
      examples: [
        {
          examplesId: 'ex-1',
          headers: ['currency', 'amount', 'left', 'right'],
          rows: [
            { rowId: 'r-1', cells: ['USD', '1', 'a\nb', 'c'] },
            { rowId: 'r-2', cells: ['EUR', '2', 'a', 'b\nc'] },
          ],
        },
      ],
    });
    const after = makeOutline({
      ...before,
      examples: [
        {
          examplesId: 'ex-1',
          headers: ['currency', 'amount', 'left', 'right'],
          rows: [
            { rowId: 'r-1', cells: ['USD', '1', '<right>', 'c'] },
            { rowId: 'r-2', cells: ['EUR', '2', 'c', 'c'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineAssertionFanout({
      before: [before],
      after: [after],
    });

    expect(result.groups).toEqual([]);
  });

  it('preserves Examples block identity when a row moves between blocks', () => {
    const before = makeOutline({
      examples: [
        {
          examplesId: 'ex-a',
          name: 'block A',
          headers: ['currency', 'amount', 'status'],
          rows: [{ rowId: 'r-1', line: 22, cells: ['USD', '10.00', 'approved'] }],
        },
        {
          examplesId: 'ex-b',
          name: 'block B',
          headers: ['currency', 'amount', 'status'],
          rows: [{ rowId: 'r-2', line: 32, cells: ['EUR', '99.00', 'declined'] }],
        },
      ],
    });
    const after = makeOutline({
      thenSteps: [
        {
          id: 'then-status',
          segments: [{ kind: 'literal', text: 'the payment status is approved' }],
        },
      ],
      examples: [
        {
          examplesId: 'ex-moved',
          name: 'moved block',
          headers: ['currency', 'amount', 'status'],
          rows: [
            { rowId: 'r-1', line: 42, cells: ['USD', '10.00', 'approved'] },
            { rowId: 'r-2', line: 43, cells: ['EUR', '99.00', 'declined'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineAssertionFanout({
      before: [before],
      after: [after],
    });

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.rows).toEqual([
      {
        rowId: 'r-1',
        beforeExamplesId: 'ex-a',
        beforeExamplesName: 'block A',
        beforeLine: 22,
        afterExamplesId: 'ex-moved',
        afterExamplesName: 'moved block',
        afterLine: 42,
      },
      {
        rowId: 'r-2',
        beforeExamplesId: 'ex-b',
        beforeExamplesName: 'block B',
        beforeLine: 32,
        afterExamplesId: 'ex-moved',
        afterExamplesName: 'moved block',
        afterLine: 43,
      },
    ]);
  });

  it('rejects ambiguous identities, overlapping columns, and ragged rows', () => {
    const dupScenario = [makeOutline(), makeOutline()];
    expect(() =>
      analyzeGherkinOutlineAssertionFanout({ before: dupScenario, after: [makeOutline()] }),
    ).toThrow('Invalid gherkin outline assertion fanout input');

    const dupRowAcrossBlocks = makeOutline({
      examples: [
        {
          examplesId: 'ex-1',
          headers: ['currency', 'amount', 'status'],
          rows: [{ rowId: 'r-dup', cells: ['USD', '1', 'ok'] }],
        },
        {
          examplesId: 'ex-2',
          headers: ['currency', 'amount', 'status'],
          rows: [{ rowId: 'r-dup', cells: ['EUR', '2', 'no'] }],
        },
      ],
    });
    expect(() =>
      analyzeGherkinOutlineAssertionFanout({
        before: [dupRowAcrossBlocks],
        after: [dupRowAcrossBlocks],
      }),
    ).toThrow('Invalid gherkin outline assertion fanout input');

    const dupExamplesId = makeOutline({
      examples: [
        {
          examplesId: 'ex-dup',
          headers: ['currency', 'amount', 'status'],
          rows: [{ rowId: 'r-1', cells: ['USD', '1', 'ok'] }],
        },
        {
          examplesId: 'ex-dup',
          headers: ['currency', 'amount', 'status'],
          rows: [{ rowId: 'r-2', cells: ['EUR', '2', 'no'] }],
        },
      ],
    });
    expect(() =>
      analyzeGherkinOutlineAssertionFanout({ before: [dupExamplesId], after: [dupExamplesId] }),
    ).toThrow('Invalid gherkin outline assertion fanout input');

    const overlappingCols = makeOutline({
      inputColumns: ['currency', 'status'],
      expectationColumns: ['status'],
    });
    expect(() =>
      analyzeGherkinOutlineAssertionFanout({
        before: [overlappingCols],
        after: [overlappingCols],
      }),
    ).toThrow('Invalid gherkin outline assertion fanout input');

    const raggedRow = makeOutline({
      examples: [
        {
          examplesId: 'ex-1',
          headers: ['currency', 'amount', 'status'],
          rows: [{ rowId: 'r-1', cells: ['USD', '10.00'] }],
        },
      ],
    });
    expect(() =>
      analyzeGherkinOutlineAssertionFanout({ before: [raggedRow], after: [raggedRow] }),
    ).toThrow('Invalid gherkin outline assertion fanout input');
  });

  it('enforces single-step, total-char, and rendered-step bounds', () => {
    const tooLongStep = makeOutline({
      thenSteps: [
        {
          id: 't1',
          segments: [
            { kind: 'literal', text: 'a'.repeat(4096) },
            { kind: 'literal', text: 'b'.repeat(4096) },
            { kind: 'literal', text: 'c' },
          ],
        },
      ],
    });
    expect(
      tooLongStep.thenSteps[0]!.segments.reduce(
        (n, s) => n + (s.kind === 'literal' ? s.text.length : 0),
        0,
      ),
    ).toBeGreaterThan(MAX_SINGLE_STEP_CHARS);
    expect(() =>
      analyzeGherkinOutlineAssertionFanout({ before: [tooLongStep], after: [tooLongStep] }),
    ).toThrow('Invalid gherkin outline assertion fanout input');

    const perRow = 4000;
    const rowsNeeded = Math.ceil(MAX_TOTAL_RENDERED_CHARS / (perRow * 2)) + 2;
    const bigChars = makeOutline({
      thenSteps: [{ id: 't1', segments: [{ kind: 'placeholder', column: 'status' }] }],
      examples: [
        {
          examplesId: 'ex-1',
          headers: ['currency', 'amount', 'status'],
          rows: Array.from({ length: rowsNeeded }, (_, i) => ({
            rowId: `r-${i}`,
            cells: ['USD', String(i), 'x'.repeat(perRow)],
          })),
        },
      ],
    });
    expect(() =>
      analyzeGherkinOutlineAssertionFanout({ before: [bigChars], after: [bigChars] }),
    ).toThrow('Invalid gherkin outline assertion fanout input');

    const stepsPerOutline = 250;
    const rowsForSteps = Math.ceil(MAX_TOTAL_RENDERED_STEPS / (stepsPerOutline * 2)) + 2;
    const bigSteps = makeOutline({
      thenSteps: Array.from({ length: stepsPerOutline }, (_, i) => ({
        id: `t-${i}`,
        segments: [{ kind: 'literal' as const, text: 'ok' }],
      })),
      examples: [
        {
          examplesId: 'ex-1',
          headers: ['currency', 'amount', 'status'],
          rows: Array.from({ length: rowsForSteps }, (_, i) => ({
            rowId: `r-${i}`,
            cells: ['USD', String(i), 'ok'],
          })),
        },
      ],
    });
    expect(() =>
      analyzeGherkinOutlineAssertionFanout({ before: [bigSteps], after: [bigSteps] }),
    ).toThrow('Invalid gherkin outline assertion fanout input');
  });
});

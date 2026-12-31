import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinOutlineRowCollapse,
  GHERKIN_OUTLINE_ROW_COLLAPSE_VERSION,
  MAX_EXPANDED_CHARS,
  MAX_SINGLE_STEP_CHARS,
  type GherkinRowCollapseOutline,
} from '../src/gherkin-outline-row-collapse.js';

const baseTarget = { kind: 'issue' as const, identifier: 'acme/shop#42' };

function makeOutline(
  overrides: Partial<GherkinRowCollapseOutline> = {},
): GherkinRowCollapseOutline {
  return {
    path: 'features/billing.feature',
    line: 10,
    name: 'charges an order',
    references: [baseTarget],
    steps: [
      {
        line: 11,
        text: 'Given an order in <currency> for <amount>',
        placeholders: ['currency', 'amount'],
        placeholderSpans: [
          { start: 18, end: 28, name: 'currency' },
          { start: 33, end: 41, name: 'amount' },
        ],
        argumentKind: 'none',
      },
      {
        line: 12,
        text: 'Then the receipt records <amount>',
        placeholders: ['amount'],
        placeholderSpans: [{ start: 25, end: 33, name: 'amount' }],
        argumentKind: 'none',
      },
    ],
    examples: [
      {
        line: 20,
        name: 'card payments',
        headers: ['currency', 'amount', 'note'],
        rows: [
          { line: 22, cells: ['USD', '10.00', 'SECRET_NOTE_ALPHA'] },
          { line: 23, cells: ['USD', '10.00', 'SECRET_NOTE_BETA'] },
        ],
      },
    ],
    ...overrides,
  };
}

describe('gherkin outline row collapse', () => {
  it('detects differing rows that expand to the same step sequence without exposing values', () => {
    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [makeOutline()],
      authorizedTargets: [{ ...baseTarget, body: 'CONFIDENTIAL_TARGET_BODY' } as typeof baseTarget],
      inventoryComplete: true,
    });

    expect(result.version).toBe(GHERKIN_OUTLINE_ROW_COLLAPSE_VERSION);
    expect(result.skippedOutlines).toEqual([]);
    expect(result.collapseGroups).toEqual([
      {
        path: 'features/billing.feature',
        outlineLine: 10,
        scenario: 'charges an order',
        references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
        rows: [
          {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
            scenario: 'charges an order',
            examplesName: 'card payments',
          },
          {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 23,
            scenario: 'charges an order',
            examplesName: 'card payments',
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('USD');
    expect(serialized).not.toContain('10.00');
    expect(serialized).not.toContain('SECRET_NOTE_ALPHA');
    expect(serialized).not.toContain('SECRET_NOTE_BETA');
    expect(serialized).not.toContain('CONFIDENTIAL_TARGET_BODY');
    expect(serialized).not.toContain('Given an order');
    expect(serialized).not.toMatch(/\b(executed|passed|failed|verified)\b/i);
  });

  it('does not expose unused duplicate header names in serialized results', () => {
    const outline = makeOutline({
      examples: [
        {
          line: 20,
          headers: ['currency', 'amount', 'LEAKED_HEADER_NAME', 'LEAKED_HEADER_NAME'],
          rows: [{ line: 22, cells: ['USD', '10.00', 'one', 'two'] }],
        },
      ],
    });
    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [outline],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });

    expect(result.collapseGroups).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('LEAKED_HEADER_NAME');
  });

  it('handles repeated placeholders within the same step and across steps', () => {
    const stepText = 'Given transfer <amount> equals <amount> and fee <fee>';
    const first = stepText.indexOf('<amount>');
    const second = stepText.indexOf('<amount>', first + 1);
    const feeIdx = stepText.indexOf('<fee>');

    const outline = makeOutline({
      steps: [
        {
          line: 11,
          text: stepText,
          placeholders: ['amount', 'fee'],
          placeholderSpans: [
            { start: first, end: first + '<amount>'.length, name: 'amount' },
            { start: second, end: second + '<amount>'.length, name: 'amount' },
            { start: feeIdx, end: feeIdx + '<fee>'.length, name: 'fee' },
          ],
          argumentKind: 'none',
        },
        {
          line: 12,
          text: 'Then total is <amount>',
          placeholders: ['amount'],
          placeholderSpans: [{ start: 14, end: 22, name: 'amount' }],
          argumentKind: 'none',
        },
      ],
      examples: [
        {
          line: 20,
          headers: ['amount', 'fee', 'tag'],
          rows: [
            { line: 22, cells: ['50', '1', 'a'] },
            { line: 23, cells: ['50', '1', 'b'] },
            { line: 24, cells: ['50', '2', 'c'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [outline],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });

    expect(result.collapseGroups).toHaveLength(1);
    expect(result.collapseGroups[0]?.rows.map((r) => r.rowLine)).toEqual([22, 23]);
  });

  it('does not re-scan substituted values containing angle brackets', () => {
    const outline = makeOutline({
      steps: [
        {
          line: 11,
          text: 'Given input <a> and <b>',
          placeholders: ['a', 'b'],
          placeholderSpans: [
            { start: 12, end: 15, name: 'a' },
            { start: 20, end: 23, name: 'b' },
          ],
          argumentKind: 'none',
        },
      ],
      examples: [
        {
          line: 20,
          headers: ['a', 'b'],
          rows: [
            { line: 22, cells: ['<b>', 'x'] },
            { line: 23, cells: ['x', 'x'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [outline],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });

    expect(result.collapseGroups).toEqual([]);
  });

  it('keeps literal angle-bracket delimiters outside placeholder spans verbatim', () => {
    const stepText = 'Given markup <tag> with value <value> and x < y';
    const valStart = stepText.indexOf('<value>');

    const outline = makeOutline({
      steps: [
        {
          line: 11,
          text: stepText,
          placeholders: ['value'],
          placeholderSpans: [{ start: valStart, end: valStart + '<value>'.length, name: 'value' }],
          argumentKind: 'none',
        },
      ],
      examples: [
        {
          line: 20,
          headers: ['value', 'note'],
          rows: [
            { line: 22, cells: ['ok', 'one'] },
            { line: 23, cells: ['ok', 'two'] },
            { line: 24, cells: ['<tag>', 'three'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [outline],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });

    expect(result.collapseGroups).toHaveLength(1);
    expect(result.collapseGroups[0]?.rows.map((r) => r.rowLine)).toEqual([22, 23]);
  });

  it('does not collapse rows with differing steps, including newline boundary spoofing', () => {
    const outline = makeOutline({
      steps: [
        {
          line: 11,
          text: 'Given <a>',
          placeholders: ['a'],
          placeholderSpans: [{ start: 6, end: 9, name: 'a' }],
          argumentKind: 'none',
        },
        {
          line: 12,
          text: 'Then <b>',
          placeholders: ['b'],
          placeholderSpans: [{ start: 5, end: 8, name: 'b' }],
          argumentKind: 'none',
        },
      ],
      examples: [
        {
          line: 20,
          headers: ['a', 'b'],
          rows: [
            { line: 22, cells: ['1\n2', '3'] },
            { line: 23, cells: ['1', '2\n3'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [outline],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });

    expect(result.collapseGroups).toEqual([]);
  });

  it('keeps separate outlines in separate groups even with identical steps and requirements', () => {
    const outlineA = makeOutline({
      line: 10,
      name: 'first outline',
      examples: [
        {
          line: 20,
          headers: ['currency', 'amount'],
          rows: [{ line: 22, cells: ['USD', '10.00'] }],
        },
      ],
    });
    const outlineB = makeOutline({
      line: 40,
      name: 'second outline',
      examples: [
        {
          line: 50,
          headers: ['currency', 'amount', 'extra'],
          rows: [{ line: 52, cells: ['USD', '10.00', 'diff'] }],
        },
      ],
    });

    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [outlineA, outlineB],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });

    expect(result.collapseGroups).toEqual([]);
  });

  it('groups by effective requirement scope across blocks of the same outline', () => {
    const req1 = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1' };
    const req2 = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-2' };

    const outline = makeOutline({
      examples: [
        {
          line: 20,
          name: 'block A',
          references: [req1],
          headers: ['currency', 'amount', 'note'],
          rows: [{ line: 22, cells: ['USD', '10.00', 'alpha'] }],
        },
        {
          line: 30,
          name: 'block B same scope',
          references: [req1],
          headers: ['amount', 'currency', 'note'],
          rows: [{ line: 32, cells: ['10.00', 'USD', 'beta'] }],
        },
        {
          line: 40,
          name: 'block C different scope',
          references: [req2],
          headers: ['currency', 'amount', 'note'],
          rows: [{ line: 42, cells: ['USD', '10.00', 'gamma'] }],
        },
      ],
    });

    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [outline],
      authorizedTargets: [baseTarget, req1, req2],
      inventoryComplete: true,
    });

    expect(result.collapseGroups).toHaveLength(1);
    expect(result.collapseGroups[0]?.rows.map((r) => [r.examplesLine, r.rowLine])).toEqual([
      [20, 22],
      [30, 32],
    ]);
    expect(result.collapseGroups[0]?.references).toEqual([baseTarget, req1]);
  });

  it('skips outlines with data tables, doc strings, or unknown step arguments', () => {
    const makeWithArg = (line: number, argumentKind: 'data_table' | 'doc_string' | 'unknown') =>
      makeOutline({
        line,
        name: `outline-${argumentKind}`,
        steps: [
          {
            line: line + 1,
            text: 'Given an order in <currency> for <amount>',
            placeholders: ['currency', 'amount'],
            placeholderSpans: [
              { start: 18, end: 28, name: 'currency' },
              { start: 33, end: 41, name: 'amount' },
            ],
            argumentKind,
          },
        ],
      });

    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [
        makeWithArg(10, 'data_table'),
        makeWithArg(40, 'doc_string'),
        makeWithArg(70, 'unknown'),
        makeOutline({ line: 100, name: 'valid outline' }),
      ],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });

    expect(result.skippedOutlines).toEqual([
      {
        path: 'features/billing.feature',
        outlineLine: 10,
        scenario: 'outline-data_table',
        reason: 'unsupported_step_argument',
        stepLines: [11],
        evidenceLevel: 'model_inferred',
      },
      {
        path: 'features/billing.feature',
        outlineLine: 40,
        scenario: 'outline-doc_string',
        reason: 'unsupported_step_argument',
        stepLines: [41],
        evidenceLevel: 'model_inferred',
      },
      {
        path: 'features/billing.feature',
        outlineLine: 70,
        scenario: 'outline-unknown',
        reason: 'unsupported_step_argument',
        stepLines: [71],
        evidenceLevel: 'model_inferred',
      },
    ]);

    expect(result.collapseGroups).toHaveLength(1);
    expect(result.collapseGroups[0]?.outlineLine).toBe(100);
  });

  it('skips outlines with no steps', () => {
    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [makeOutline({ steps: [] })],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });

    expect(result.collapseGroups).toEqual([]);
    expect(result.skippedOutlines).toEqual([
      {
        path: 'features/billing.feature',
        outlineLine: 10,
        scenario: 'charges an order',
        reason: 'no_steps',
        stepLines: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('excludes invalid bindings and ragged rows while preserving valid sibling rows', () => {
    const outline = makeOutline({
      examples: [
        {
          line: 20,
          name: 'mixed rows',
          headers: ['currency', 'amount', 'note'],
          rows: [
            { line: 22, cells: ['USD', '10.00', 'one'] },
            { line: 23, cells: ['USD', '10.00'] }, // ragged row
            { line: 24, cells: ['USD', '10.00', 'two'] },
          ],
        },
        {
          line: 30,
          name: 'duplicate header block',
          headers: ['currency', 'amount', 'currency'],
          rows: [
            { line: 32, cells: ['USD', '10.00', 'EUR'] },
            { line: 33, cells: ['USD', '10.00', 'GBP'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [outline],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });

    expect(result.collapseGroups).toHaveLength(1);
    expect(result.collapseGroups[0]?.rows.map((r) => [r.examplesLine, r.rowLine])).toEqual([
      [20, 22],
      [20, 24],
    ]);
  });

  it('does not report literal duplicate rows whose input cells are identical', () => {
    const outline = makeOutline({
      examples: [
        {
          line: 20,
          headers: ['currency', 'amount'],
          rows: [
            { line: 22, cells: ['USD', '10.00'] },
            { line: 23, cells: ['USD', '10.00'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinOutlineRowCollapse({
      outlines: [outline],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });

    expect(result.collapseGroups).toEqual([]);
  });

  it('produces deterministic output regardless of input ordering', () => {
    const outlineA = makeOutline({
      path: 'features/a.feature',
      line: 10,
      name: 'alpha',
      examples: [
        {
          line: 20,
          headers: ['currency', 'amount', 'note'],
          rows: [
            { line: 25, cells: ['USD', '10.00', 'b'] },
            { line: 22, cells: ['USD', '10.00', 'a'] },
          ],
        },
      ],
    });
    const outlineB = makeOutline({
      path: 'features/b.feature',
      line: 10,
      name: 'beta',
    });

    const first = analyzeGherkinOutlineRowCollapse({
      outlines: [outlineB, outlineA],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });
    const second = analyzeGherkinOutlineRowCollapse({
      outlines: [outlineA, outlineB],
      authorizedTargets: [baseTarget],
      inventoryComplete: true,
    });

    expect(first).toEqual(second);
    expect(first.collapseGroups.map((g) => g.path)).toEqual([
      'features/a.feature',
      'features/b.feature',
    ]);
    expect(first.collapseGroups[0]?.rows.map((r) => r.rowLine)).toEqual([22, 25]);
  });

  it('rejects invalid, overlapping, mismatched, or incomplete placeholder spans', () => {
    const badToken = makeOutline({
      steps: [
        {
          line: 11,
          text: 'Given an order in <currency>',
          placeholders: ['currency'],
          placeholderSpans: [{ start: 18, end: 27, name: 'currency' }],
          argumentKind: 'none',
        },
      ],
    });
    expect(() =>
      analyzeGherkinOutlineRowCollapse({
        outlines: [badToken],
        authorizedTargets: [baseTarget],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin outline row collapse input');

    const missingSpan = makeOutline({
      steps: [
        {
          line: 11,
          text: 'Given an order in <currency> for <amount>',
          placeholders: ['currency', 'amount'],
          placeholderSpans: [{ start: 18, end: 28, name: 'currency' }],
          argumentKind: 'none',
        },
      ],
    });
    expect(() =>
      analyzeGherkinOutlineRowCollapse({
        outlines: [missingSpan],
        authorizedTargets: [baseTarget],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin outline row collapse input');

    const overlapping = makeOutline({
      steps: [
        {
          line: 11,
          text: 'Given <a><b>',
          placeholders: ['a', 'b'],
          placeholderSpans: [
            { start: 6, end: 9, name: 'a' },
            { start: 8, end: 11, name: 'b' },
          ],
          argumentKind: 'none',
        },
      ],
    });
    expect(() =>
      analyzeGherkinOutlineRowCollapse({
        outlines: [overlapping],
        authorizedTargets: [baseTarget],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin outline row collapse input');

    const badArgKind = makeOutline({
      steps: [
        {
          line: 11,
          text: 'Given an order in <currency>',
          placeholders: ['currency'],
          placeholderSpans: [{ start: 18, end: 28, name: 'currency' }],
          argumentKind: 'inline_json' as 'none',
        },
      ],
    });
    expect(() =>
      analyzeGherkinOutlineRowCollapse({
        outlines: [badArgKind],
        authorizedTargets: [baseTarget],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin outline row collapse input');
  });

  it('bounds single-step and total expanded character work', () => {
    const repeats = Math.ceil(MAX_SINGLE_STEP_CHARS / 400) + 1;
    const token = '<x>';
    const text = Array.from({ length: repeats }, () => token).join(' ');
    const spans = Array.from({ length: repeats }, (_, i) => {
      const start = i * (token.length + 1);
      return { start, end: start + token.length, name: 'x' };
    });

    const singleStepOverflow = makeOutline({
      steps: [
        {
          line: 11,
          text,
          placeholders: ['x'],
          placeholderSpans: spans,
          argumentKind: 'none',
        },
      ],
      examples: [
        {
          line: 20,
          headers: ['x'],
          rows: [{ line: 22, cells: ['a'.repeat(512)] }],
        },
      ],
    });

    expect(() =>
      analyzeGherkinOutlineRowCollapse({
        outlines: [singleStepOverflow],
        authorizedTargets: [baseTarget],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin outline row collapse input');

    const perRowChars = 5000;
    const stepRepeats = 10;
    const stepText = Array.from({ length: stepRepeats }, () => '<x>').join('');
    const stepSpans = Array.from({ length: stepRepeats }, (_, i) => ({
      start: i * 3,
      end: i * 3 + 3,
      name: 'x',
    }));
    const rowCount = Math.ceil(MAX_EXPANDED_CHARS / perRowChars) + 2;

    const totalCharsOverflow = makeOutline({
      steps: [
        {
          line: 11,
          text: stepText,
          placeholders: ['x'],
          placeholderSpans: stepSpans,
          argumentKind: 'none',
        },
      ],
      examples: [
        {
          line: 20,
          headers: ['x'],
          rows: Array.from({ length: rowCount }, (_, i) => ({
            line: 22 + i,
            cells: ['b'.repeat(500)],
          })),
        },
      ],
    });

    expect(() =>
      analyzeGherkinOutlineRowCollapse({
        outlines: [totalCharsOverflow],
        authorizedTargets: [baseTarget],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin outline row collapse input');
  });
});

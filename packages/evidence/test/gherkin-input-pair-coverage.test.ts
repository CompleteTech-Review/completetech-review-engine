import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  GHERKIN_INPUT_PAIR_COVERAGE_VERSION,
  MAX_COLUMN_PAIRS,
  MAX_PAIR_TUPLES,
  analyzeGherkinInputPairCoverage,
  type GherkinInputPairCoverageInput,
  type GherkinInputPairCoverageDiagnosticCode,
  type GherkinLostInputPair,
} from '../src/gherkin-input-pair-coverage.js';
import type { GherkinExampleBindingOutline } from '../src/gherkin-example-bindings.js';

const here = dirname(fileURLToPath(import.meta.url));
const corpusPath = resolve(
  here,
  '../../../fixtures/evaluation/gherkin-input-pair-coverage-v1.json',
);

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly input: GherkinInputPairCoverageInput;
  readonly forbiddenSubstrings: readonly string[];
  readonly expectedLostPairs: readonly Omit<
    GherkinLostInputPair,
    'code' | 'message' | 'evidenceLevel' | 'firstMarginalRetained' | 'secondMarginalRetained'
  >[];
  readonly expectedDiagnosticCodes: readonly GherkinInputPairCoverageDiagnosticCode[];
}

interface CorpusFixture {
  readonly version: number;
  readonly profile: string;
  readonly provenance: string;
  readonly cases: readonly CorpusCase[];
}

function makeOutline(
  overrides?: Partial<GherkinExampleBindingOutline>,
): GherkinExampleBindingOutline {
  return {
    path: 'features/sample.feature',
    line: 10,
    name: 'Sample outline',
    references: [{ kind: 'issue', identifier: 'org/repo#1' }],
    steps: [{ line: 11, text: 'Given <a> and <b>', placeholders: ['a', 'b'] }],
    examples: [
      {
        line: 13,
        headers: ['a', 'b'],
        rows: [
          { line: 15, cells: ['SECRET_A', 'SECRET_1'] },
          { line: 16, cells: ['SECRET_A', 'SECRET_2'] },
          { line: 17, cells: ['SECRET_B', 'SECRET_1'] },
          { line: 18, cells: ['SECRET_B', 'SECRET_2'] },
        ],
      },
    ],
    ...overrides,
  };
}

function lossSignature(pair: {
  readonly outlineMatchId: string;
  readonly requirement: {
    readonly kind: string;
    readonly identifier: string;
    readonly source?: string;
  };
  readonly columns: readonly [string, string];
  readonly bothMarginalsRetained: boolean;
  readonly beforeLocations: readonly {
    readonly path: string;
    readonly outlineLine: number;
    readonly examplesLine: number;
    readonly rowLine: number;
    readonly examplesName?: string;
    readonly firstColumnIndex: number;
    readonly secondColumnIndex: number;
  }[];
}): string {
  return JSON.stringify({
    outlineMatchId: pair.outlineMatchId,
    requirement: pair.requirement,
    columns: pair.columns,
    bothMarginalsRetained: pair.bothMarginalsRetained,
    beforeLocations: pair.beforeLocations,
  });
}

describe('analyzeGherkinInputPairCoverage', () => {
  it('measures exact expected losses against the labeled local corpus', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFixture;
    expect(corpus.version).toBe(1);
    expect(corpus.cases.length).toBeGreaterThanOrEqual(8);

    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;

    for (const testCase of corpus.cases) {
      const result = analyzeGherkinInputPairCoverage(testCase.input);
      expect(result.version, testCase.id).toBe(GHERKIN_INPUT_PAIR_COVERAGE_VERSION);
      expect(result.summary.evidenceLevel, testCase.id).toBe('model_inferred');

      const serialized = JSON.stringify(result);
      for (const forbidden of testCase.forbiddenSubstrings) {
        expect(serialized, `${testCase.id} leaked ${forbidden}`).not.toContain(forbidden);
      }

      const actualCodes = [...new Set(result.diagnostics.map((d) => d.code))].sort();
      const expectedCodes = [...new Set(testCase.expectedDiagnosticCodes)].sort();
      expect(actualCodes, `${testCase.id} diagnostic codes`).toEqual(expectedCodes);

      const expectedSet = new Set(testCase.expectedLostPairs.map(lossSignature));
      const actualSet = new Set(result.lostPairs.map(lossSignature));

      for (const sig of actualSet) {
        if (expectedSet.has(sig)) truePositives += 1;
        else falsePositives += 1;
      }
      for (const sig of expectedSet) {
        if (!actualSet.has(sig)) falseNegatives += 1;
      }

      expect(result.lostPairs.map(lossSignature), `${testCase.id} lost pairs`).toEqual(
        testCase.expectedLostPairs.map(lossSignature),
      );

      for (const loss of result.lostPairs) {
        expect(loss.evidenceLevel, testCase.id).toBe('model_inferred');
      }
      for (const diag of result.diagnostics) {
        expect(diag.evidenceLevel, testCase.id).toBe('model_inferred');
      }
    }

    expect(falsePositives).toBe(0);
    expect(falseNegatives).toBe(0);
    expect(truePositives).toBe(5);
  });

  it('detects diagonal replacement retaining both marginals without exposing cell contents', () => {
    const before = makeOutline();
    const after = makeOutline({
      examples: [
        {
          line: 13,
          headers: ['a', 'b'],
          rows: [
            { line: 15, cells: ['SECRET_A', 'SECRET_1'] },
            { line: 16, cells: ['SECRET_B', 'SECRET_2'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinInputPairCoverage({
      before: [before],
      after: [after],
      authorizedTargets: [{ kind: 'issue', identifier: 'org/repo#1', source: 'github' }],
      inventoryComplete: true,
      outlineMatches: [
        {
          id: 'm1',
          before: { path: before.path, line: before.line },
          after: { path: after.path, line: after.line },
        },
      ],
      columnPairs: [['a', 'b']],
    });

    expect(result.summary.lostCombinationCount).toBe(2);
    expect(result.summary.marginalRetainedLossCount).toBe(2);
    expect(result.lostPairs.every((p) => p.bothMarginalsRetained)).toBe(true);
    expect(result.lostPairs.map((p) => p.beforeLocations.map((l) => l.rowLine))).toEqual([
      [16],
      [17],
    ]);

    const json = JSON.stringify(result);
    expect(json).not.toContain('SECRET_A');
    expect(json).not.toContain('SECRET_B');
    expect(json).not.toContain('SECRET_1');
    expect(json).not.toContain('SECRET_2');
  });

  it('handles header reordering and strips extra fields on authorizedTargets', () => {
    const before = makeOutline({
      examples: [
        {
          line: 13,
          headers: ['a', 'b'],
          rows: [
            { line: 15, cells: ['VAL_X', 'VAL_1'] },
            { line: 16, cells: ['VAL_Y', 'VAL_2'] },
          ],
        },
      ],
    });
    const after = makeOutline({
      examples: [
        {
          line: 13,
          headers: ['b', 'a'],
          rows: [
            { line: 15, cells: ['VAL_2', 'VAL_Y'] },
            { line: 16, cells: ['VAL_1', 'VAL_X'] },
          ],
        },
      ],
    });

    const targetWithSecret = {
      kind: 'issue' as const,
      identifier: 'org/repo#1',
      source: 'github',
      extraBody: 'DO_NOT_LEAK_BODY',
    };

    const result = analyzeGherkinInputPairCoverage({
      before: [before],
      after: [after],
      authorizedTargets: [targetWithSecret],
      inventoryComplete: true,
      outlineMatches: [
        {
          id: 'm1',
          before: { path: before.path, line: before.line },
          after: { path: after.path, line: after.line },
        },
      ],
      columnPairs: [['a', 'b']],
    });

    expect(result.lostPairs).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('DO_NOT_LEAK_BODY');
  });

  it('handles duplicates and preserves original row/column locations on loss', () => {
    const before = makeOutline({
      examples: [
        {
          line: 13,
          headers: ['b', 'a'],
          rows: [
            { line: 15, cells: ['ONE', 'ALPHA'] },
            { line: 16, cells: ['ONE', 'ALPHA'] },
            { line: 17, cells: ['TWO', 'BETA'] },
          ],
        },
      ],
    });
    const after = makeOutline({
      examples: [
        {
          line: 13,
          headers: ['a', 'b'],
          rows: [{ line: 15, cells: ['BETA', 'TWO'] }],
        },
      ],
    });

    const result = analyzeGherkinInputPairCoverage({
      before: [before],
      after: [after],
      authorizedTargets: [{ kind: 'issue', identifier: 'org/repo#1' }],
      inventoryComplete: true,
      outlineMatches: [
        {
          id: 'm1',
          before: { path: before.path, line: before.line },
          after: { path: after.path, line: after.line },
        },
      ],
      columnPairs: [['a', 'b']],
    });

    expect(result.lostPairs).toHaveLength(1);
    expect(result.lostPairs[0]?.beforeLocations).toEqual([
      {
        path: 'features/sample.feature',
        outlineLine: 10,
        examplesLine: 13,
        rowLine: 15,
        firstColumnIndex: 1,
        secondColumnIndex: 0,
      },
      {
        path: 'features/sample.feature',
        outlineLine: 10,
        examplesLine: 13,
        rowLine: 16,
        firstColumnIndex: 1,
        secondColumnIndex: 0,
      },
    ]);
  });

  it('counts coverage restored in another Examples block for the same requirement', () => {
    const before = makeOutline({
      examples: [
        {
          line: 13,
          name: 'Block A',
          headers: ['a', 'b'],
          rows: [
            { line: 15, cells: ['X', '1'] },
            { line: 16, cells: ['Y', '2'] },
          ],
        },
      ],
    });
    const after = makeOutline({
      examples: [
        {
          line: 13,
          name: 'Block A',
          headers: ['a', 'b'],
          rows: [{ line: 15, cells: ['X', '1'] }],
        },
        {
          line: 20,
          name: 'Block B',
          headers: ['a', 'b'],
          rows: [{ line: 22, cells: ['Y', '2'] }],
        },
      ],
    });

    const result = analyzeGherkinInputPairCoverage({
      before: [before],
      after: [after],
      authorizedTargets: [{ kind: 'issue', identifier: 'org/repo#1' }],
      inventoryComplete: true,
      outlineMatches: [
        {
          id: 'm1',
          before: { path: before.path, line: before.line },
          after: { path: after.path, line: after.line },
        },
      ],
      columnPairs: [['a', 'b']],
    });

    expect(result.lostPairs).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('separates unrelated and unauthorized requirements', () => {
    const before = makeOutline({
      references: [],
      examples: [
        {
          line: 13,
          references: [{ kind: 'issue', identifier: 'org/repo#1' }],
          headers: ['a', 'b'],
          rows: [
            { line: 15, cells: ['X', '1'] },
            { line: 16, cells: ['Y', '2'] },
          ],
        },
        {
          line: 20,
          references: [{ kind: 'issue', identifier: 'org/repo#2' }],
          headers: ['a', 'b'],
          rows: [{ line: 22, cells: ['Y', '2'] }],
        },
        {
          line: 25,
          references: [{ kind: 'issue', identifier: 'org/repo#999' }],
          headers: ['a', 'b'],
          rows: [{ line: 27, cells: ['Z', '3'] }],
        },
      ],
    });
    const after = makeOutline({
      references: [],
      examples: [
        {
          line: 13,
          references: [{ kind: 'issue', identifier: 'org/repo#1' }],
          headers: ['a', 'b'],
          rows: [{ line: 15, cells: ['X', '1'] }],
        },
        {
          line: 20,
          references: [{ kind: 'issue', identifier: 'org/repo#2' }],
          headers: ['a', 'b'],
          rows: [{ line: 22, cells: ['Y', '2'] }],
        },
        {
          line: 25,
          references: [{ kind: 'issue', identifier: 'org/repo#999' }],
          headers: ['a', 'b'],
          rows: [{ line: 27, cells: ['W', '4'] }],
        },
      ],
    });

    const result = analyzeGherkinInputPairCoverage({
      before: [before],
      after: [after],
      authorizedTargets: [
        { kind: 'issue', identifier: 'org/repo#1' },
        { kind: 'issue', identifier: 'org/repo#2' },
      ],
      inventoryComplete: true,
      outlineMatches: [
        {
          id: 'm1',
          before: { path: before.path, line: before.line },
          after: { path: after.path, line: after.line },
        },
      ],
      columnPairs: [['a', 'b']],
    });

    expect(result.lostPairs).toHaveLength(1);
    expect(result.lostPairs[0]?.requirement.identifier).toBe('org/repo#1');
    expect(result.affectedRequirements.map((r) => r.identifier)).toEqual(['org/repo#1']);
    expect(JSON.stringify(result)).not.toContain('org/repo#999');
  });

  it('separates ragged rows in after from proven losses', () => {
    const before = makeOutline();
    const after = makeOutline({
      examples: [
        {
          line: 13,
          headers: ['a', 'b'],
          rows: [
            { line: 15, cells: ['SECRET_A', 'SECRET_1'] },
            { line: 16, cells: ['SECRET_B'] },
          ],
        },
      ],
    });

    const result = analyzeGherkinInputPairCoverage({
      before: [before],
      after: [after],
      authorizedTargets: [{ kind: 'issue', identifier: 'org/repo#1' }],
      inventoryComplete: true,
      outlineMatches: [
        {
          id: 'm1',
          before: { path: before.path, line: before.line },
          after: { path: after.path, line: after.line },
        },
      ],
      columnPairs: [['a', 'b']],
    });

    expect(result.lostPairs).toEqual([]);
    expect(result.summary.malformedRowCount).toBe(1);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'malformed_rows',
          outlineMatchId: 'm1',
          examplesLine: 13,
          rowLine: 16,
          evidenceLevel: 'model_inferred',
        }),
      ]),
    );
  });

  it('separates incomplete trace data and ambiguous requirements from proven losses', () => {
    const before = makeOutline();
    const after = makeOutline({
      examples: [
        {
          line: 13,
          headers: ['a', 'b'],
          rows: [{ line: 15, cells: ['SECRET_A', 'SECRET_1'] }],
        },
      ],
    });

    const result = analyzeGherkinInputPairCoverage({
      before: [before],
      after: [after],
      authorizedTargets: [
        { kind: 'issue', identifier: 'org/repo#1', source: 'source-a' },
        { kind: 'issue', identifier: 'org/repo#1', source: 'source-b' },
      ],
      inventoryComplete: true,
      outlineMatches: [
        {
          id: 'm1',
          before: { path: before.path, line: before.line },
          after: { path: after.path, line: after.line },
        },
      ],
      columnPairs: [['a', 'b']],
    });

    expect(result.lostPairs).toEqual([]);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'incomplete_trace',
          reason: 'ambiguous_requirement',
          evidenceLevel: 'model_inferred',
        }),
      ]),
    );
  });

  it('reports unmatched outlines and missing match targets as incomplete_trace', () => {
    const before = makeOutline();
    const after = makeOutline({ line: 30 });

    const result = analyzeGherkinInputPairCoverage({
      before: [before],
      after: [after],
      authorizedTargets: [{ kind: 'issue', identifier: 'org/repo#1' }],
      inventoryComplete: true,
      outlineMatches: [],
      columnPairs: [['a', 'b']],
    });

    expect(result.lostPairs).toEqual([]);
    expect(result.summary.incompleteTraceCount).toBe(2);
    expect(result.diagnostics.every((d) => d.code === 'incomplete_trace')).toBe(true);
  });

  it('reports missing_pair_column when a selected column is absent from usable blocks', () => {
    const before = makeOutline();
    const after = makeOutline();

    const result = analyzeGherkinInputPairCoverage({
      before: [before],
      after: [after],
      authorizedTargets: [{ kind: 'issue', identifier: 'org/repo#1' }],
      inventoryComplete: true,
      outlineMatches: [
        {
          id: 'm1',
          before: { path: before.path, line: before.line },
          after: { path: after.path, line: after.line },
        },
      ],
      columnPairs: [['a', 'missing_col']],
    });

    expect(result.lostPairs).toEqual([]);
    expect(result.summary.missingPairColumnCount).toBe(1);
    expect(result.diagnostics[0]?.code).toBe('missing_pair_column');
  });

  it('rejects duplicate pairs, self pairs, duplicate matches, and excessive pair expansion', () => {
    const base = makeOutline();
    const match = {
      id: 'm1',
      before: { path: base.path, line: base.line },
      after: { path: base.path, line: base.line },
    };

    expect(() =>
      analyzeGherkinInputPairCoverage({
        before: [base],
        after: [base],
        authorizedTargets: [{ kind: 'issue', identifier: 'org/repo#1' }],
        inventoryComplete: true,
        outlineMatches: [match],
        columnPairs: [['a', 'a']],
      }),
    ).toThrow('Invalid gherkin input pair coverage input');

    expect(() =>
      analyzeGherkinInputPairCoverage({
        before: [base],
        after: [base],
        authorizedTargets: [{ kind: 'issue', identifier: 'org/repo#1' }],
        inventoryComplete: true,
        outlineMatches: [match],
        columnPairs: [
          ['a', 'b'],
          ['a', 'b'],
        ],
      }),
    ).toThrow('Invalid gherkin input pair coverage input');

    expect(() =>
      analyzeGherkinInputPairCoverage({
        before: [base],
        after: [base],
        authorizedTargets: [{ kind: 'issue', identifier: 'org/repo#1' }],
        inventoryComplete: true,
        outlineMatches: [match, { ...match, id: 'm2' }],
        columnPairs: [['a', 'b']],
      }),
    ).toThrow('Invalid gherkin input pair coverage input');

    const tooManyPairs = Array.from(
      { length: MAX_COLUMN_PAIRS + 1 },
      (_, i) => [`c${i}`, `d${i}`] as const,
    );
    expect(() =>
      analyzeGherkinInputPairCoverage({
        before: [base],
        after: [base],
        authorizedTargets: [{ kind: 'issue', identifier: 'org/repo#1' }],
        inventoryComplete: true,
        outlineMatches: [match],
        columnPairs: tooManyPairs,
      }),
    ).toThrow('Invalid gherkin input pair coverage input');

    const cols = Array.from({ length: 16 }, (_, i) => `c${i}`);
    const manyPairs: (readonly [string, string])[] = [];
    for (let i = 0; i < cols.length && manyPairs.length < MAX_COLUMN_PAIRS; i += 1) {
      for (let j = i + 1; j < cols.length && manyPairs.length < MAX_COLUMN_PAIRS; j += 1) {
        manyPairs.push([cols[i]!, cols[j]!]);
      }
    }
    const rowsNeeded = 600;
    expect(2 * rowsNeeded * manyPairs.length).toBeGreaterThan(MAX_PAIR_TUPLES);
    const bigOutline = makeOutline({
      steps: [{ line: 11, text: 'Given <c0>', placeholders: ['c0'] }],
      examples: [
        {
          line: 13,
          headers: cols,
          rows: Array.from({ length: rowsNeeded }, (_, r) => ({
            line: 15 + r,
            cells: cols.map(() => `v${r}`),
          })),
        },
      ],
    });

    expect(() =>
      analyzeGherkinInputPairCoverage({
        before: [bigOutline],
        after: [bigOutline],
        authorizedTargets: [{ kind: 'issue', identifier: 'org/repo#1' }],
        inventoryComplete: true,
        outlineMatches: [match],
        columnPairs: manyPairs,
      }),
    ).toThrow('Invalid gherkin input pair coverage input');
  });
});

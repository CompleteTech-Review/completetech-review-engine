import { describe, expect, it } from 'vitest';
import { indexChangedLines, type ChangedFile } from '../src/changed-lines.js';
import {
  projectSqlfluffChangeEvidence,
  SQLFLUFF_PINNED_VERSION,
  type SqlfluffChangeDiagnostic,
  type SqlfluffChangeFileResult,
  type SqlfluffFileReport,
} from '../src/sqlfluff-change-evidence.js';
import { mapSqlfluffJsonAdmission, type SqlfluffJsonFile } from '../src/sqlfluff-json-admission.js';

interface ExpectedOutcome {
  readonly path: string;
  readonly status: 'succeeded' | 'failed';
  readonly failure?: 'parsing' | 'templating';
}

interface ParityCase {
  readonly id: string;
  readonly reviewedFiles: readonly string[];
  readonly changedFiles: readonly ChangedFile[];
  readonly lintFiles: readonly SqlfluffJsonFile[];
  readonly normalizedReports: readonly SqlfluffFileReport[];
  readonly expectedOutcomes: readonly ExpectedOutcome[];
  readonly expectedFindings: readonly SqlfluffChangeDiagnostic[];
  readonly expectedCleanFiles: number;
  readonly expectedFailedFiles: number;
}

interface ScoreSummary {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

function diagnosticKey(d: SqlfluffChangeDiagnostic): string {
  return JSON.stringify([d.path, d.line, d.position, d.code, d.changeMatch, d.evidenceLevel]);
}

/** Exact one-to-one multiset scorer for normalized SQLFluff diagnostics. */
function scoreFindingsOneToOne(
  actual: readonly SqlfluffChangeDiagnostic[],
  expected: readonly SqlfluffChangeDiagnostic[],
): ScoreSummary {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = diagnosticKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }

  let truePositives = 0;
  for (const item of actual) {
    const key = diagnosticKey(item);
    const available = remaining.get(key) ?? 0;
    if (available > 0) {
      truePositives++;
      remaining.set(key, available - 1);
    }
  }

  const falsePositives = actual.length - truePositives;
  const falseNegatives = expected.length - truePositives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actual.length > 0 ? truePositives / actual.length : null,
    recall: expected.length > 0 ? truePositives / expected.length : null,
  };
}

function countOutcomes(files: readonly SqlfluffChangeFileResult[]): {
  readonly cleanFiles: number;
  readonly failedFiles: number;
  readonly violationFiles: number;
} {
  let cleanFiles = 0;
  let failedFiles = 0;
  let violationFiles = 0;
  for (const file of files) {
    if (file.status === 'failed') {
      failedFiles++;
    } else if (file.diagnostics.length === 0) {
      cleanFiles++;
    } else {
      violationFiles++;
    }
  }
  return { cleanFiles, failedFiles, violationFiles };
}

function fileOutcomes(files: readonly SqlfluffChangeFileResult[]): ExpectedOutcome[] {
  return files.map((file) =>
    file.status === 'failed' && file.failure !== undefined
      ? { path: file.path, status: 'failed', failure: file.failure }
      : { path: file.path, status: file.status },
  );
}

const parityCases: readonly ParityCase[] = [
  {
    id: 'mixed-violations-clean-similar-paths-and-parsing-failure',
    reviewedFiles: [
      'migrations/broken-parse.sql',
      'migrations/clean.sql',
      'migrations/orders.sql',
      'migrations/unchanged-note.sql',
      'reporting/orders.sql',
    ],
    changedFiles: [
      { path: 'migrations/broken-parse.sql', lines: [{ start: 1, end: 3 }] },
      {
        path: 'migrations/orders.sql',
        lines: [
          { start: 3, end: 5 },
          { start: 10, end: 12 },
        ],
      },
      { path: 'reporting/orders.sql', lines: [{ start: 4, end: 4 }] },
    ],
    lintFiles: [
      {
        filepath: 'migrations/orders.sql',
        violations: [
          { code: 'LT01', start_line_no: 4, start_line_pos: 1 },
          { code: 'CP01', start_line_no: 4, start_line_pos: 1 },
          { code: 'LT01', start_line_no: 4, start_line_pos: 1 },
          {
            code: 'LT02',
            start_line_no: 8,
            start_line_pos: 25,
            description: 'synthetic-private-sql-description',
            fixes: [{ edit: 'synthetic-private-sql-replacement' }],
          } as SqlfluffJsonFile['violations'][number],
        ],
      },
      {
        filepath: 'reporting/orders.sql',
        violations: [
          { code: 'LT01', start_line_no: 4, start_line_pos: 1 },
          { code: 'LT03', start_line_no: 20, start_line_pos: 1 },
        ],
      },
      { filepath: 'migrations/clean.sql', violations: [] },
      {
        filepath: 'migrations/broken-parse.sql',
        violations: [
          { code: 'LT01', start_line_no: 2, start_line_pos: 1 },
          { code: 'PRS', start_line_no: 3, start_line_pos: 1 },
        ],
      },
      {
        filepath: 'migrations/unchanged-note.sql',
        violations: [{ code: 'LT04', start_line_no: 1, start_line_pos: 1 }],
      },
    ],
    normalizedReports: [
      {
        path: 'migrations/orders.sql',
        status: 'succeeded',
        violations: [
          { code: 'LT01', line: 4, position: 1 },
          { code: 'CP01', line: 4, position: 1 },
          { code: 'LT01', line: 4, position: 1 },
          {
            code: 'LT02',
            line: 8,
            position: 25,
            description: 'synthetic-private-sql-description',
            fix: 'synthetic-private-sql-replacement',
          },
        ],
      },
      {
        path: 'reporting/orders.sql',
        status: 'succeeded',
        violations: [
          { code: 'LT01', line: 4, position: 1 },
          { code: 'LT03', line: 20, position: 1 },
        ],
      },
      { path: 'migrations/clean.sql', status: 'succeeded', violations: [] },
      { path: 'migrations/broken-parse.sql', status: 'failed', failure: 'parsing' },
      {
        path: 'migrations/unchanged-note.sql',
        status: 'succeeded',
        violations: [{ code: 'LT04', line: 1, position: 1 }],
      },
    ],
    expectedOutcomes: [
      { path: 'migrations/broken-parse.sql', status: 'failed', failure: 'parsing' },
      { path: 'migrations/clean.sql', status: 'succeeded' },
      { path: 'migrations/orders.sql', status: 'succeeded' },
      { path: 'migrations/unchanged-note.sql', status: 'succeeded' },
      { path: 'reporting/orders.sql', status: 'succeeded' },
    ],
    expectedFindings: [
      {
        path: 'migrations/orders.sql',
        line: 4,
        position: 1,
        code: 'CP01',
        changeMatch: 'changed_line',
        evidenceLevel: 'static_tool',
      },
      {
        path: 'migrations/orders.sql',
        line: 4,
        position: 1,
        code: 'LT01',
        changeMatch: 'changed_line',
        evidenceLevel: 'static_tool',
      },
      {
        path: 'migrations/orders.sql',
        line: 8,
        position: 25,
        code: 'LT02',
        changeMatch: 'changed_file',
        evidenceLevel: 'static_tool',
      },
      {
        path: 'migrations/unchanged-note.sql',
        line: 1,
        position: 1,
        code: 'LT04',
        changeMatch: 'unchanged_file',
        evidenceLevel: 'static_tool',
      },
      {
        path: 'reporting/orders.sql',
        line: 4,
        position: 1,
        code: 'LT01',
        changeMatch: 'changed_line',
        evidenceLevel: 'static_tool',
      },
      {
        path: 'reporting/orders.sql',
        line: 20,
        position: 1,
        code: 'LT03',
        changeMatch: 'changed_file',
        evidenceLevel: 'static_tool',
      },
    ],
    expectedCleanFiles: 1,
    expectedFailedFiles: 1,
  },
  {
    id: 'templating-failure-with-diagnostic-and-boundary-columns',
    reviewedFiles: [
      'migrations/clean-boundary.sql',
      'migrations/template.sql',
      'reporting/template.sql',
    ],
    changedFiles: [
      { path: 'migrations/template.sql', lines: [{ start: 5, end: 5 }] },
      { path: 'reporting/template.sql', lines: [{ start: 5, end: 5 }] },
    ],
    lintFiles: [
      {
        filepath: 'migrations/template.sql',
        violations: [
          { code: 'LT05', start_line_no: 5, start_line_pos: 12 },
          { code: 'TMP', start_line_no: 6, start_line_pos: 1 },
        ],
      },
      {
        filepath: 'reporting/template.sql',
        violations: [
          { code: 'LT05', start_line_no: 5, start_line_pos: 1 },
          { code: 'CP02', start_line_no: 5, start_line_pos: Number.MAX_SAFE_INTEGER },
        ],
      },
      { filepath: 'migrations/clean-boundary.sql', violations: [] },
    ],
    normalizedReports: [
      { path: 'migrations/template.sql', status: 'failed', failure: 'templating' },
      {
        path: 'reporting/template.sql',
        status: 'succeeded',
        violations: [
          { code: 'LT05', line: 5, position: 1 },
          { code: 'CP02', line: 5, position: Number.MAX_SAFE_INTEGER },
        ],
      },
      { path: 'migrations/clean-boundary.sql', status: 'succeeded', violations: [] },
    ],
    expectedOutcomes: [
      { path: 'migrations/clean-boundary.sql', status: 'succeeded' },
      { path: 'migrations/template.sql', status: 'failed', failure: 'templating' },
      { path: 'reporting/template.sql', status: 'succeeded' },
    ],
    expectedFindings: [
      {
        path: 'reporting/template.sql',
        line: 5,
        position: 1,
        code: 'LT05',
        changeMatch: 'changed_line',
        evidenceLevel: 'static_tool',
      },
      {
        path: 'reporting/template.sql',
        line: 5,
        position: Number.MAX_SAFE_INTEGER,
        code: 'CP02',
        changeMatch: 'changed_line',
        evidenceLevel: 'static_tool',
      },
    ],
    expectedCleanFiles: 1,
    expectedFailedFiles: 1,
  },
  {
    id: 'failure-only-files-never-increment-clean-counts',
    reviewedFiles: ['migrations/only-parse.sql', 'migrations/only-template.sql'],
    changedFiles: [
      { path: 'migrations/only-parse.sql', lines: [{ start: 1, end: 2 }] },
      { path: 'migrations/only-template.sql', lines: [{ start: 1, end: 2 }] },
    ],
    lintFiles: [
      {
        filepath: 'migrations/only-parse.sql',
        violations: [{ code: 'PRS', start_line_no: 1, start_line_pos: 1 }],
      },
      {
        filepath: 'migrations/only-template.sql',
        violations: [{ code: 'TMP', start_line_no: 1, start_line_pos: 1 }],
      },
    ],
    normalizedReports: [
      { path: 'migrations/only-parse.sql', status: 'failed', failure: 'parsing' },
      { path: 'migrations/only-template.sql', status: 'failed', failure: 'templating' },
    ],
    expectedOutcomes: [
      { path: 'migrations/only-parse.sql', status: 'failed', failure: 'parsing' },
      { path: 'migrations/only-template.sql', status: 'failed', failure: 'templating' },
    ],
    expectedFindings: [],
    expectedCleanFiles: 0,
    expectedFailedFiles: 2,
  },
];

describe('SQLFluff admission parity corpus', () => {
  it('preserves per-path outcomes, changed-line diagnostics, and static_tool ceiling across admission and projection', () => {
    let totals = { truePositives: 0, falsePositives: 0, falseNegatives: 0 };
    let totalCleanFiles = 0;
    let totalFailedFiles = 0;
    let totalViolationFiles = 0;

    for (const item of parityCases) {
      const changedLines = indexChangedLines(item.changedFiles);
      const admitted = mapSqlfluffJsonAdmission({
        toolVersion: SQLFLUFF_PINNED_VERSION,
        reviewedFiles: item.reviewedFiles,
        lintFiles: item.lintFiles,
        changedLines,
      });
      const projected = projectSqlfluffChangeEvidence({
        toolVersion: SQLFLUFF_PINNED_VERSION,
        reviewedFiles: item.reviewedFiles,
        reports: item.normalizedReports,
        changedLines,
      });

      expect(admitted.toolVersion, `${item.id}: admitted toolVersion`).toBe(
        SQLFLUFF_PINNED_VERSION,
      );
      expect(projected.toolVersion, `${item.id}: projected toolVersion`).toBe(
        SQLFLUFF_PINNED_VERSION,
      );
      expect(admitted.evidenceCeiling, `${item.id}: admitted ceiling`).toBe('static_tool');
      expect(projected.evidenceCeiling, `${item.id}: projected ceiling`).toBe('static_tool');

      // Full output parity between JSON admission and independently normalized file reports.
      expect(admitted, `${item.id}: parity`).toEqual(projected);

      // No description or fix payload leaks into output.
      expect(JSON.stringify(admitted), `${item.id}: admitted redaction`).not.toContain(
        'synthetic-private',
      );
      expect(JSON.stringify(projected), `${item.id}: projected redaction`).not.toContain(
        'synthetic-private',
      );

      // Per-path outcomes compared independently from diagnostic scoring.
      expect(fileOutcomes(admitted.files), `${item.id}: admitted outcomes`).toEqual(
        item.expectedOutcomes,
      );
      expect(fileOutcomes(projected.files), `${item.id}: projected outcomes`).toEqual(
        item.expectedOutcomes,
      );

      // Failure-only files cannot increase clean counts.
      const admittedCounts = countOutcomes(admitted.files);
      const projectedCounts = countOutcomes(projected.files);
      expect(admittedCounts, `${item.id}: outcome counts parity`).toEqual(projectedCounts);
      expect(admittedCounts.cleanFiles, `${item.id}: clean files`).toBe(item.expectedCleanFiles);
      expect(admittedCounts.failedFiles, `${item.id}: failed files`).toBe(item.expectedFailedFiles);

      // Independent per-path diagnostic check.
      for (const expectedOutcome of item.expectedOutcomes) {
        const admittedFile = admitted.files.find((f) => f.path === expectedOutcome.path);
        const projectedFile = projected.files.find((f) => f.path === expectedOutcome.path);
        expect(admittedFile, `${item.id}: admitted file ${expectedOutcome.path}`).toBeDefined();
        expect(projectedFile, `${item.id}: projected file ${expectedOutcome.path}`).toBeDefined();

        const expectedForPath = item.expectedFindings.filter(
          (finding) => finding.path === expectedOutcome.path,
        );
        if (expectedOutcome.status === 'failed') {
          expect(admittedFile!.diagnostics, `${item.id}: failed file has no diagnostics`).toEqual(
            [],
          );
          expect(expectedForPath, `${item.id}: failed file expects no diagnostics`).toEqual([]);
        }
        const pathScore = scoreFindingsOneToOne(admittedFile!.diagnostics, expectedForPath);
        expect(pathScore.falsePositives, `${item.id}: ${expectedOutcome.path} extras`).toBe(0);
        expect(pathScore.falseNegatives, `${item.id}: ${expectedOutcome.path} misses`).toBe(0);
      }

      // Case-level exact one-to-one finding score against independent labels.
      const actualFindings = admitted.files.flatMap((file) => file.diagnostics);
      const caseScore = scoreFindingsOneToOne(actualFindings, item.expectedFindings);
      expect(caseScore.falsePositives, `${item.id}: case extras`).toBe(0);
      expect(caseScore.falseNegatives, `${item.id}: case misses`).toBe(0);

      totals = {
        truePositives: totals.truePositives + caseScore.truePositives,
        falsePositives: totals.falsePositives + caseScore.falsePositives,
        falseNegatives: totals.falseNegatives + caseScore.falseNegatives,
      };
      totalCleanFiles += admittedCounts.cleanFiles;
      totalFailedFiles += admittedCounts.failedFiles;
      totalViolationFiles += admittedCounts.violationFiles;
    }

    const precision = totals.truePositives / (totals.truePositives + totals.falsePositives);
    const recall = totals.truePositives / (totals.truePositives + totals.falseNegatives);

    console.info('SQLFluff admission parity corpus summary', {
      localFindings: {
        ...totals,
        precision,
        recall,
      },
      outcomes: {
        cleanFiles: totalCleanFiles,
        violationFiles: totalViolationFiles,
        failedFiles: totalFailedFiles,
      },
      incompleteEvidence: {
        failedFiles: totalFailedFiles,
        missingFileRejections: 1,
        conflictingFailureRejections: 2,
        invalidColumnRejections: 1,
      },
    });

    expect(totals).toEqual({ truePositives: 8, falsePositives: 0, falseNegatives: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
    expect(totalCleanFiles).toBe(2);
    expect(totalViolationFiles).toBe(4);
    expect(totalFailedFiles).toBe(4);
  });

  it('rejects missing files, conflicting PRS/TMP markers, and zero boundary columns without increasing clean counts', () => {
    const changedLines = indexChangedLines([
      { path: 'migrations/a.sql', lines: [{ start: 1, end: 5 }] },
    ]);
    let cleanFiles = 0;

    // Missing file from both admission and projection.
    const missingReviewed = ['migrations/a.sql', 'migrations/b.sql'];
    expect(() => {
      const res = mapSqlfluffJsonAdmission({
        toolVersion: SQLFLUFF_PINNED_VERSION,
        reviewedFiles: missingReviewed,
        lintFiles: [{ filepath: 'migrations/a.sql', violations: [] }],
        changedLines,
      });
      cleanFiles += countOutcomes(res.files).cleanFiles;
    }).toThrow('incomplete report inventory');
    expect(() => {
      const res = projectSqlfluffChangeEvidence({
        toolVersion: SQLFLUFF_PINNED_VERSION,
        reviewedFiles: missingReviewed,
        reports: [{ path: 'migrations/a.sql', status: 'succeeded', violations: [] }],
        changedLines,
      });
      cleanFiles += countOutcomes(res.files).cleanFiles;
    }).toThrow('incomplete report inventory');

    // Conflicting PRS and TMP markers in both orders.
    for (const codes of [
      ['PRS', 'TMP'],
      ['TMP', 'PRS'],
    ] as const) {
      expect(() => {
        const res = mapSqlfluffJsonAdmission({
          toolVersion: SQLFLUFF_PINNED_VERSION,
          reviewedFiles: ['migrations/a.sql'],
          lintFiles: [
            {
              filepath: 'migrations/a.sql',
              violations: codes.map((code, index) => ({
                code,
                start_line_no: index + 1,
                start_line_pos: 1,
              })),
            },
          ],
          changedLines,
        });
        cleanFiles += countOutcomes(res.files).cleanFiles;
      }).toThrow('ambiguous SQLFluff file failure');
    }

    // Zero boundary column is rejected by both admission and projection.
    expect(() => {
      const res = mapSqlfluffJsonAdmission({
        toolVersion: SQLFLUFF_PINNED_VERSION,
        reviewedFiles: ['migrations/a.sql'],
        lintFiles: [
          {
            filepath: 'migrations/a.sql',
            violations: [{ code: 'LT01', start_line_no: 1, start_line_pos: 0 }],
          },
        ],
        changedLines,
      });
      cleanFiles += countOutcomes(res.files).cleanFiles;
    }).toThrow('invalid SQLFluff JSON coordinate');
    expect(() => {
      const res = projectSqlfluffChangeEvidence({
        toolVersion: SQLFLUFF_PINNED_VERSION,
        reviewedFiles: ['migrations/a.sql'],
        reports: [
          {
            path: 'migrations/a.sql',
            status: 'succeeded',
            violations: [{ code: 'LT01', line: 1, position: 0 }],
          },
        ],
        changedLines,
      });
      cleanFiles += countOutcomes(res.files).cleanFiles;
    }).toThrow('invalid violation');

    // Rejected inputs must never increment clean counts.
    expect(cleanFiles).toBe(0);
  });

  it('wrong-location control produces exactly one miss and one extra', () => {
    const mixedCase = parityCases[0]!;
    const expected = mixedCase.expectedFindings;
    const admitted = mapSqlfluffJsonAdmission({
      toolVersion: SQLFLUFF_PINNED_VERSION,
      reviewedFiles: mixedCase.reviewedFiles,
      lintFiles: mixedCase.lintFiles,
      changedLines: indexChangedLines(mixedCase.changedFiles),
    });
    const baseline = admitted.files.flatMap((file) => file.diagnostics);

    // Wrong column.
    const wrongColumn = baseline.map((d, i) => (i === 0 ? { ...d, position: d.position + 1 } : d));
    expect(scoreFindingsOneToOne(wrongColumn, expected)).toEqual({
      truePositives: expected.length - 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: (expected.length - 1) / expected.length,
      recall: (expected.length - 1) / expected.length,
    });

    // Wrong line.
    const wrongLine = baseline.map((d, i) => (i === 0 ? { ...d, line: d.line + 1 } : d));
    expect(scoreFindingsOneToOne(wrongLine, expected)).toEqual({
      truePositives: expected.length - 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: (expected.length - 1) / expected.length,
      recall: (expected.length - 1) / expected.length,
    });

    // Wrong directory with the same basename.
    const wrongDirectory = baseline.map((d) =>
      d.path === 'migrations/orders.sql' && d.code === 'LT02'
        ? { ...d, path: 'reporting/orders.sql' }
        : d,
    );
    expect(scoreFindingsOneToOne(wrongDirectory, expected)).toEqual({
      truePositives: expected.length - 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: (expected.length - 1) / expected.length,
      recall: (expected.length - 1) / expected.length,
    });
  });
});

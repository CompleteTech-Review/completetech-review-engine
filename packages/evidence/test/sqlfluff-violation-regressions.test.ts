import { describe, expect, it } from 'vitest';
import { indexChangedLines } from '../src/changed-lines.js';
import {
  SQLFLUFF_PINNED_VERSION,
  type SqlfluffFileReport,
} from '../src/sqlfluff-change-evidence.js';
import { compareSqlfluffViolationRegressions } from '../src/sqlfluff-violation-regressions.js';

const report = (
  path: string,
  violations: { code: string; line: number; position: number }[],
): SqlfluffFileReport => ({
  path,
  status: 'succeeded',
  violations,
});
const mapping = {
  beforePath: 'sql/old_name.sql',
  headPath: 'sql/new_name.sql',
  coordinates: [
    { beforeLine: 5, beforePosition: 3, headLine: 9, headPosition: 3 },
    { beforeLine: 7, beforePosition: 1, headLine: 11, headPosition: 1 },
  ],
};
const base = () => ({
  beforeToolVersion: SQLFLUFF_PINNED_VERSION,
  headToolVersion: SQLFLUFF_PINNED_VERSION,
  beforeReports: [report(mapping.beforePath, [{ code: 'LT01', line: 5, position: 3 }])],
  headReports: [
    report(mapping.headPath, [
      { code: 'LT01', line: 9, position: 3 },
      { code: 'LT01', line: 9, position: 3 },
      { code: 'CP01', line: 11, position: 1 },
    ]),
  ],
  fileMappings: [mapping],
  changedHeadLines: indexChangedLines([{ path: mapping.headPath, lines: [{ start: 9, end: 11 }] }]),
});

describe('SQLFluff violation regressions', () => {
  it('maps a moved file and shifted baseline coordinates, preserves duplicate multiplicity, and reports introduced rules on changed head lines', () => {
    const result = compareSqlfluffViolationRegressions(base());
    expect(result).toEqual({
      toolVersion: SQLFLUFF_PINNED_VERSION,
      evidenceCeiling: 'static_tool',
      files: [
        {
          path: mapping.headPath,
          status: 'available',
          newViolations: [
            {
              path: mapping.headPath,
              line: 9,
              position: 3,
              code: 'LT01',
              evidenceLevel: 'static_tool',
            },
            {
              path: mapping.headPath,
              line: 11,
              position: 1,
              code: 'CP01',
              evidenceLevel: 'static_tool',
            },
          ],
        },
      ],
    });
  });

  it('keeps failed file comparisons unavailable while returning unrelated valid results', () => {
    const input = base();
    const other = {
      beforePath: 'sql/other.sql',
      headPath: 'sql/other.sql',
      coordinates: [{ beforeLine: 2, beforePosition: 1, headLine: 2, headPosition: 1 }],
    };
    const result = compareSqlfluffViolationRegressions({
      ...input,
      beforeReports: [...input.beforeReports, report(other.beforePath, [])],
      headReports: [
        ...input.headReports,
        { path: other.headPath, status: 'failed', failure: 'templating' },
      ],
      fileMappings: [...input.fileMappings, other],
    });
    expect(result.files).toContainEqual({
      path: other.headPath,
      status: 'unavailable',
      reason: 'head_templating',
      newViolations: [],
    });
    expect(result.files.find((file) => file.path === mapping.headPath)?.status).toBe('available');
  });

  it('rejects a mismatched pin', () => {
    expect(() =>
      compareSqlfluffViolationRegressions({ ...base(), headToolVersion: '3.4.1' }),
    ).toThrow();
  });
});

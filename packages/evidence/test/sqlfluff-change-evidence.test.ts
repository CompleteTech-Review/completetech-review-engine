import { describe, expect, it } from 'vitest';
import { indexChangedLines } from '../src/changed-lines.js';
import {
  projectSqlfluffChangeEvidence,
  SQLFLUFF_PINNED_VERSION,
  type SqlfluffChangeInput,
} from '../src/sqlfluff-change-evidence.js';

const base = (): SqlfluffChangeInput => ({
  toolVersion: SQLFLUFF_PINNED_VERSION,
  reviewedFiles: ['migrations/001.sql', 'migrations/002.sql'],
  reports: [],
  changedLines: indexChangedLines([{ path: 'migrations/001.sql', lines: [{ start: 3, end: 5 }] }]),
});

describe('SQLFluff change evidence', () => {
  it('projects empty successful files with the pinned static tool ceiling', () => {
    const result = projectSqlfluffChangeEvidence({
      ...base(),
      reports: [
        { path: 'migrations/001.sql', status: 'succeeded', violations: [] },
        { path: 'migrations/002.sql', status: 'succeeded', violations: [] },
      ],
    });
    expect(result).toEqual({
      toolVersion: SQLFLUFF_PINNED_VERSION,
      evidenceCeiling: 'static_tool',
      files: [
        { path: 'migrations/001.sql', status: 'succeeded', diagnostics: [] },
        { path: 'migrations/002.sql', status: 'succeeded', diagnostics: [] },
      ],
    });
  });

  it('maps one-based positions and preserves distinct rules at one position', () => {
    const result = projectSqlfluffChangeEvidence({
      ...base(),
      reports: [
        {
          path: 'migrations/001.sql',
          status: 'succeeded',
          violations: [
            { code: 'LT01', line: 4, position: 7 },
            { code: 'CP01', line: 4, position: 7 },
            { code: 'LT01', line: 4, position: 7 },
            {
              code: 'LT02',
              line: 9,
              position: 1,
              description: 'private SQL',
              fix: 'private replacement',
            },
          ],
        },
        { path: 'migrations/002.sql', status: 'succeeded', violations: [] },
      ],
    });
    expect(result.files[0]?.diagnostics).toEqual([
      {
        path: 'migrations/001.sql',
        line: 4,
        position: 7,
        code: 'CP01',
        changeMatch: 'changed_line',
        evidenceLevel: 'static_tool',
      },
      {
        path: 'migrations/001.sql',
        line: 4,
        position: 7,
        code: 'LT01',
        changeMatch: 'changed_line',
        evidenceLevel: 'static_tool',
      },
      {
        path: 'migrations/001.sql',
        line: 9,
        position: 1,
        code: 'LT02',
        changeMatch: 'changed_file',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('keeps parsing and templating failures distinct from clean success', () => {
    const result = projectSqlfluffChangeEvidence({
      ...base(),
      reports: [
        { path: 'migrations/001.sql', status: 'failed', failure: 'parsing' },
        { path: 'migrations/002.sql', status: 'failed', failure: 'templating' },
      ],
    });
    expect(result.files).toEqual([
      { path: 'migrations/001.sql', status: 'failed', failure: 'parsing', diagnostics: [] },
      { path: 'migrations/002.sql', status: 'failed', failure: 'templating', diagnostics: [] },
    ]);
  });

  it('rejects unpinned versions, files outside inventory, malformed coordinates and duplicate reports', () => {
    const input = base();
    expect(() => projectSqlfluffChangeEvidence({ ...input, toolVersion: 'latest' })).toThrow();
    expect(() =>
      projectSqlfluffChangeEvidence({
        ...input,
        reports: [{ path: 'other.sql', status: 'succeeded', violations: [] }],
      }),
    ).toThrow();
    expect(() =>
      projectSqlfluffChangeEvidence({
        ...input,
        reports: [
          {
            path: 'migrations/001.sql',
            status: 'succeeded',
            violations: [{ code: 'LT01', line: 0, position: 2 }],
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      projectSqlfluffChangeEvidence({
        ...input,
        reports: [
          { path: 'migrations/001.sql', status: 'succeeded', violations: [] },
          { path: 'migrations/001.sql', status: 'succeeded', violations: [] },
        ],
      }),
    ).toThrow();
  });

  it('enforces report bounds and requires clean reviewed SQL paths', () => {
    const input = base();
    expect(() =>
      projectSqlfluffChangeEvidence({ ...input, reviewedFiles: ['../outside.sql'] }),
    ).toThrow();
    expect(() =>
      projectSqlfluffChangeEvidence({
        ...input,
        reports: [
          {
            path: 'migrations/001.sql',
            status: 'succeeded',
            violations: Array.from({ length: 20001 }, () => ({
              code: 'LT01',
              line: 1,
              position: 1,
            })),
          },
        ],
      }),
    ).toThrow();
  });
});

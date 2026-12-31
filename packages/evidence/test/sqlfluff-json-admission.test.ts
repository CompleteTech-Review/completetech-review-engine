import { describe, expect, it } from 'vitest';
import { indexChangedLines } from '../src/changed-lines.js';
import {
  mapSqlfluffJsonAdmission,
  type SqlfluffJsonAdmissionInput,
} from '../src/sqlfluff-json-admission.js';
import { SQLFLUFF_PINNED_VERSION } from '../src/sqlfluff-change-evidence.js';

const base = (): SqlfluffJsonAdmissionInput => ({
  toolVersion: SQLFLUFF_PINNED_VERSION,
  reviewedFiles: ['migrations/a.sql', 'migrations/b.sql', 'migrations/c.sql'],
  lintFiles: [],
  changedLines: indexChangedLines([
    { path: 'migrations/a.sql', lines: [{ start: 4, end: 4 }] },
    {
      path: 'migrations/b.sql',
      lines: [
        { start: 6, end: 6 },
        { start: 7, end: 7 },
      ],
    },
  ]),
});

describe('SQLFluff JSON admission', () => {
  it('maps clean decoded files to successful empty reports', () => {
    const result = mapSqlfluffJsonAdmission({
      ...base(),
      lintFiles: [
        { filepath: 'migrations/a.sql', violations: [] },
        { filepath: 'migrations/b.sql', violations: [] },
        { filepath: 'migrations/c.sql', violations: [] },
      ],
    });
    expect(
      result.files.map(({ path, status, diagnostics }) => [path, status, diagnostics]),
    ).toEqual([
      ['migrations/a.sql', 'succeeded', []],
      ['migrations/b.sql', 'succeeded', []],
      ['migrations/c.sql', 'succeeded', []],
    ]);
  });

  it('maps violations, uses start coordinates, and drops descriptions and fixes', () => {
    const result = mapSqlfluffJsonAdmission({
      ...base(),
      lintFiles: [
        {
          filepath: 'migrations/a.sql',
          violations: [
            {
              code: 'LT01',
              start_line_no: 4,
              start_line_pos: 2,
              description: 'secret SQL description',
              fixes: [{ edit: 'secret suggested SQL' }],
            } as SqlfluffJsonAdmissionInput['lintFiles'][number]['violations'][number],
            { code: 'LT02', start_line_no: 5, start_line_pos: 1 },
          ],
        },
        {
          filepath: 'migrations/b.sql',
          violations: [{ code: 'LT03', start_line_no: 7, start_line_pos: 1 }],
        },
        { filepath: 'migrations/c.sql', violations: [] },
      ],
    });
    expect(
      result.files[0]?.diagnostics.map(({ line, position, changeMatch }) => [
        line,
        position,
        changeMatch,
      ]),
    ).toEqual([
      [4, 2, 'changed_line'],
      [5, 1, 'changed_file'],
    ]);
    expect(result.files[1]?.diagnostics[0]?.changeMatch).toBe('changed_line');
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('keeps parsing and templating failures from looking clean', () => {
    const result = mapSqlfluffJsonAdmission({
      ...base(),
      lintFiles: [
        {
          filepath: 'migrations/a.sql',
          violations: [{ code: 'PRS', start_line_no: 1, start_line_pos: 1 }],
        },
        {
          filepath: 'migrations/b.sql',
          violations: [{ code: 'TMP', start_line_no: 1, start_line_pos: 1 }],
        },
        { filepath: 'migrations/c.sql', violations: [] },
      ],
    });
    expect(result.files.map(({ status, failure }) => [status, failure])).toEqual([
      ['failed', 'parsing'],
      ['failed', 'templating'],
      ['succeeded', undefined],
    ]);
  });

  it('rejects invalid positions, omitted files, duplicate paths and incompatible versions', () => {
    const input = base();
    const complete = [
      { filepath: 'migrations/a.sql', violations: [] },
      { filepath: 'migrations/b.sql', violations: [] },
      { filepath: 'migrations/c.sql', violations: [] },
    ];
    expect(() => mapSqlfluffJsonAdmission({ ...input, toolVersion: 'latest' })).toThrow();
    expect(() => mapSqlfluffJsonAdmission({ ...input, lintFiles: complete.slice(0, 2) })).toThrow();
    expect(() =>
      mapSqlfluffJsonAdmission({
        ...input,
        lintFiles: [complete[0]!, complete[0]!, complete[2]!],
      }),
    ).toThrow();
    expect(() =>
      mapSqlfluffJsonAdmission({
        ...input,
        lintFiles: [
          {
            filepath: 'migrations/a.sql',
            violations: [{ code: 'LT01', start_line_no: 0, start_line_pos: 1 }],
          },
          complete[1]!,
          complete[2]!,
        ],
      }),
    ).toThrow();
  });

  it('bounds violations before mapping and rejects conflicting file failure codes', () => {
    const input = base();
    expect(() =>
      mapSqlfluffJsonAdmission({
        ...input,
        lintFiles: [
          {
            filepath: 'migrations/a.sql',
            violations: Array.from({ length: 20001 }, () => ({
              code: 'LT01',
              start_line_no: 1,
              start_line_pos: 1,
            })),
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      mapSqlfluffJsonAdmission({
        ...input,
        lintFiles: [
          {
            filepath: 'migrations/a.sql',
            violations: [
              { code: 'PRS', start_line_no: 1, start_line_pos: 1 },
              { code: 'TMP', start_line_no: 1, start_line_pos: 1 },
            ],
          },
          { filepath: 'migrations/b.sql', violations: [] },
          { filepath: 'migrations/c.sql', violations: [] },
        ],
      }),
    ).toThrow();
  });
});

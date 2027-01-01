import { describe, expect, it } from 'vitest';
import { indexChangedLines } from '../src/changed-lines.js';
import { mapSqlfluffJsonAdmission } from '../src/sqlfluff-json-admission.js';
import {
  mapSqlfluffSplitFileAdmission,
  type SqlfluffSplitFileAdmissionInput,
} from '../src/sqlfluff-split-file-admission.js';
import { SQLFLUFF_PINNED_VERSION } from '../src/sqlfluff-change-evidence.js';

const base = (): SqlfluffSplitFileAdmissionInput => ({
  toolVersion: SQLFLUFF_PINNED_VERSION,
  revision: 'a'.repeat(40),
  reviewedFiles: ['migrations/a.sql', 'migrations/b.sql', 'migrations/c.sql'],
  batches: [
    {
      id: 'first',
      revision: 'a'.repeat(40),
      status: 'available',
      files: ['migrations/a.sql', 'migrations/b.sql'],
      lintFiles: [
        { filepath: 'migrations/a.sql', violations: [] },
        {
          filepath: 'migrations/b.sql',
          violations: [{ code: 'LT01', start_line_no: 7, start_line_pos: 2 }],
        },
      ],
    },
    {
      id: 'second',
      revision: 'a'.repeat(40),
      status: 'available',
      files: ['migrations/c.sql'],
      lintFiles: [{ filepath: 'migrations/c.sql', violations: [] }],
    },
  ],
  changedLines: indexChangedLines([{ path: 'migrations/b.sql', lines: [{ start: 7, end: 7 }] }]),
});

describe('SQLFluff split file admission', () => {
  it('matches a complete single invocation and preserves static_tool attribution at a batch boundary', () => {
    const input = base();
    const result = mapSqlfluffSplitFileAdmission(input);
    const single = mapSqlfluffJsonAdmission({
      toolVersion: input.toolVersion,
      reviewedFiles: input.reviewedFiles,
      lintFiles: input.batches.flatMap((batch) => batch.lintFiles),
      changedLines: input.changedLines,
    });
    expect(result).toEqual(single);
    expect(result.files[1]?.diagnostics[0]).toMatchObject({
      path: 'migrations/b.sql',
      line: 7,
      changeMatch: 'changed_line',
      evidenceLevel: 'static_tool',
    });
  });

  it('distinguishes a clean file from an unavailable batch', () => {
    const input = base();
    const withUnavailableBatch: SqlfluffSplitFileAdmissionInput = {
      ...input,
      batches: [
        input.batches[0]!,
        {
          id: 'second',
          revision: input.revision,
          status: 'unavailable',
          files: ['migrations/c.sql'],
          lintFiles: [],
        },
      ],
    };
    expect(mapSqlfluffSplitFileAdmission(withUnavailableBatch).files).toContainEqual({
      path: 'migrations/c.sql',
      status: 'unavailable',
      reason: 'batch_unavailable',
      diagnostics: [],
    });
    expect(mapSqlfluffSplitFileAdmission(withUnavailableBatch).files[0]).toMatchObject({
      path: 'migrations/a.sql',
      status: 'succeeded',
      diagnostics: [],
    });
  });

  it('rejects duplicate receipts, overlapping or incomplete assignments, and cross-revision batches', () => {
    const input = base();
    expect(() =>
      mapSqlfluffSplitFileAdmission({
        ...input,
        batches: [
          {
            ...input.batches[0]!,
            files: ['migrations/a.sql'],
            lintFiles: [input.batches[0]!.lintFiles[0]!],
          },
          input.batches[1]!,
        ],
      }),
    ).toThrow();
    expect(() =>
      mapSqlfluffSplitFileAdmission({
        ...input,
        batches: [
          input.batches[0]!,
          { ...input.batches[1]!, files: ['migrations/b.sql', 'migrations/c.sql'] },
        ],
      }),
    ).toThrow();
    expect(() =>
      mapSqlfluffSplitFileAdmission({
        ...input,
        batches: [input.batches[0]!, { ...input.batches[1]!, revision: 'b'.repeat(40) }],
      }),
    ).toThrow();
    expect(() =>
      mapSqlfluffSplitFileAdmission({
        ...input,
        batches: [
          {
            ...input.batches[0]!,
            lintFiles: [...input.batches[0]!.lintFiles, input.batches[0]!.lintFiles[0]!],
          },
          input.batches[1]!,
        ],
      }),
    ).toThrow();
  });

  it('rejects mismatched pin and aggregate violation overflow before mapping', () => {
    const input = base();
    expect(() => mapSqlfluffSplitFileAdmission({ ...input, toolVersion: 'latest' })).toThrow();
    expect(() =>
      mapSqlfluffSplitFileAdmission({
        ...input,
        batches: input.batches.map((batch, index) => ({
          ...batch,
          lintFiles: batch.files.map((filepath) => ({
            filepath,
            violations:
              index === 0 && filepath === 'migrations/a.sql'
                ? Array.from({ length: 20001 }, () => ({
                    code: 'LT01',
                    start_line_no: 1,
                    start_line_pos: 1,
                  }))
                : [],
          })),
        })),
      }),
    ).toThrow();
  });
});

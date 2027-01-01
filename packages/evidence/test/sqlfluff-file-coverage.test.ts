import { describe, expect, it } from 'vitest';
import { indexChangedLines } from '../src/changed-lines.js';
import {
  compareSqlfluffFileCoverage,
  type SqlfluffFileCoverageInput,
} from '../src/sqlfluff-file-coverage.js';
import { SQLFLUFF_PINNED_VERSION } from '../src/sqlfluff-change-evidence.js';

const reportInput = (
  reviewedFiles: string[],
  reports: SqlfluffFileCoverageInput['reports'],
): SqlfluffFileCoverageInput => ({
  toolVersion: SQLFLUFF_PINNED_VERSION,
  reviewedFiles,
  reports,
  changedLines: indexChangedLines([]),
});

const success = (path: string, code = 'LT01') => ({
  path,
  status: 'succeeded' as const,
  violations: [{ code, line: 2, position: 3 }],
});

describe('SQLFluff file coverage comparison', () => {
  it('pairs a renamed migration with stable rule coverage', () => {
    const result = compareSqlfluffFileCoverage({
      before: reportInput(['migrations/old.sql'], [success('migrations/old.sql')]),
      after: reportInput(['migrations/new.sql'], [success('migrations/new.sql')]),
      correspondence: [{ beforePath: 'migrations/old.sql', afterPath: 'migrations/new.sql' }],
    });
    expect(result.files).toEqual([
      {
        beforePath: 'migrations/old.sql',
        afterPath: 'migrations/new.sql',
        outcome: 'stable',
        comparable: true,
        addedViolations: [],
        removedViolations: [],
      },
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('reports a parsing failure next to a valid sibling without marking it clean', () => {
    const result = compareSqlfluffFileCoverage({
      before: reportInput(['a.sql', 'b.sql'], [success('a.sql'), success('b.sql')]),
      after: reportInput(
        ['a.sql', 'b.sql'],
        [{ path: 'a.sql', status: 'failed', failure: 'parsing' }, success('b.sql')],
      ),
      correspondence: [
        { beforePath: 'a.sql', afterPath: 'a.sql' },
        { beforePath: 'b.sql', afterPath: 'b.sql' },
      ],
    });
    expect(result.files.map(({ outcome, comparable }) => [outcome, comparable])).toEqual([
      ['new_parsing_failure', false],
      ['stable', true],
    ]);
  });

  it('reports individual rule changes separately from a new templating failure', () => {
    const result = compareSqlfluffFileCoverage({
      before: reportInput(
        ['rules.sql', 'template.sql'],
        [success('rules.sql'), success('template.sql')],
      ),
      after: reportInput(
        ['rules.sql', 'template.sql'],
        [
          success('rules.sql', 'CP01'),
          { path: 'template.sql', status: 'failed', failure: 'templating' },
        ],
      ),
      correspondence: [
        { beforePath: 'rules.sql', afterPath: 'rules.sql' },
        { beforePath: 'template.sql', afterPath: 'template.sql' },
      ],
    });
    expect(result.files[0]).toMatchObject({
      outcome: 'violations_changed',
      comparable: true,
      addedViolations: [{ code: 'CP01', line: 2, position: 3 }],
      removedViolations: [{ code: 'LT01', line: 2, position: 3 }],
    });
    expect(result.files[1]).toMatchObject({
      outcome: 'new_templating_failure',
      comparable: false,
      afterFailure: 'templating',
      addedViolations: [],
      removedViolations: [],
    });
  });

  it('distinguishes failure cause changes and recovery', () => {
    const result = compareSqlfluffFileCoverage({
      before: reportInput(
        ['parse.sql', 'recover.sql'],
        [
          { path: 'parse.sql', status: 'failed', failure: 'parsing' },
          { path: 'recover.sql', status: 'failed', failure: 'templating' },
        ],
      ),
      after: reportInput(
        ['parse.sql', 'recover.sql'],
        [{ path: 'parse.sql', status: 'failed', failure: 'templating' }, success('recover.sql')],
      ),
      correspondence: [
        { beforePath: 'parse.sql', afterPath: 'parse.sql' },
        { beforePath: 'recover.sql', afterPath: 'recover.sql' },
      ],
    });
    expect(result.files.map(({ outcome, comparable }) => [outcome, comparable])).toEqual([
      ['failure_cause_changed', false],
      ['recovered', false],
    ]);
  });

  it('surfaces unpaired additions and rejects incomplete report inventories and version mismatch', () => {
    const before = reportInput(['old.sql'], [success('old.sql')]);
    const after = reportInput(['old.sql', 'added.sql'], [success('old.sql'), success('added.sql')]);
    const result = compareSqlfluffFileCoverage({
      before,
      after,
      correspondence: [{ beforePath: 'old.sql', afterPath: 'old.sql' }],
    });
    expect(result.unpairedAfter).toEqual([{ path: 'added.sql', status: 'succeeded' }]);
    expect(() =>
      compareSqlfluffFileCoverage({
        before: { ...before, reports: [] },
        after,
        correspondence: [{ beforePath: 'old.sql', afterPath: 'old.sql' }],
      }),
    ).toThrow('incomplete report inventory');
    expect(() =>
      compareSqlfluffFileCoverage({
        before,
        after: { ...after, toolVersion: '3.4.1' },
        correspondence: [{ beforePath: 'old.sql', afterPath: 'old.sql' }],
      }),
    ).toThrow('untrusted SQLFluff version');
  });
});

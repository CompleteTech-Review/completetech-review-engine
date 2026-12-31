import { describe, expect, it } from 'vitest';
import { projectCloneReportFileCoverage } from '../src/clone-report-file-coverage.js';

const root = '/workspace/repo';
const inventory = (files: string[], overrides: Record<string, unknown> = {}) => ({
  executionId: 'run-17',
  repositoryRoot: root,
  revision: 'head-abc',
  files,
  ...overrides,
});
const changed = (...paths: string[]) => paths.map((path) => ({ path, lines: [] }));
const pair = (first: string, second: string) => ({
  first: { path: first, start: 1, end: 4 },
  second: { path: second, start: 8, end: 12 },
});
const project = (overrides: Record<string, unknown> = {}) =>
  projectCloneReportFileCoverage({
    executionId: 'run-17',
    repositoryRoot: root,
    reviewedRevision: 'head-abc',
    changedFiles: changed('src/changed.ts', 'src/quiet.ts'),
    pairs: [],
    inventory: inventory(['src/changed.ts', 'src/quiet.ts', 'src/unchanged.ts']),
    ...overrides,
  } as Parameters<typeof projectCloneReportFileCoverage>[0]);

describe('clone report file coverage', () => {
  it('treats an empty report with a complete inventory as measured zero clones', () => {
    expect(project()).toEqual({
      status: 'complete',
      filesWithClones: [],
      filesWithoutClones: ['src/changed.ts', 'src/quiet.ts'],
      omittedFiles: [],
      pairs: [],
    });
  });

  it('marks a missing inventory incomplete instead of inferring coverage from pairs', () => {
    expect(
      project({ inventory: undefined, pairs: [pair('src/changed.ts', 'src/quiet.ts')] }),
    ).toEqual({
      status: 'incomplete',
      filesWithClones: null,
      filesWithoutClones: null,
      omittedFiles: null,
      pairs: null,
    });
  });

  it('reports omitted changed files and retains pairs crossing changed and unchanged files', () => {
    expect(
      project({
        changedFiles: changed('src/changed.ts', 'src/quiet.ts', 'src/omitted.ts'),
        pairs: [pair('/workspace/repo/src/changed.ts', './src/unchanged.ts')],
      }),
    ).toEqual({
      status: 'complete',
      filesWithClones: ['src/changed.ts'],
      filesWithoutClones: ['src/quiet.ts'],
      omittedFiles: ['src/omitted.ts'],
      pairs: [pair('src/changed.ts', 'src/unchanged.ts')],
    });
  });

  it('rejects conflicting normalized inventory paths and pair endpoints outside the scan', () => {
    expect(() => project({ inventory: inventory(['src/a.ts', './src/a.ts']) })).toThrow(
      'Evidence normalization invalid_input',
    );
    expect(() => project({ pairs: [pair('src/changed.ts', 'src/not-scanned.ts')] })).toThrow(
      'Evidence normalization invalid_input',
    );
  });

  it('rejects a different checkout root and a mismatched reviewed revision', () => {
    expect(() =>
      project({ inventory: inventory(['src/changed.ts'], { repositoryRoot: '/other/repo' }) }),
    ).toThrow('Evidence normalization invalid_provenance');
    expect(() =>
      project({ inventory: inventory(['src/changed.ts'], { revision: 'old-head' }) }),
    ).toThrow('Evidence normalization invalid_provenance');
  });

  it('deduplicates reversed pairs after path normalization', () => {
    expect(
      project({
        pairs: [
          pair('src/changed.ts', 'src/unchanged.ts'),
          {
            first: { path: '/workspace/repo/src/unchanged.ts', start: 8, end: 12 },
            second: { path: '/workspace/repo/src/changed.ts', start: 1, end: 4 },
          },
        ],
      }).pairs,
    ).toHaveLength(1);
  });
});

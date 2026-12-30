import { describe, expect, it } from 'vitest';
import { projectDocLintCoverage } from '../src/doc-lint-coverage.js';

const base = {
  admittedFiles: ['docs/a.md', 'docs/b.md'],
  changedFiles: [
    { path: 'docs/a.md', lines: [{ start: 5, end: 5 }] },
    { path: 'docs/b.md', lines: [{ start: 2, end: 2 }] },
  ],
  valeExecution: { status: 'completed' as const, tool: 'vale' as const, toolVersion: '3.9.5' },
  valeFiles: [
    { path: 'docs/a.md', status: 'reviewed' as const },
    { path: 'docs/b.md', status: 'skipped' as const },
  ],
  valeObservations: [],
  markdownlintProvenance: { toolName: 'markdownlint', toolVersion: '0.35.0', tier: 0 as const },
  markdownlintOrigin: 'executed' as const,
  markdownlintFiles: ['docs/a.md', 'docs/b.md'],
  markdownlintDiagnostics: [],
};

describe('combined document lint coverage', () => {
  it('reports explicitly shared reviews, skipped Vale files, and preserves distinct versions', () => {
    const result = projectDocLintCoverage(base);
    expect(result.toolVersions).toEqual({ vale: '3.9.5', markdownlint: '0.35.0' });
    expect(
      result.documents.map(({ path, explicitlyReviewedByBoth, coverage, vale }) => [
        path,
        explicitlyReviewedByBoth,
        coverage,
        vale,
      ]),
    ).toEqual([
      ['docs/a.md', true, 'complete', 'reviewed'],
      ['docs/b.md', false, 'partial', 'skipped'],
    ]);
  });

  it('marks missing markdownlint inventory as unavailable', () => {
    const { markdownlintFiles: _files, ...withoutFiles } = base;
    const result = projectDocLintCoverage(withoutFiles);
    expect(result.documents[0]).toMatchObject({
      markdownlint: 'unavailable',
      coverage: 'partial',
      explicitlyReviewedByBoth: false,
    });
  });

  it('matches a multiline diagnostic when any covered line changed', () => {
    const result = projectDocLintCoverage({
      ...base,
      valeFiles: [
        { path: 'docs/a.md', status: 'reviewed' },
        { path: 'docs/b.md', status: 'reviewed' },
      ],
      markdownlintDiagnostics: [{ path: 'docs/a.md', ruleId: 'MD013', startLine: 3, endLine: 6 }],
    });
    expect(result.documents[0]).toMatchObject({
      markdownlintFindings: [{ ruleId: 'MD013', startLine: 3, endLine: 6 }],
    });
  });

  it('lists mismatched report paths and excludes them from admitted coverage', () => {
    const result = projectDocLintCoverage({
      ...base,
      valeFiles: [...base.valeFiles, { path: 'other/out.md', status: 'reviewed' }],
      markdownlintFiles: [...base.markdownlintFiles, 'other/out.md'],
    });
    expect(result.mismatchedPaths).toEqual(['other/out.md']);
    expect(result.documents).toHaveLength(2);
  });

  it('retains markdownlint evidence when Vale execution fails', () => {
    const result = projectDocLintCoverage({
      ...base,
      valeExecution: { ...base.valeExecution, status: 'failed' },
      markdownlintDiagnostics: [{ path: 'docs/a.md', ruleId: 'MD022', startLine: 5 }],
    });
    expect(result.documents[0]).toMatchObject({
      explicitlyReviewedByBoth: false,
      markdownlintFindings: [{ ruleId: 'MD022' }],
    });
  });

  it('reports a complete clean report without inferring execution from an empty diagnostics list', () => {
    const result = projectDocLintCoverage(base);
    expect(result.documents[0]).toMatchObject({
      explicitlyReviewedByBoth: true,
      valeFindings: [],
      markdownlintFindings: [],
    });
    expect(result.documents[1]?.explicitlyReviewedByBoth).toBe(false);
  });
});

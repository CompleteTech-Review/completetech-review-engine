import { describe, expect, it } from 'vitest';
import {
  MARKDOWN_LINT_MAX_DIAGNOSTICS,
  MARKDOWN_LINT_MAX_FILES,
  normalizeMarkdownLintEvidence,
  type MarkdownLintDiagnosticInput,
} from '../src/markdown-lint-evidence.js';

const provenance = { toolName: 'markdownlint', toolVersion: '0.35.0', tier: 0 as const };

describe('markdownlint Tier 0 evidence', () => {
  it('correlates nested documents and keeps identical filenames distinct', () => {
    const result = normalizeMarkdownLintEvidence({
      provenance,
      origin: 'executed',
      reviewedFiles: ['docs/guide/README.md', 'packages/app/README.md', 'docs/notes.markdown'],
      changedFiles: [
        { path: 'docs/guide/README.md', lines: [{ start: 10, end: 12 }] },
        { path: 'packages/app/README.md', lines: [{ start: 10, end: 10 }] },
      ],
      diagnostics: [
        { path: 'docs/guide/README.md', ruleId: 'MD001', startLine: 11 },
        { path: './packages/app/README.md', ruleId: 'MD001', startLine: 10 },
        { path: 'docs/notes.markdown', ruleId: 'MD013', startLine: 4 },
      ],
    });

    expect(result).toMatchObject({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      tool: { name: 'markdownlint', version: '0.35.0' },
      coverage: 'complete',
      status: 'findings',
      reviewedFileCount: 3,
      reviewedFiles: ['docs/guide/README.md', 'docs/notes.markdown', 'packages/app/README.md'],
    });
    expect(result.diagnostics).toEqual([
      {
        path: 'docs/guide/README.md',
        ruleId: 'MD001',
        startLine: 11,
        endLine: 11,
        column: null,
        change: 'changed_line',
      },
      {
        path: 'docs/notes.markdown',
        ruleId: 'MD013',
        startLine: 4,
        endLine: 4,
        column: null,
        change: 'unchanged_file',
      },
      {
        path: 'packages/app/README.md',
        ruleId: 'MD001',
        startLine: 10,
        endLine: 10,
        column: null,
        change: 'changed_line',
      },
    ]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.diagnostics)).toBe(true);
    expect(Object.isFrozen(result.diagnostics[0])).toBe(true);
  });

  it('classifies a changed line outside a warning as changed_file and overlapping multi-line warnings as changed_line', () => {
    const result = normalizeMarkdownLintEvidence({
      provenance,
      origin: 'executed',
      reviewedFiles: ['docs/guide.md'],
      changedFiles: [{ path: 'docs/guide.md', lines: [{ start: 20, end: 25 }] }],
      diagnostics: [
        { path: 'docs/guide.md', ruleId: 'MD013', startLine: 10, endLine: 12 },
        { path: 'docs/guide.md', ruleId: 'MD031', startLine: 19, endLine: 21 },
      ],
    });

    expect(result.diagnostics.map(({ ruleId, change }) => [ruleId, change])).toEqual([
      ['MD013', 'changed_file'],
      ['MD031', 'changed_line'],
    ]);
  });

  it('keeps separate rules on the same line and collapses repeated observations', () => {
    const result = normalizeMarkdownLintEvidence({
      provenance,
      origin: 'executed',
      reviewedFiles: ['README.md'],
      changedFiles: [{ path: 'README.md', lines: [{ start: 3, end: 3 }] }],
      diagnostics: [
        { path: 'README.md', ruleId: 'MD022', startLine: 3, column: 1 },
        { path: 'README.md', ruleId: 'MD022', startLine: 3, endLine: 3, column: 1 },
        { path: 'README.md', ruleId: 'MD026', startLine: 3, column: 1 },
        { path: 'README.md', ruleId: 'MD022', startLine: 3, column: 5 },
      ],
    });

    expect(result.diagnostics).toEqual([
      {
        path: 'README.md',
        ruleId: 'MD022',
        startLine: 3,
        endLine: 3,
        column: 1,
        change: 'changed_line',
      },
      {
        path: 'README.md',
        ruleId: 'MD026',
        startLine: 3,
        endLine: 3,
        column: 1,
        change: 'changed_line',
      },
      {
        path: 'README.md',
        ruleId: 'MD022',
        startLine: 3,
        endLine: 3,
        column: 5,
        change: 'changed_line',
      },
    ]);
  });

  it('produces deterministic output across reordered reports and inventories', () => {
    const diagnostics: MarkdownLintDiagnosticInput[] = [
      { path: 'docs/b.md', ruleId: 'MD013', startLine: 5 },
      { path: 'docs/a.md', ruleId: 'MD022', startLine: 2, column: 4 },
      { path: 'docs/a.md', ruleId: 'MD001', startLine: 2, column: 4 },
      { path: 'docs/a.md', ruleId: 'MD001', startLine: 2, endLine: 2, column: 4 },
    ];
    const first = normalizeMarkdownLintEvidence({
      provenance,
      origin: 'executed',
      reviewedFiles: ['docs/b.md', 'docs/a.md'],
      changedFiles: [{ path: 'docs/a.md', lines: [{ start: 2, end: 2 }] }],
      diagnostics,
    });
    const second = normalizeMarkdownLintEvidence({
      provenance,
      origin: 'executed',
      reviewedFiles: ['docs/a.md', 'docs/b.md'],
      changedFiles: [{ path: 'docs/a.md', lines: [{ start: 2, end: 2 }] }],
      diagnostics: [...diagnostics].reverse(),
    });

    expect(first).toEqual(second);
  });

  it('does not copy excerpts, message text, or suggested fixes', () => {
    const diagnostic = {
      path: 'README.md',
      ruleId: 'MD013',
      startLine: 8,
      excerpt: 'sensitive-excerpt-text',
      message: 'Line length exceeded',
      fixInfo: { insertText: 'suggested-fix-text' },
      suggestedFix: 'wrap line',
    };
    const before = structuredClone(diagnostic);
    const result = normalizeMarkdownLintEvidence({
      provenance,
      origin: 'executed',
      reviewedFiles: ['README.md'],
      changedFiles: [],
      diagnostics: [diagnostic],
    });
    const serialized = JSON.stringify(result);

    expect(diagnostic).toEqual(before);
    expect(serialized).not.toContain('sensitive-excerpt-text');
    expect(serialized).not.toContain('Line length exceeded');
    expect(serialized).not.toContain('suggested-fix-text');
    expect(serialized).not.toContain('wrap line');
  });

  it('distinguishes unavailable coverage from a complete clean report', () => {
    const clean = normalizeMarkdownLintEvidence({
      provenance,
      origin: 'executed',
      reviewedFiles: ['README.md'],
      changedFiles: [],
      diagnostics: [],
    });
    const unavailableNoFiles = normalizeMarkdownLintEvidence({
      provenance,
      origin: 'executed',
      changedFiles: [],
      diagnostics: [],
    });
    const unavailableNoDiagnostics = normalizeMarkdownLintEvidence({
      provenance,
      origin: 'executed',
      reviewedFiles: ['README.md'],
      changedFiles: [],
    });
    const unavailableExplicit = normalizeMarkdownLintEvidence({
      provenance,
      origin: 'executed',
      reviewedFiles: ['README.md'],
      changedFiles: [],
      diagnostics: [{ path: 'README.md', ruleId: 'MD001', startLine: 1 }],
      coverage: 'unavailable',
    });

    expect(clean).toMatchObject({
      evidenceLevel: 'static_tool',
      coverage: 'complete',
      status: 'clean',
      reviewedFileCount: 1,
      diagnostics: [],
    });
    for (const item of [unavailableNoFiles, unavailableNoDiagnostics, unavailableExplicit]) {
      expect(item).toMatchObject({
        evidenceLevel: 'static_tool',
        coverage: 'unavailable',
        status: 'unavailable',
        reviewedFileCount: null,
        reviewedFiles: [],
        diagnostics: [],
      });
    }
  });

  it('rejects missing or non-executed Tier 0 provenance', () => {
    for (const bad of [
      { ...provenance, toolName: 'vale' },
      { ...provenance, tier: 1 as const },
      { ...provenance, toolVersion: '' },
      { ...provenance, toolVersion: ' 0.35.0 ' },
      undefined,
    ]) {
      expect(() =>
        normalizeMarkdownLintEvidence({
          provenance: bad as never,
          origin: 'executed',
          reviewedFiles: ['README.md'],
          changedFiles: [],
          diagnostics: [],
        }),
      ).toThrow('invalid_provenance');
    }

    for (const origin of ['caller_claimed', 'model_inferred', undefined]) {
      expect(() =>
        normalizeMarkdownLintEvidence({
          provenance,
          origin: origin as never,
          reviewedFiles: ['README.md'],
          changedFiles: [],
          diagnostics: [],
        }),
      ).toThrow('invalid_provenance');
    }
  });

  it('rejects invalid ranges, out-of-scope paths, duplicate inventory and oversized inputs', () => {
    const base = {
      provenance,
      origin: 'executed' as const,
      reviewedFiles: ['docs/guide.md'],
      changedFiles: [],
    };
    const invalidCases = [
      { ...base, diagnostics: [{ path: 'docs/guide.md', ruleId: 'MD001', startLine: 0 }] },
      {
        ...base,
        diagnostics: [{ path: 'docs/guide.md', ruleId: 'MD001', startLine: 5, endLine: 4 }],
      },
      { ...base, diagnostics: [{ path: 'docs/guide.md', ruleId: 'MD001', startLine: 1.5 }] },
      {
        ...base,
        diagnostics: [{ path: 'docs/guide.md', ruleId: 'MD001', startLine: 2, column: 0 }],
      },
      { ...base, diagnostics: [{ path: 'docs/unlisted.md', ruleId: 'MD001', startLine: 1 }] },
      { ...base, diagnostics: [{ path: '../secret.md', ruleId: 'MD001', startLine: 1 }] },
      { ...base, diagnostics: [{ path: 'docs/guide.md', ruleId: 'MD 001', startLine: 1 }] },
      { ...base, reviewedFiles: ['docs/guide.md', 'docs/guide.md'], diagnostics: [] },
      { ...base, reviewedFiles: ['src/app.ts'], diagnostics: [] },
      { ...base, reviewedFiles: ['./docs/guide.md'], diagnostics: [] },
      { ...base, coverage: 'complete' as const, reviewedFiles: undefined, diagnostics: [] },
      { ...base, coverage: 'complete' as const, diagnostics: undefined },
      {
        ...base,
        changedFiles: [{ path: 'docs/guide.md', lines: [{ start: 5, end: 2 }] }],
        diagnostics: [],
      },
    ];

    for (const bad of invalidCases) {
      expect(() => normalizeMarkdownLintEvidence(bad as never)).toThrow(/Evidence normalization/);
    }

    expect(() =>
      normalizeMarkdownLintEvidence({
        ...base,
        reviewedFiles: Array.from(
          { length: MARKDOWN_LINT_MAX_FILES + 1 },
          (_, i) => `docs/f${i}.md`,
        ),
        diagnostics: [],
      }),
    ).toThrow('size_limit');

    expect(() =>
      normalizeMarkdownLintEvidence({
        ...base,
        diagnostics: Array.from({ length: MARKDOWN_LINT_MAX_DIAGNOSTICS + 1 }, (_, i) => ({
          path: 'docs/guide.md',
          ruleId: 'MD001',
          startLine: i + 1,
        })),
      }),
    ).toThrow('size_limit');
  });
});

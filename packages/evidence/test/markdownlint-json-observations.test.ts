import { describe, expect, it } from 'vitest';
import { normalizeMarkdownlintJsonObservations } from '../src/markdownlint-json-observations.js';
import { MARKDOWN_LINT_MAX_DIAGNOSTICS } from '../src/markdown-lint-evidence.js';

const provenance = { toolName: 'markdownlint', toolVersion: '0.35.0', tier: 0 as const };
const root = '/work/project';
const base = {
  provenance,
  origin: 'executed' as const,
  reviewedFiles: ['README.md', 'docs/guide.md'],
  changedFiles: [{ path: 'README.md', lines: [{ start: 4, end: 4 }] }],
  checkoutRoot: root,
};

describe('markdownlint decoded JSON observations', () => {
  it('maps canonical rule IDs across aliases and resolves relative and checkout paths', () => {
    const result = normalizeMarkdownlintJsonObservations({
      ...base,
      results: {
        'README.md': [
          { lineNumber: 4, ruleNames: ['MD013', 'line-length'], errorRange: [3, 8] },
          { lineNumber: 6, ruleNames: ['no-trailing-spaces', 'MD009'] },
        ],
        [`${root}/docs/guide.md`]: [],
      },
    });

    expect(result).toMatchObject({ coverage: 'complete', status: 'findings' });
    expect(
      result.diagnostics.map(({ path, ruleId, startLine, column }) => [
        path,
        ruleId,
        startLine,
        column,
      ]),
    ).toEqual([
      ['README.md', 'MD013', 4, 3],
      ['README.md', 'MD009', 6, null],
    ]);
  });

  it('treats explicit empty file results as clean and omitted files as unavailable', () => {
    const clean = normalizeMarkdownlintJsonObservations({
      ...base,
      results: { 'README.md': [], 'docs/guide.md': [] },
    });
    const partial = normalizeMarkdownlintJsonObservations({
      ...base,
      results: { 'README.md': [] },
    });
    const missing = normalizeMarkdownlintJsonObservations(base);

    expect(clean).toMatchObject({ coverage: 'complete', status: 'clean', reviewedFileCount: 2 });
    expect(partial).toMatchObject({ coverage: 'unavailable', status: 'unavailable' });
    expect(missing).toMatchObject({ coverage: 'unavailable', status: 'unavailable' });
  });

  it('rejects paths outside inventory and malformed or ambiguous rule and range data', () => {
    const results = [
      { 'outside.md': [] },
      { 'README.md': [{ lineNumber: 1, ruleNames: ['line-length'] }] },
      { 'README.md': [{ lineNumber: 1, ruleNames: ['MD013', 'MD999'] }] },
      { 'README.md': [{ lineNumber: 1, ruleNames: ['MD013'], errorRange: [0, 4] }] },
      { 'README.md': [{ lineNumber: 1, ruleNames: ['MD013'], errorRange: [1, 0] }] },
    ];
    for (const value of results) {
      expect(() =>
        normalizeMarkdownlintJsonObservations({ ...base, results: value as never }),
      ).toThrow();
    }
    expect(() =>
      normalizeMarkdownlintJsonObservations({
        ...base,
        results: { '/elsewhere/README.md': [] },
      }),
    ).toThrow();
  });

  it('rejects excessive diagnostics and caller-claimed output', () => {
    const tooMany = Array.from({ length: MARKDOWN_LINT_MAX_DIAGNOSTICS + 1 }, () => ({
      lineNumber: 1,
      ruleNames: ['MD013'],
    }));
    expect(() =>
      normalizeMarkdownlintJsonObservations({
        ...base,
        results: { 'README.md': tooMany, 'docs/guide.md': [] },
      }),
    ).toThrow('size_limit');
    expect(() =>
      normalizeMarkdownlintJsonObservations({
        ...base,
        origin: 'caller_claimed',
        results: { 'README.md': [], 'docs/guide.md': [] },
      }),
    ).toThrow('invalid_provenance');
  });

  it('does not expose decoded messages or fix details', () => {
    const result = normalizeMarkdownlintJsonObservations({
      ...base,
      results: {
        'README.md': [
          {
            lineNumber: 4,
            ruleNames: ['MD013', 'line-length'],
            errorRange: [2, 4],
            errorContext: 'private context',
            fixInfo: { insertText: 'private fix' },
          } as never,
        ],
        'docs/guide.md': [],
      },
    });
    expect(JSON.stringify(result)).not.toContain('private context');
    expect(JSON.stringify(result)).not.toContain('private fix');
  });
});

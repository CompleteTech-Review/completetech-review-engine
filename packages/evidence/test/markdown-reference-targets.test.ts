import { describe, expect, it } from 'vitest';
import { validateMarkdownReferenceTargets } from '../src/markdown-reference-targets.js';

const use = (label: string, line: number, documentPath = 'docs/readme.md') => ({
  label,
  line,
  documentPath,
});
const definition = (
  label: string,
  line: number,
  destination: string,
  documentPath = 'docs/readme.md',
) => ({
  label,
  line,
  destination,
  documentPath,
});

describe('bounded Markdown reference targets', () => {
  it('resolves labels per document and validates each repeated use relative to its own document', () => {
    const result = validateMarkdownReferenceTargets({
      complete: true,
      uses: [
        use('shared', 3, 'docs/a/readme.md'),
        use('shared', 5, 'docs/a/readme.md'),
        use('shared', 8, 'docs/b/readme.md'),
      ],
      definitions: [
        definition('shared', 20, '../target.md#ok', 'docs/a/readme.md'),
        definition('shared', 30, '../missing.md#gone', 'docs/b/readme.md'),
      ],
      files: [
        { path: 'docs/a/readme.md' },
        { path: 'docs/target.md', anchors: ['ok'] },
        { path: 'docs/b/readme.md' },
      ],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-file',
        documentPath: 'docs/b/readme.md',
        line: 8,
        definitionDocumentPath: 'docs/b/readme.md',
        definitionLine: 30,
      },
    ]);
  });

  it('keeps missing and duplicate definitions distinct from target diagnostics', () => {
    const result = validateMarkdownReferenceTargets({
      complete: true,
      uses: [use('missing', 2), use('dup', 4), use('target', 6)],
      definitions: [
        definition('dup', 10, 'absent.md'),
        definition('dup', 11, 'absent.md'),
        definition('target', 12, 'present.md#not-here'),
      ],
      files: [{ path: 'docs/readme.md' }, { path: 'docs/present.md', anchors: [] }],
    });
    expect(result.diagnostics).toEqual([
      { code: 'missing-definition', documentPath: 'docs/readme.md', line: 2 },
      { code: 'ambiguous-definition', documentPath: 'docs/readme.md', line: 4 },
      {
        code: 'missing-anchor',
        documentPath: 'docs/readme.md',
        line: 6,
        definitionDocumentPath: 'docs/readme.md',
        definitionLine: 12,
      },
    ]);
  });

  it('reports unknown anchors, skips target checks for incomplete inventories and ignores external URLs', () => {
    const result = validateMarkdownReferenceTargets({
      complete: true,
      uses: [use('unknown', 2), use('external', 4)],
      definitions: [
        definition('unknown', 20, 'unknown.md#fragment'),
        definition('external', 21, 'https://example.test/a#fragment'),
      ],
      files: [{ path: 'docs/readme.md' }, { path: 'docs/unknown.md' }],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-anchors',
        documentPath: 'docs/readme.md',
        line: 2,
        definitionDocumentPath: 'docs/readme.md',
        definitionLine: 20,
      },
    ]);

    expect(
      validateMarkdownReferenceTargets({
        complete: false,
        uses: [use('known', 2), use('absent', 4)],
        definitions: [definition('known', 8, 'missing.md')],
        files: [{ path: 'docs/readme.md' }],
      }).diagnostics,
    ).toEqual([{ code: 'incomplete-inventory', documentPath: 'docs/readme.md', line: 4 }]);
  });

  it('rejects oversized and malformed normalized destination input', () => {
    expect(() =>
      validateMarkdownReferenceTargets({
        complete: true,
        uses: [use('x', 1)],
        definitions: [definition('x', 2, 'x'.repeat(2049))],
        files: [{ path: 'docs/readme.md' }],
      }),
    ).toThrow('invalid normalized input');
  });
});

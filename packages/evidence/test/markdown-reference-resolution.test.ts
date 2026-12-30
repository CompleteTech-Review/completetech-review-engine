import { describe, expect, it } from 'vitest';
import { resolveMarkdownReferences } from '../src/markdown-reference-resolution.js';

const use = (label: string, line: number, documentPath = 'docs/readme.md') => ({
  label,
  line,
  documentPath,
});
const definition = (label: string, line: number, documentPath = 'docs/readme.md') => ({
  label,
  line,
  documentPath,
});

describe('bounded Markdown reference resolution', () => {
  it('resolves forward definitions and supplied normalized labels for collapsed and shortcut uses', () => {
    const result = resolveMarkdownReferences({
      complete: true,
      uses: [use('renderer normalized', 2), use('short label', 3)],
      definitions: [definition('renderer normalized', 9), definition('short label', 10)],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('matches definitions within a document and reports missing and ambiguous labels', () => {
    const result = resolveMarkdownReferences({
      complete: true,
      uses: [use('shared', 2), use('absent', 4), use('dup', 6)],
      definitions: [
        definition('shared', 20, 'docs/other.md'),
        definition('dup', 21),
        definition('dup', 22),
      ],
    });
    expect(result.diagnostics).toEqual([
      { code: 'missing-definition', documentPath: 'docs/readme.md', line: 2 },
      { code: 'missing-definition', documentPath: 'docs/readme.md', line: 4 },
      { code: 'ambiguous-definition', documentPath: 'docs/readme.md', line: 6 },
    ]);
    expect(JSON.stringify(result)).not.toContain('shared');
  });

  it('reports each repeated use location and marks absent matches incomplete when extraction is incomplete', () => {
    const result = resolveMarkdownReferences({
      complete: false,
      uses: [use('missing', 3), use('missing', 8)],
      definitions: [],
    });
    expect(result.diagnostics).toEqual([
      { code: 'incomplete-inventory', documentPath: 'docs/readme.md', line: 3 },
      { code: 'incomplete-inventory', documentPath: 'docs/readme.md', line: 8 },
    ]);
  });

  it('rejects malformed and oversized input with a generic error', () => {
    expect(() =>
      resolveMarkdownReferences({ complete: true, uses: [use('x', 0)], definitions: [] }),
    ).toThrow('invalid normalized input');
    expect(() =>
      resolveMarkdownReferences({
        complete: true,
        uses: Array(1001).fill(use('x', 1)),
        definitions: [],
      }),
    ).toThrow('invalid normalized input');
  });
});

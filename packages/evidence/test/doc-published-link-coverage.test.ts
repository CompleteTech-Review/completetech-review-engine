import { describe, expect, it } from 'vitest';
import { validatePublishedInternalDocLinks } from '../src/doc-published-link-coverage.js';

const input = (
  overrides: Partial<Parameters<typeof validatePublishedInternalDocLinks>[0]> = {},
) => ({
  sourceFiles: [
    { path: 'docs/start.md', anchors: ['home'] },
    { path: 'docs/guide/page.md', anchors: ['kept', 'removed'] },
    { path: 'docs/excluded.md', anchors: ['section'] },
  ],
  links: [
    { sourcePath: 'docs/start.md', line: 2, destination: 'guide/page.md#kept' },
    { sourcePath: 'docs/start.md', line: 3, destination: '#home' },
    { sourcePath: 'docs/start.md', line: 4, destination: 'guide/page.md#removed' },
    { sourcePath: 'docs/start.md', line: 5, destination: 'excluded.md#section' },
    { sourcePath: 'docs/start.md', line: 6, destination: 'missing.md' },
    { sourcePath: 'docs/start.md', line: 7, destination: 'https://example.test/page' },
  ],
  publication: {
    complete: true as const,
    files: [
      { path: 'docs/start.md', anchors: ['home'] },
      { path: 'docs/guide/page.md', anchors: ['kept'] },
    ],
    retainedPages: ['docs/start.md'],
  },
  ...overrides,
});

describe('published internal documentation link coverage', () => {
  it('compares nested and same-page links against the published anchors', () => {
    const result = validatePublishedInternalDocLinks(input());
    expect(result.diagnostics).toEqual([
      { code: 'missing-published-anchor', sourcePath: 'docs/start.md', line: 4 },
      { code: 'excluded-file', sourcePath: 'docs/start.md', line: 5 },
      { code: 'already-broken-source-link', sourcePath: 'docs/start.md', line: 6 },
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('reports unknown published anchor coverage and does not report external links', () => {
    const value = input();
    const result = validatePublishedInternalDocLinks({
      ...value,
      publication: { ...value.publication, files: [{ path: 'docs/start.md' }] },
    });
    expect(result.diagnostics).toContainEqual({
      code: 'unknown-anchor-coverage',
      sourcePath: 'docs/start.md',
      line: 3,
    });
    expect(result.diagnostics.some(({ line }) => line === 7)).toBe(false);
  });

  it('keeps explicitly remapped targets inconclusive', () => {
    const value = input();
    const result = validatePublishedInternalDocLinks({
      ...value,
      publication: {
        ...value.publication,
        files: [...value.publication.files, { path: 'published/guide.md', anchors: ['kept'] }],
        remappedPaths: [{ sourcePath: 'docs/guide/page.md', publishedPath: 'published/guide.md' }],
      },
    });
    expect(result.diagnostics).toContainEqual({
      code: 'remapped-path',
      sourcePath: 'docs/start.md',
      line: 2,
    });
  });

  it('requires explicit complete publication scope and rejects duplicate records', () => {
    const value = input();
    expect(() =>
      validatePublishedInternalDocLinks({
        ...value,
        publication: { ...value.publication, complete: false as never },
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      validatePublishedInternalDocLinks({
        ...value,
        publication: { ...value.publication, retainedPages: ['docs/start.md', 'docs/start.md'] },
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      validatePublishedInternalDocLinks({
        ...value,
        publication: {
          ...value.publication,
          remappedPaths: [
            { sourcePath: 'docs/guide/page.md', publishedPath: 'a.md' },
            { sourcePath: 'docs/guide/page.md', publishedPath: 'b.md' },
          ],
        },
      }),
    ).toThrow('invalid normalized input');
  });

  it('is deterministic, bounded by the validator input limit, and preserves source lines', () => {
    const value = input();
    const result = validatePublishedInternalDocLinks(value);
    expect(result).toEqual(validatePublishedInternalDocLinks(value));
    expect(result.diagnostics.map(({ line }) => line)).toEqual([4, 5, 6]);
    expect(() =>
      validatePublishedInternalDocLinks({ ...value, links: Array(1001).fill(value.links[0]) }),
    ).toThrow('invalid normalized input');
  });
});

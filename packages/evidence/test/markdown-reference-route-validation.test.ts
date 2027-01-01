import { describe, expect, it } from 'vitest';
import { resolveMarkdownReferenceRouteValidation } from '../src/markdown-reference-route-validation.js';

const use = (documentPath: string, line: number, label = 'shared') => ({
  documentPath,
  line,
  label,
});
const definition = (documentPath: string, line: number, destination: string, label = 'shared') => ({
  documentPath,
  line,
  label,
  destination,
});
const route = (route: string, filePath: string) => ({ route, filePath });

describe('Markdown reference validation from publication routes', () => {
  it('resolves labels in their own documents and checks each definition from its route', () => {
    const result = resolveMarkdownReferenceRouteValidation({
      complete: true,
      files: [
        { path: 'content/one.md', anchors: [] },
        { path: 'content/two.md', anchors: [] },
        { path: 'targets/one.md', anchors: ['one'] },
        { path: 'targets/two.md', anchors: ['two'] },
      ],
      routes: [
        route('published/a/one', 'content/one.md'),
        route('published/b/two', 'content/two.md'),
        route('published/a/target', 'targets/one.md'),
        route('published/b/target', 'targets/two.md'),
      ],
      redirects: [],
      uses: [use('content/one.md', 2), use('content/one.md', 5), use('content/two.md', 3)],
      definitions: [
        definition('content/one.md', 20, 'target#missing'),
        definition('content/two.md', 30, 'target#two'),
      ],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-anchor',
        documentPath: 'content/one.md',
        line: 2,
        definitionDocumentPath: 'content/one.md',
        definitionLine: 20,
      },
      {
        code: 'missing-anchor',
        documentPath: 'content/one.md',
        line: 5,
        definitionDocumentPath: 'content/one.md',
        definitionLine: 20,
      },
    ]);
  });

  it('allows a valid route without a file at that route path', () => {
    const result = resolveMarkdownReferenceRouteValidation({
      complete: true,
      files: [
        { path: 'content/start.md', anchors: [] },
        { path: 'content/final.md', anchors: ['ok'] },
      ],
      routes: [route('guide/start', 'content/start.md'), route('guide/final', 'content/final.md')],
      redirects: [{ from: 'guide/old', to: 'final#ok' }],
      uses: [use('content/start.md', 2)],
      definitions: [definition('content/start.md', 8, 'old#ok')],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('decodes an encoded fragment once before matching renderer anchors', () => {
    const result = resolveMarkdownReferenceRouteValidation({
      complete: true,
      files: [
        { path: 'content/source.md', anchors: [] },
        { path: 'content/target.md', anchors: ['part%20name'] },
      ],
      routes: [
        route('guide/source', 'content/source.md'),
        route('guide/target', 'content/target.md'),
      ],
      redirects: [],
      uses: [use('content/source.md', 2)],
      definitions: [definition('content/source.md', 8, 'target#part%2520name')],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('reports a redirect cycle and unavailable terminal anchors with definition provenance', () => {
    const result = resolveMarkdownReferenceRouteValidation({
      complete: true,
      files: [{ path: 'content/source.md', anchors: [] }, { path: 'content/unknown.md' }],
      routes: [
        route('new/source', 'content/source.md'),
        route('new/unknown', 'content/unknown.md'),
      ],
      redirects: [
        { from: 'new/a', to: 'b' },
        { from: 'new/b', to: 'a' },
        { from: 'new/unknown-anchor', to: 'unknown#section' },
      ],
      uses: [
        use('content/source.md', 2),
        use('content/source.md', 4),
        use('content/source.md', 6, 'other'),
      ],
      definitions: [
        definition('content/source.md', 10, 'a'),
        definition('content/source.md', 11, 'unknown-anchor#section', 'other'),
      ],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'redirect-cycle',
        documentPath: 'content/source.md',
        line: 2,
        definitionDocumentPath: 'content/source.md',
        definitionLine: 10,
      },
      {
        code: 'redirect-cycle',
        documentPath: 'content/source.md',
        line: 4,
        definitionDocumentPath: 'content/source.md',
        definitionLine: 10,
      },
      {
        code: 'unknown-anchors',
        documentPath: 'content/source.md',
        line: 6,
        definitionDocumentPath: 'content/source.md',
        definitionLine: 11,
      },
    ]);
  });

  it('requires exactly one source route for a referenced document', () => {
    expect(() =>
      resolveMarkdownReferenceRouteValidation({
        complete: true,
        files: [{ path: 'content/source.md', anchors: [] }],
        routes: [
          route('one/source', 'content/source.md'),
          route('two/source', 'content/source.md'),
        ],
        redirects: [],
        uses: [use('content/source.md', 2)],
        definitions: [definition('content/source.md', 8, '#top')],
      }),
    ).toThrow('invalid normalized input');
  });
});

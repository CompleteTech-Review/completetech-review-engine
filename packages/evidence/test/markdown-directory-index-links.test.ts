import { describe, expect, it } from 'vitest';
import { validateMarkdownDirectoryIndexLinks } from '../src/markdown-directory-index-links.js';

const snap = (
  options: {
    index?: string;
    anchors?: string[];
    routes?: boolean;
    link?: string;
  } = {},
) => {
  const index = options.index ?? 'docs/guide/index.md';
  return {
    files: [{ path: 'docs/readme.md' }, { path: index, anchors: options.anchors ?? ['start'] }],
    routes: options.routes === false ? [] : [{ route: 'docs/guide/', indexPath: index }],
    links: [
      {
        occurrenceId: 'link-1',
        sourcePath: 'docs/readme.md',
        line: 7,
        destination: options.link ?? 'guide/#start',
      },
    ],
  };
};

describe('Markdown directory index links', () => {
  it('maps relative directory links with trailing slash and query plus fragment to tracked index anchors', () => {
    const result = validateMarkdownDirectoryIndexLinks({
      base: snap({ link: 'guide/?view=full#start' }),
      head: snap({ link: 'guide/?view=full#start' }),
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('allows a moved index when the replacement preserves the requested anchor', () => {
    const result = validateMarkdownDirectoryIndexLinks({
      base: snap(),
      head: snap({ index: 'docs/guide/overview.md' }),
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('reports retained links whose route or fragment breaks after an index move', () => {
    const missingRoute = validateMarkdownDirectoryIndexLinks({
      base: snap(),
      head: snap({ routes: false }),
    });
    expect(missingRoute.diagnostics).toEqual([
      {
        code: 'missing-directory-route',
        occurrenceId: 'link-1',
        sourcePath: 'docs/readme.md',
        line: 7,
      },
    ]);
    const missingAnchor = validateMarkdownDirectoryIndexLinks({
      base: snap(),
      head: snap({ index: 'docs/guide/overview.md', anchors: [] }),
    });
    expect(missingAnchor.diagnostics).toEqual([
      { code: 'missing-anchor', occurrenceId: 'link-1', sourcePath: 'docs/readme.md', line: 7 },
    ]);
  });

  it('rejects ambiguous, malformed and incomplete route inventories deterministically', () => {
    const malformed = snap();
    malformed.routes.push({ route: 'docs/guide', indexPath: 'docs/guide/index.md' });
    expect(() => validateMarkdownDirectoryIndexLinks({ base: malformed, head: snap() })).toThrow(
      'invalid normalized input',
    );
    const incomplete = snap();
    incomplete.routes = [{ route: '../guide', indexPath: 'docs/guide/index.md' }];
    expect(() => validateMarkdownDirectoryIndexLinks({ base: snap(), head: incomplete })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      validateMarkdownDirectoryIndexLinks({
        base: snap(),
        head: { ...snap(), links: [{ ...snap().links[0]!, line: 0 }] },
      }),
    ).toThrow('invalid normalized input');
  });
});

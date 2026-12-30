import { describe, expect, it } from 'vitest';
import { compareInternalDocLinkRegressions } from '../src/doc-link-regressions.js';

const snapshot = (
  files: { path: string; anchors?: string[] }[],
  links: { id: string; sourcePath: string; line: number; destination: string }[],
) => ({
  files: [
    ...files,
    ...[...new Set(links.map((link) => link.sourcePath))]
      .filter((sourcePath) => !files.some((file) => file.path === sourcePath))
      .map((path) => ({ path })),
  ],
  links: links.map(({ id, ...link }) => ({ ...link, occurrenceId: id })),
});

describe('internal documentation link regressions', () => {
  it('reports a removed heading as a new missing anchor at the current source location', () => {
    const result = compareInternalDocLinkRegressions({
      base: snapshot(
        [{ path: 'docs/a.md', anchors: ['old-title'] }],
        [{ id: 'guide-link', sourcePath: 'docs/index.md', line: 4, destination: 'a.md#old-title' }],
      ),
      head: snapshot(
        [{ path: 'docs/a.md', anchors: [] }],
        [
          {
            id: 'guide-link',
            sourcePath: 'docs/index.md',
            line: 12,
            destination: 'a.md#old-title',
          },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'new',
        code: 'missing-anchor',
        occurrenceId: 'guide-link',
        sourcePath: 'docs/index.md',
        line: 12,
      },
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(JSON.stringify(result)).not.toContain('a.md#old-title');
  });

  it('keeps existing breakage pre-existing and omits a restored target', () => {
    const result = compareInternalDocLinkRegressions({
      base: snapshot(
        [{ path: 'docs/index.md', anchors: [] }],
        [
          { id: 'broken', sourcePath: 'docs/index.md', line: 1, destination: 'gone.md' },
          { id: 'restored', sourcePath: 'docs/index.md', line: 2, destination: 'back.md' },
        ],
      ),
      head: snapshot(
        [
          { path: 'docs/index.md', anchors: [] },
          { path: 'docs/back.md', anchors: [] },
        ],
        [
          { id: 'broken', sourcePath: 'docs/index.md', line: 1, destination: 'gone.md' },
          { id: 'restored', sourcePath: 'docs/index.md', line: 2, destination: 'back.md' },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'pre-existing',
        code: 'missing-file',
        occurrenceId: 'broken',
        sourcePath: 'docs/index.md',
        line: 1,
      },
    ]);
  });

  it('marks unavailable base anchors inconclusive for an apparent new anchor break', () => {
    const result = compareInternalDocLinkRegressions({
      base: snapshot(
        [{ path: 'docs/a.md' }],
        [{ id: 'link', sourcePath: 'docs/index.md', line: 3, destination: 'a.md#heading' }],
      ),
      head: snapshot(
        [{ path: 'docs/a.md', anchors: [] }],
        [{ id: 'link', sourcePath: 'docs/index.md', line: 3, destination: 'a.md#heading' }],
      ),
    });

    expect(result.diagnostics[0]).toMatchObject({ status: 'inconclusive', code: 'missing-anchor' });
  });

  it('matches occurrence IDs across reordered inputs and reports stable current locations', () => {
    const base = snapshot(
      [{ path: 'docs/index.md', anchors: [] }],
      [
        { id: 'a', sourcePath: 'docs/index.md', line: 2, destination: 'missing-a.md' },
        { id: 'b', sourcePath: 'docs/index.md', line: 3, destination: 'missing-b.md' },
      ],
    );
    const head = snapshot(
      [{ path: 'docs/index.md', anchors: [] }],
      [
        { id: 'b', sourcePath: 'docs/index.md', line: 8, destination: 'missing-b.md' },
        { id: 'a', sourcePath: 'docs/index.md', line: 9, destination: 'missing-a.md' },
      ],
    );
    const result = compareInternalDocLinkRegressions({ base, head });

    expect(result.diagnostics).toEqual([
      {
        status: 'pre-existing',
        code: 'missing-file',
        occurrenceId: 'a',
        sourcePath: 'docs/index.md',
        line: 9,
      },
      {
        status: 'pre-existing',
        code: 'missing-file',
        occurrenceId: 'b',
        sourcePath: 'docs/index.md',
        line: 8,
      },
    ]);
  });

  it('rejects duplicate occurrence IDs in either revision', () => {
    const duplicate = snapshot(
      [{ path: 'docs/index.md', anchors: [] }],
      [
        { id: 'same', sourcePath: 'docs/index.md', line: 1, destination: 'a.md' },
        { id: 'same', sourcePath: 'docs/index.md', line: 2, destination: 'b.md' },
      ],
    );
    const clean = snapshot([{ path: 'docs/index.md', anchors: [] }], []);

    expect(() => compareInternalDocLinkRegressions({ base: duplicate, head: clean })).toThrow(
      'invalid normalized input',
    );
    expect(() => compareInternalDocLinkRegressions({ base: clean, head: duplicate })).toThrow(
      'invalid normalized input',
    );
  });

  it('keeps the underlying validator level and reports unavailable current anchors as inconclusive', () => {
    const result = compareInternalDocLinkRegressions({
      base: snapshot([{ path: 'docs/index.md' }], []),
      head: snapshot(
        [{ path: 'docs/index.md' }],
        [{ id: 'new', sourcePath: 'docs/index.md', line: 7, destination: '#missing' }],
      ),
    });

    expect(result).toMatchObject({ evidenceLevel: 'static_tool' });
    expect(result.diagnostics).toEqual([
      {
        status: 'inconclusive',
        code: 'unknown-anchors',
        occurrenceId: 'new',
        sourcePath: 'docs/index.md',
        line: 7,
      },
    ]);
  });
});

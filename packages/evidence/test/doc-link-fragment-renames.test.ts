import { describe, expect, it } from 'vitest';
import {
  DOC_LINK_FRAGMENT_RENAMES_VERSION,
  suggestDocLinkFragmentRenames,
  type DocCorrespondenceFile,
  type DocLinkFragmentRenameSnapshot,
} from '../src/doc-link-fragment-renames.js';

const snapshot = (
  files: readonly DocCorrespondenceFile[],
  links: readonly { id: string; sourcePath: string; line: number; destination: string }[],
): DocLinkFragmentRenameSnapshot => ({
  files: [
    ...files,
    ...[...new Set(links.map((link) => link.sourcePath))]
      .filter((sourcePath) => !files.some((file) => file.path === sourcePath))
      .map((path) => ({ path })),
  ],
  links: links.map(({ id, ...link }) => ({ ...link, occurrenceId: id })),
});

describe('doc link fragment renames', () => {
  it('does not redirect a head link that names another existing file', () => {
    const base = snapshot(
      [
        {
          path: 'docs/guide.md',
          fileId: 'guide',
          anchors: ['old'],
          headings: [{ headingId: 'h', anchor: 'old' }],
        },
      ],
      [{ id: 'link', sourcePath: 'docs/index.md', line: 1, destination: 'guide.md#old' }],
    );
    const head = snapshot(
      [
        {
          path: 'docs/guide.md',
          fileId: 'guide',
          anchors: ['new'],
          headings: [{ headingId: 'h', anchor: 'new' }],
        },
        { path: 'docs/other file.md', anchors: [] },
      ],
      [{ id: 'link', sourcePath: 'docs/index.md', line: 1, destination: './other%20file.md#old' }],
    );
    expect(suggestDocLinkFragmentRenames({ base, head }).diagnostics).toEqual([
      {
        status: 'unresolved',
        code: 'missing-anchor',
        occurrenceId: 'link',
        sourcePath: 'docs/index.md',
        line: 1,
        reason: 'head-target-mismatch',
      },
    ]);
  });

  it('suggests the exact new relative target after a heading rename', () => {
    const result = suggestDocLinkFragmentRenames({
      base: snapshot(
        [
          {
            path: 'docs/guide.md',
            fileId: 'guide',
            anchors: ['old-title'],
            headings: [{ headingId: 'intro', anchor: 'old-title' }],
          },
        ],
        [
          {
            id: 'guide-link',
            sourcePath: 'docs/index.md',
            line: 4,
            destination: 'guide.md#old-title',
          },
        ],
      ),
      head: snapshot(
        [
          {
            path: 'docs/guide.md',
            fileId: 'guide',
            anchors: ['new-title'],
            headings: [{ headingId: 'intro', anchor: 'new-title' }],
          },
        ],
        [
          {
            id: 'guide-link',
            sourcePath: 'docs/index.md',
            line: 12,
            destination: 'guide.md#old-title',
          },
        ],
      ),
    });

    expect(result).toEqual({
      helperVersion: DOC_LINK_FRAGMENT_RENAMES_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          status: 'suggested',
          code: 'missing-anchor',
          occurrenceId: 'guide-link',
          sourcePath: 'docs/index.md',
          line: 12,
          suggestedDestination: 'guide.md#new-title',
        },
      ],
    });
  });

  it('handles simultaneous file and heading moves from the current source path', () => {
    const result = suggestDocLinkFragmentRenames({
      base: snapshot(
        [
          {
            path: 'docs/guide.md',
            fileId: 'guide',
            anchors: ['setup'],
            headings: [{ headingId: 'h-setup', anchor: 'setup' }],
          },
          { path: 'docs/index.md', fileId: 'index', anchors: [] },
        ],
        [
          {
            id: 'moved-target-stale-link',
            sourcePath: 'docs/index.md',
            line: 3,
            destination: 'guide.md#setup',
          },
          {
            id: 'moved-target-old-anchor',
            sourcePath: 'docs/index.md',
            line: 9,
            destination: 'guide.md#setup',
          },
        ],
      ),
      head: snapshot(
        [
          {
            path: 'docs/api/getting started.md',
            fileId: 'guide',
            anchors: ['initial-setup'],
            headings: [{ headingId: 'h-setup', anchor: 'initial-setup' }],
          },
          { path: 'docs/overview/home.md', fileId: 'index', anchors: [] },
        ],
        [
          {
            id: 'moved-target-stale-link',
            sourcePath: 'docs/overview/home.md',
            line: 5,
            destination: 'guide.md#setup',
          },
          {
            id: 'moved-target-old-anchor',
            sourcePath: 'docs/overview/home.md',
            line: 11,
            destination: '../api/getting%20started.md#setup',
          },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'suggested',
        code: 'missing-anchor',
        occurrenceId: 'moved-target-old-anchor',
        sourcePath: 'docs/overview/home.md',
        line: 11,
        suggestedDestination: '../api/getting%20started.md#initial-setup',
      },
      {
        status: 'suggested',
        code: 'missing-file',
        occurrenceId: 'moved-target-stale-link',
        sourcePath: 'docs/overview/home.md',
        line: 5,
        suggestedDestination: '../api/getting%20started.md#initial-setup',
      },
    ]);
  });

  it('suggests fragment-only targets for same-file links and preserves query strings', () => {
    const result = suggestDocLinkFragmentRenames({
      base: snapshot(
        [
          {
            path: 'docs/start.md',
            fileId: 'start',
            anchors: ['old-section'],
            headings: [{ headingId: 'sec', anchor: 'old-section' }],
          },
        ],
        [
          { id: 'self-link', sourcePath: 'docs/start.md', line: 2, destination: '#old-section' },
          {
            id: 'self-query',
            sourcePath: 'docs/start.md',
            line: 8,
            destination: '?view=1#old-section',
          },
        ],
      ),
      head: snapshot(
        [
          {
            path: 'docs/start.md',
            fileId: 'start',
            anchors: ['new-section'],
            headings: [{ headingId: 'sec', anchor: 'new-section' }],
          },
        ],
        [
          { id: 'self-link', sourcePath: 'docs/start.md', line: 2, destination: '#old-section' },
          {
            id: 'self-query',
            sourcePath: 'docs/start.md',
            line: 8,
            destination: '?view=1#old-section',
          },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'suggested',
        code: 'missing-anchor',
        occurrenceId: 'self-link',
        sourcePath: 'docs/start.md',
        line: 2,
        suggestedDestination: '#new-section',
      },
      {
        status: 'suggested',
        code: 'missing-anchor',
        occurrenceId: 'self-query',
        sourcePath: 'docs/start.md',
        line: 8,
        suggestedDestination: '?view=1#new-section',
      },
    ]);
  });

  it('decodes escaped base fragments and encodes replacement fragments', () => {
    const result = suggestDocLinkFragmentRenames({
      base: snapshot(
        [
          {
            path: 'docs/ref.md',
            anchors: ['old heading'],
            headings: [{ headingId: 'h1', anchor: 'old heading' }],
          },
        ],
        [
          {
            id: 'escaped',
            sourcePath: 'docs/index.md',
            line: 5,
            destination: 'ref.md#old%20heading',
          },
        ],
      ),
      head: snapshot(
        [
          {
            path: 'docs/ref.md',
            anchors: ['new heading? #1'],
            headings: [{ headingId: 'h1', anchor: 'new heading? #1' }],
          },
        ],
        [
          {
            id: 'escaped',
            sourcePath: 'docs/index.md',
            line: 5,
            destination: 'ref.md#old%20heading',
          },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'suggested',
        code: 'missing-anchor',
        occurrenceId: 'escaped',
        sourcePath: 'docs/index.md',
        line: 5,
        suggestedDestination: 'ref.md#new%20heading%3F%20%231',
      },
    ]);
  });

  it('preserves duplicate base headings as unresolved without guessing', () => {
    const result = suggestDocLinkFragmentRenames({
      base: snapshot(
        [
          {
            path: 'docs/ref.md',
            anchors: ['setup'],
            headings: [
              { headingId: 'h1', anchor: 'setup' },
              { headingId: 'h2', anchor: 'setup' },
            ],
          },
        ],
        [{ id: 'dup', sourcePath: 'docs/index.md', line: 3, destination: 'ref.md#setup' }],
      ),
      head: snapshot(
        [
          {
            path: 'docs/ref.md',
            anchors: ['setup-v2', 'setup-alt'],
            headings: [
              { headingId: 'h1', anchor: 'setup-v2' },
              { headingId: 'h2', anchor: 'setup-alt' },
            ],
          },
        ],
        [{ id: 'dup', sourcePath: 'docs/index.md', line: 3, destination: 'ref.md#setup' }],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'unresolved',
        code: 'missing-anchor',
        occurrenceId: 'dup',
        sourcePath: 'docs/index.md',
        line: 3,
        reason: 'ambiguous-base-anchor',
      },
    ]);
  });

  it('preserves deleted headings and missing head anchors as unresolved', () => {
    const result = suggestDocLinkFragmentRenames({
      base: snapshot(
        [
          {
            path: 'docs/ref.md',
            anchors: ['deleted', 'stale'],
            headings: [
              { headingId: 'h-deleted', anchor: 'deleted' },
              { headingId: 'h-stale', anchor: 'stale' },
            ],
          },
        ],
        [
          { id: 'deleted', sourcePath: 'docs/index.md', line: 1, destination: 'ref.md#deleted' },
          { id: 'stale', sourcePath: 'docs/index.md', line: 2, destination: 'ref.md#stale' },
        ],
      ),
      head: snapshot(
        [
          {
            path: 'docs/ref.md',
            anchors: [],
            headings: [{ headingId: 'h-stale', anchor: 'renamed-stale' }],
          },
        ],
        [
          { id: 'deleted', sourcePath: 'docs/index.md', line: 1, destination: 'ref.md#deleted' },
          { id: 'stale', sourcePath: 'docs/index.md', line: 2, destination: 'ref.md#stale' },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'unresolved',
        code: 'missing-anchor',
        occurrenceId: 'deleted',
        sourcePath: 'docs/index.md',
        line: 1,
        reason: 'deleted-heading',
      },
      {
        status: 'unresolved',
        code: 'missing-anchor',
        occurrenceId: 'stale',
        sourcePath: 'docs/index.md',
        line: 2,
        reason: 'head-anchor-not-found',
      },
    ]);
  });

  it('preserves diagnostics when base or head anchor lists are unavailable', () => {
    const result = suggestDocLinkFragmentRenames({
      base: snapshot(
        [
          { path: 'docs/no-base-anchors.md', headings: [{ headingId: 'h1', anchor: 'old' }] },
          {
            path: 'docs/no-head-anchors.md',
            anchors: ['old'],
            headings: [{ headingId: 'h2', anchor: 'old' }],
          },
        ],
        [
          {
            id: 'base-unavailable',
            sourcePath: 'docs/index.md',
            line: 1,
            destination: 'no-base-anchors.md#old',
          },
          {
            id: 'head-unavailable',
            sourcePath: 'docs/index.md',
            line: 2,
            destination: 'no-head-anchors.md#old',
          },
        ],
      ),
      head: snapshot(
        [
          {
            path: 'docs/no-base-anchors.md',
            anchors: ['new'],
            headings: [{ headingId: 'h1', anchor: 'new' }],
          },
          {
            path: 'docs/no-head-anchors.md',
            headings: [{ headingId: 'h2', anchor: 'new' }],
          },
        ],
        [
          {
            id: 'base-unavailable',
            sourcePath: 'docs/index.md',
            line: 1,
            destination: 'no-base-anchors.md#old',
          },
          {
            id: 'head-unavailable',
            sourcePath: 'docs/index.md',
            line: 2,
            destination: 'no-head-anchors.md#old',
          },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'unresolved',
        code: 'missing-anchor',
        occurrenceId: 'base-unavailable',
        sourcePath: 'docs/index.md',
        line: 1,
        reason: 'unavailable-base-anchors',
      },
      {
        status: 'unresolved',
        code: 'unknown-anchors',
        occurrenceId: 'head-unavailable',
        sourcePath: 'docs/index.md',
        line: 2,
        reason: 'unsupported-diagnostic',
      },
    ]);
  });

  it('preserves unresolved diagnostics when correspondence is incomplete or link is new', () => {
    const result = suggestDocLinkFragmentRenames({
      base: snapshot(
        [
          {
            path: 'docs/no-headings.md',
            anchors: ['old'],
          },
          {
            path: 'docs/moved-gone.md',
            fileId: 'gone',
            anchors: ['old'],
            headings: [{ headingId: 'h1', anchor: 'old' }],
          },
        ],
        [
          {
            id: 'missing-headings',
            sourcePath: 'docs/index.md',
            line: 1,
            destination: 'no-headings.md#old',
          },
          {
            id: 'missing-head-file',
            sourcePath: 'docs/index.md',
            line: 2,
            destination: 'moved-gone.md#old',
          },
        ],
      ),
      head: snapshot(
        [
          {
            path: 'docs/no-headings.md',
            anchors: ['new'],
          },
        ],
        [
          {
            id: 'missing-headings',
            sourcePath: 'docs/index.md',
            line: 1,
            destination: 'no-headings.md#old',
          },
          {
            id: 'missing-head-file',
            sourcePath: 'docs/index.md',
            line: 2,
            destination: 'moved-gone.md#old',
          },
          {
            id: 'new-occurrence',
            sourcePath: 'docs/index.md',
            line: 3,
            destination: 'no-headings.md#old',
          },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'unresolved',
        code: 'missing-file',
        occurrenceId: 'missing-head-file',
        sourcePath: 'docs/index.md',
        line: 2,
        reason: 'missing-head-file-mapping',
      },
      {
        status: 'unresolved',
        code: 'missing-anchor',
        occurrenceId: 'missing-headings',
        sourcePath: 'docs/index.md',
        line: 1,
        reason: 'unavailable-base-headings',
      },
      {
        status: 'unresolved',
        code: 'missing-anchor',
        occurrenceId: 'new-occurrence',
        sourcePath: 'docs/index.md',
        line: 3,
        reason: 'missing-base-occurrence',
      },
    ]);
  });

  it('is deterministic across input ordering, does not mutate inputs and drops extra fields', () => {
    const base = {
      files: [
        {
          path: 'docs/b.md',
          anchors: ['b-old'],
          headings: [{ headingId: 'b1', anchor: 'b-old' }],
        },
        {
          path: 'docs/a.md',
          anchors: ['a-old'],
          headings: [{ headingId: 'a1', anchor: 'a-old' }],
        },
        { path: 'docs/index.md', anchors: [] },
      ],
      links: [
        {
          occurrenceId: 'z-link',
          sourcePath: 'docs/index.md',
          line: 2,
          destination: 'b.md#b-old',
          extra: 'private-note',
        },
        {
          occurrenceId: 'a-link',
          sourcePath: 'docs/index.md',
          line: 1,
          destination: 'a.md#a-old',
        },
      ],
    };
    const reorderedBase = {
      files: [...base.files].reverse(),
      links: [...base.links].reverse(),
    };
    const head = snapshot(
      [
        {
          path: 'docs/a.md',
          anchors: ['a-new'],
          headings: [{ headingId: 'a1', anchor: 'a-new' }],
        },
        {
          path: 'docs/b.md',
          anchors: ['b-new'],
          headings: [{ headingId: 'b1', anchor: 'b-new' }],
        },
        { path: 'docs/index.md', anchors: [] },
      ],
      [
        { id: 'z-link', sourcePath: 'docs/index.md', line: 2, destination: 'b.md#b-old' },
        { id: 'a-link', sourcePath: 'docs/index.md', line: 1, destination: 'a.md#a-old' },
      ],
    );

    const before = structuredClone({ base, head });
    const first = suggestDocLinkFragmentRenames({ base, head });
    const second = suggestDocLinkFragmentRenames({ base: reorderedBase, head });

    expect(first).toEqual(second);
    expect({ base, head }).toEqual(before);
    expect(first.evidenceLevel).toBe('static_tool');
    expect(JSON.stringify(first)).not.toContain('private-note');
  });

  it('rejects duplicate IDs and oversized or malformed inputs with a generic error', () => {
    const clean = snapshot([{ path: 'docs/index.md', anchors: [] }], []);
    const duplicateFileId = snapshot(
      [
        { path: 'docs/a.md', fileId: 'same' },
        { path: 'docs/b.md', fileId: 'same' },
      ],
      [],
    );
    const duplicateHeadingId = snapshot(
      [
        {
          path: 'docs/a.md',
          headings: [
            { headingId: 'h1', anchor: 'one' },
            { headingId: 'h1', anchor: 'two' },
          ],
        },
      ],
      [],
    );
    const tooManyHeadings = snapshot(
      [
        {
          path: 'docs/a.md',
          headings: Array.from({ length: 1001 }, (_, i) => ({
            headingId: `h${i}`,
            anchor: `a${i}`,
          })),
        },
      ],
      [],
    );
    const badPath = snapshot([{ path: '../secret.md' }], []);

    for (const invalid of [
      { base: duplicateFileId, head: clean },
      { base: clean, head: duplicateFileId },
      { base: duplicateHeadingId, head: clean },
      { base: tooManyHeadings, head: clean },
      { base: badPath, head: clean },
      { base: clean, head: null },
    ]) {
      expect(() => suggestDocLinkFragmentRenames(invalid as never)).toThrow(
        'invalid normalized input',
      );
    }
  });
});

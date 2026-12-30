import { describe, expect, it } from 'vitest';
import {
  DOC_ANCHOR_RETARGETING_VERSION,
  detectDocAnchorRetargeting,
  type DocHeadingAnchor,
  type DocRetargetingSnapshot,
} from '../src/doc-anchor-retargeting.js';

const snapshot = (
  files: { path: string; anchors?: DocHeadingAnchor[] }[],
  links: { id: string; sourcePath: string; line: number; destination: string }[],
): DocRetargetingSnapshot => ({
  files: [
    ...files,
    ...[...new Set(links.map((link) => link.sourcePath))]
      .filter((sourcePath) => !files.some((file) => file.path === sourcePath))
      .map((path) => ({ path })),
  ],
  links: links.map(({ id, ...link }) => ({ ...link, occurrenceId: id })),
});

describe('documentation anchor retargeting', () => {
  it('reports a duplicate heading suffix shift with both heading locations', () => {
    const result = detectDocAnchorRetargeting({
      base: snapshot(
        [
          {
            path: 'docs/guide.md',
            anchors: [
              { headingId: 'h-setup-a', anchorId: 'setup', line: 5 },
              { headingId: 'h-setup-b', anchorId: 'setup-1', line: 20 },
            ],
          },
        ],
        [{ id: 'l-setup', sourcePath: 'docs/index.md', line: 3, destination: 'guide.md#setup-1' }],
      ),
      head: snapshot(
        [
          {
            path: 'docs/guide.md',
            anchors: [
              { headingId: 'h-setup-a', anchorId: 'setup', line: 5 },
              { headingId: 'h-setup-new', anchorId: 'setup-1', line: 12 },
              { headingId: 'h-setup-b', anchorId: 'setup-2', line: 27 },
            ],
          },
        ],
        [{ id: 'l-setup', sourcePath: 'docs/index.md', line: 8, destination: 'guide.md#setup-1' }],
      ),
    });

    expect(result).toEqual({
      validatorVersion: DOC_ANCHOR_RETARGETING_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          status: 'retargeted',
          occurrenceId: 'l-setup',
          sourcePath: 'docs/index.md',
          line: 8,
          targetPath: 'docs/guide.md',
          previousHeading: { headingId: 'h-setup-b', path: 'docs/guide.md', line: 20 },
          currentHeading: { headingId: 'h-setup-new', path: 'docs/guide.md', line: 12 },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('guide.md#setup-1');
    expect(JSON.stringify(result)).not.toContain('"anchorId"');
  });

  it('resolves same-page fragments and relative paths with queries and percent-encoding', () => {
    const result = detectDocAnchorRetargeting({
      base: snapshot(
        [
          {
            path: 'docs/guides/start.md',
            anchors: [{ headingId: 'h-same-old', anchorId: 'intro section', line: 2 }],
          },
          {
            path: 'docs/ref/api.md',
            anchors: [{ headingId: 'h-rel-old', anchorId: 'auth', line: 10 }],
          },
        ],
        [
          {
            id: 'same-page',
            sourcePath: 'docs/guides/start.md',
            line: 14,
            destination: '#intro%20section',
          },
          {
            id: 'rel-link',
            sourcePath: 'docs/guides/start.md',
            line: 18,
            destination: '../ref/api.md?view=full#auth',
          },
        ],
      ),
      head: snapshot(
        [
          {
            path: 'docs/guides/start.md',
            anchors: [{ headingId: 'h-same-new', anchorId: 'intro section', line: 6 }],
          },
          {
            path: 'docs/ref/api.md',
            anchors: [{ headingId: 'h-rel-new', anchorId: 'auth', line: 3 }],
          },
        ],
        [
          {
            id: 'rel-link',
            sourcePath: 'docs/guides/start.md',
            line: 18,
            destination: '../ref/api.md?view=full#auth',
          },
          {
            id: 'same-page',
            sourcePath: 'docs/guides/start.md',
            line: 14,
            destination: '#intro%20section',
          },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'retargeted',
        occurrenceId: 'rel-link',
        sourcePath: 'docs/guides/start.md',
        line: 18,
        targetPath: 'docs/ref/api.md',
        previousHeading: { headingId: 'h-rel-old', path: 'docs/ref/api.md', line: 10 },
        currentHeading: { headingId: 'h-rel-new', path: 'docs/ref/api.md', line: 3 },
      },
      {
        status: 'retargeted',
        occurrenceId: 'same-page',
        sourcePath: 'docs/guides/start.md',
        line: 14,
        targetPath: 'docs/guides/start.md',
        previousHeading: { headingId: 'h-same-old', path: 'docs/guides/start.md', line: 2 },
        currentHeading: { headingId: 'h-same-new', path: 'docs/guides/start.md', line: 6 },
      },
    ]);
  });

  it('ignores reordered headings and moved lines when the resolved heading identity is unchanged', () => {
    const result = detectDocAnchorRetargeting({
      base: snapshot(
        [
          {
            path: 'docs/a.md',
            anchors: [
              { headingId: 'h-first', anchorId: 'first', line: 1 },
              { headingId: 'h-second', anchorId: 'second', line: 10 },
            ],
          },
        ],
        [
          { id: 'link-first', sourcePath: 'docs/index.md', line: 1, destination: 'a.md#first' },
          { id: 'link-second', sourcePath: 'docs/index.md', line: 2, destination: 'a.md#second' },
        ],
      ),
      head: snapshot(
        [
          {
            path: 'docs/a.md',
            anchors: [
              { headingId: 'h-second', anchorId: 'second', line: 2 },
              { headingId: 'h-first', anchorId: 'first', line: 25 },
            ],
          },
        ],
        [
          { id: 'link-first', sourcePath: 'docs/index.md', line: 5, destination: 'a.md#first' },
          { id: 'link-second', sourcePath: 'docs/index.md', line: 6, destination: 'a.md#second' },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('marks ambiguous duplicate anchor IDs as inconclusive instead of retargeted', () => {
    const result = detectDocAnchorRetargeting({
      base: snapshot(
        [
          {
            path: 'docs/a.md',
            anchors: [{ headingId: 'h-1', anchorId: 'dup', line: 3 }],
          },
        ],
        [{ id: 'l-dup', sourcePath: 'docs/index.md', line: 1, destination: 'a.md#dup' }],
      ),
      head: snapshot(
        [
          {
            path: 'docs/a.md',
            anchors: [
              { headingId: 'h-2', anchorId: 'dup', line: 4 },
              { headingId: 'h-1', anchorId: 'dup', line: 12 },
            ],
          },
        ],
        [{ id: 'l-dup', sourcePath: 'docs/index.md', line: 1, destination: 'a.md#dup' }],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'inconclusive',
        reason: 'ambiguous-anchor',
        occurrenceId: 'l-dup',
        sourcePath: 'docs/index.md',
        line: 1,
        targetPath: 'docs/a.md',
      },
    ]);
  });

  it('marks absent renderer inventories in base or head as inconclusive', () => {
    const result = detectDocAnchorRetargeting({
      base: snapshot(
        [
          { path: 'docs/base-missing.md' },
          {
            path: 'docs/head-missing.md',
            anchors: [{ headingId: 'h-a', anchorId: 'sec', line: 2 }],
          },
        ],
        [
          {
            id: 'no-base',
            sourcePath: 'docs/index.md',
            line: 1,
            destination: 'base-missing.md#sec',
          },
          {
            id: 'no-head',
            sourcePath: 'docs/index.md',
            line: 2,
            destination: 'head-missing.md#sec',
          },
        ],
      ),
      head: snapshot(
        [
          {
            path: 'docs/base-missing.md',
            anchors: [{ headingId: 'h-b', anchorId: 'sec', line: 2 }],
          },
          { path: 'docs/head-missing.md' },
        ],
        [
          {
            id: 'no-base',
            sourcePath: 'docs/index.md',
            line: 1,
            destination: 'base-missing.md#sec',
          },
          {
            id: 'no-head',
            sourcePath: 'docs/index.md',
            line: 2,
            destination: 'head-missing.md#sec',
          },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        status: 'inconclusive',
        reason: 'unknown-anchors',
        occurrenceId: 'no-base',
        sourcePath: 'docs/index.md',
        line: 1,
        targetPath: 'docs/base-missing.md',
      },
      {
        status: 'inconclusive',
        reason: 'unknown-anchors',
        occurrenceId: 'no-head',
        sourcePath: 'docs/index.md',
        line: 2,
        targetPath: 'docs/head-missing.md',
      },
    ]);
  });

  it('leaves missing files, missing anchors, changed destinations, and non-fragment links to existing checks', () => {
    const result = detectDocAnchorRetargeting({
      base: snapshot(
        [
          {
            path: 'docs/a.md',
            anchors: [{ headingId: 'h-a', anchorId: 'old', line: 1 }],
          },
          {
            path: 'docs/b.md',
            anchors: [{ headingId: 'h-b', anchorId: 'gone', line: 1 }],
          },
        ],
        [
          { id: 'changed-dest', sourcePath: 'docs/index.md', line: 1, destination: 'a.md#old' },
          { id: 'missing-file', sourcePath: 'docs/index.md', line: 2, destination: 'missing.md#x' },
          { id: 'missing-anchor', sourcePath: 'docs/index.md', line: 3, destination: 'b.md#gone' },
          { id: 'no-frag', sourcePath: 'docs/index.md', line: 4, destination: 'a.md' },
          { id: 'external', sourcePath: 'docs/index.md', line: 5, destination: 'https://x.test#a' },
          { id: 'invalid', sourcePath: 'docs/index.md', line: 6, destination: '../escape.md#a' },
          { id: 'removed', sourcePath: 'docs/index.md', line: 7, destination: 'a.md#old' },
        ],
      ),
      head: snapshot(
        [
          {
            path: 'docs/a.md',
            anchors: [{ headingId: 'h-a2', anchorId: 'old', line: 1 }],
          },
          { path: 'docs/b.md', anchors: [] },
        ],
        [
          { id: 'changed-dest', sourcePath: 'docs/index.md', line: 1, destination: 'a.md#other' },
          { id: 'missing-file', sourcePath: 'docs/index.md', line: 2, destination: 'missing.md#x' },
          { id: 'missing-anchor', sourcePath: 'docs/index.md', line: 3, destination: 'b.md#gone' },
          { id: 'no-frag', sourcePath: 'docs/index.md', line: 4, destination: 'a.md' },
          { id: 'external', sourcePath: 'docs/index.md', line: 5, destination: 'https://x.test#a' },
          { id: 'invalid', sourcePath: 'docs/index.md', line: 6, destination: '../escape.md#a' },
          { id: 'added', sourcePath: 'docs/index.md', line: 7, destination: 'a.md#old' },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('rejects duplicate IDs, malformed records, and oversized inventories', () => {
    const clean = snapshot([{ path: 'docs/a.md', anchors: [] }], []);
    const dupHeading = snapshot(
      [
        {
          path: 'docs/a.md',
          anchors: [
            { headingId: 'same-h', anchorId: 'one', line: 1 },
            { headingId: 'same-h', anchorId: 'two', line: 2 },
          ],
        },
      ],
      [],
    );
    const dupLink = snapshot(
      [{ path: 'docs/a.md', anchors: [] }],
      [
        { id: 'same-l', sourcePath: 'docs/a.md', line: 1, destination: '#x' },
        { id: 'same-l', sourcePath: 'docs/a.md', line: 2, destination: '#y' },
      ],
    );
    const oversizedAnchors = snapshot(
      [
        {
          path: 'docs/a.md',
          anchors: Array.from({ length: 1001 }, (_, i) => ({
            headingId: `h-${i}`,
            anchorId: `a-${i}`,
            line: i + 1,
          })),
        },
      ],
      [],
    );

    expect(() => detectDocAnchorRetargeting({ base: dupHeading, head: clean })).toThrow(
      'invalid normalized input',
    );
    expect(() => detectDocAnchorRetargeting({ base: clean, head: dupLink })).toThrow(
      'invalid normalized input',
    );
    expect(() => detectDocAnchorRetargeting({ base: oversizedAnchors, head: clean })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      detectDocAnchorRetargeting({
        base: snapshot(
          [{ path: 'docs/a.md', anchors: [{ headingId: 'h', anchorId: 'a', line: 0 }] }],
          [],
        ),
        head: clean,
      }),
    ).toThrow('invalid normalized input');
  });
});

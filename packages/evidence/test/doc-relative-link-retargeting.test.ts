import { describe, expect, it } from 'vitest';
import { detectDocRelativeLinkRetargeting } from '../src/doc-relative-link-retargeting.js';

const file = (documentId: string, path: string) => ({ documentId, path });
const link = (
  linkId: string,
  sourceDocumentId: string,
  sourcePath: string,
  destination: string,
  line = 7,
) => ({ linkId, sourceDocumentId, sourcePath, destination, line });

describe('relative documentation link retargeting', () => {
  it('detects a different existing file at the same relative destination', () => {
    const result = detectDocRelativeLinkRetargeting({
      base: {
        files: [file('source', 'docs/start.md'), file('guide', 'docs/guide.md')],
        links: [link('link', 'source', 'docs/start.md', 'guide.md', 12)],
      },
      head: {
        files: [
          file('source', 'archive/start.md'),
          file('guide', 'docs/guide.md'),
          file('other', 'archive/guide.md'),
        ],
        links: [link('link', 'source', 'archive/start.md', 'guide.md', 19)],
      },
    });
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          status: 'retargeted',
          reason: 'different-document',
          linkId: 'link',
          sourcePath: 'archive/start.md',
          line: 19,
          destinationPath: 'archive/guide.md',
          previousDocumentId: 'guide',
          currentDocumentId: 'other',
        },
      ],
    });
  });

  it('distinguishes a moved target from a different file occupying its old path', () => {
    const result = detectDocRelativeLinkRetargeting({
      base: {
        files: [file('source', 'docs/start.md'), file('guide', 'docs/guide.md')],
        links: [link('link', 'source', 'docs/start.md', 'guide.md')],
      },
      head: {
        files: [
          file('source', 'docs/start.md'),
          file('guide', 'reference/guide.md'),
          file('replacement', 'docs/guide.md'),
        ],
        links: [link('link', 'source', 'docs/start.md', 'guide.md')],
      },
    });
    expect(result.diagnostics).toMatchObject([
      { status: 'retargeted', reason: 'target-moved', previousDocumentId: 'guide' },
    ]);
  });

  it('tracks identical text by link identity across directories and moved subtrees', () => {
    const result = detectDocRelativeLinkRetargeting({
      base: {
        files: [
          file('a-source', 'docs/a/start.md'),
          file('a-target', 'docs/a/guide.md'),
          file('b-source', 'docs/b/start.md'),
          file('b-target', 'docs/b/guide.md'),
        ],
        links: [
          link('a-link', 'a-source', 'docs/a/start.md', 'guide.md'),
          link('b-link', 'b-source', 'docs/b/start.md', 'guide.md'),
        ],
      },
      head: {
        files: [
          file('a-source', 'archive/a/start.md'),
          file('a-target', 'archive/a/reference.md'),
          file('b-source', 'docs/b/start.md'),
          file('b-target', 'docs/b/guide.md'),
          file('occupant', 'archive/a/guide.md'),
        ],
        links: [
          link('a-link', 'a-source', 'archive/a/start.md', 'guide.md'),
          link('b-link', 'b-source', 'docs/b/start.md', 'guide.md'),
        ],
      },
    });
    expect(result.diagnostics).toMatchObject([
      { linkId: 'a-link', reason: 'target-moved', sourcePath: 'archive/a/start.md' },
    ]);
  });

  it('resolves parent segments and ignores fragments on retained target files', () => {
    const result = detectDocRelativeLinkRetargeting({
      base: {
        files: [file('source', 'docs/a/start.md'), file('target', 'docs/guide.md')],
        links: [link('link', 'source', 'docs/a/start.md', '../../docs/guide.md#intro')],
      },
      head: {
        files: [file('source', 'docs/a/start.md'), file('target', 'docs/guide.md')],
        links: [link('link', 'source', 'docs/a/start.md', '../../docs/guide.md#new-anchor')],
      },
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('leaves missing targets and unrelated external links out of comparison', () => {
    const snapshot = {
      files: [file('source', 'docs/start.md')],
      links: [
        link('missing', 'source', 'docs/start.md', 'gone.md'),
        link('external', 'source', 'docs/start.md', 'https://example.test/a'),
      ],
    };
    expect(detectDocRelativeLinkRetargeting({ base: snapshot, head: snapshot }).diagnostics).toEqual(
      [],
    );
  });

  it('keeps unknown identity mappings inconclusive and preserves head static source locations', () => {
    const result = detectDocRelativeLinkRetargeting({
      base: {
        files: [file('source', 'docs/start.md'), file('old-target', 'docs/guide.md')],
        links: [link('link', 'source', 'docs/start.md', 'guide.md')],
      },
      head: {
        files: [file('source', 'docs/start.md'), file('new-target', 'docs/guide.md')],
        links: [link('link', 'source', 'docs/start.md', 'guide.md', 42)],
      },
    });
    expect(result.diagnostics[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unknown-document-mapping',
      linkId: 'link',
      sourcePath: 'docs/start.md',
      line: 42,
    });
    expect(result.evidenceLevel).toBe('static_tool');
  });
});

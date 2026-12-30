import { describe, expect, it } from 'vitest';
import {
  compareDocNavigationOrphans,
  type DocNavigationSnapshot,
} from '../src/doc-navigation-orphans.js';

const file = (path: string) => ({ path, anchors: [] as string[] });
const link = (sourcePath: string, destination: string, line = 1) => ({
  sourcePath,
  destination,
  line,
});
const snapshot = (
  files: string[],
  links: ReturnType<typeof link>[],
  roots = ['docs/index.md'],
) => ({
  complete: true,
  rootScope: 'public-docs-v1',
  roots,
  files: files.map(file),
  links,
});
const compare = (before: DocNavigationSnapshot, after: DocNavigationSnapshot) =>
  compareDocNavigationOrphans({ before, after });

describe('documentation navigation orphan comparison', () => {
  it('reports a retained page that loses its last route, including a deterministic former path', () => {
    const before = snapshot(
      ['docs/index.md', 'docs/guide.md', 'docs/topic.md'],
      [link('docs/index.md', 'guide.md'), link('docs/guide.md', 'topic.md')],
    );
    const after = snapshot(['docs/index.md', 'docs/guide.md', 'docs/topic.md'], []);
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'new-orphan',
          path: 'docs/guide.md',
          formerPath: ['docs/index.md', 'docs/guide.md'],
        },
        {
          code: 'new-orphan',
          path: 'docs/topic.md',
          formerPath: ['docs/index.md', 'docs/guide.md', 'docs/topic.md'],
        },
      ],
    });
  });

  it('keeps pages reachable through an alternative root route and ignores already orphaned pages', () => {
    const before = snapshot(
      ['docs/index.md', 'docs/guide.md', 'docs/other.md', 'docs/old.md'],
      [
        link('docs/index.md', 'guide.md'),
        link('docs/index.md', 'other.md'),
        link('docs/other.md', 'guide.md'),
      ],
      ['docs/index.md', 'docs/other.md'],
    );
    const after = snapshot(
      ['docs/index.md', 'docs/guide.md', 'docs/other.md', 'docs/old.md'],
      [link('docs/index.md', 'other.md'), link('docs/other.md', 'guide.md')],
      ['docs/index.md', 'docs/other.md'],
    );
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('handles disconnected cycles without calling them reachable', () => {
    const before = snapshot(
      ['docs/index.md', 'docs/a.md', 'docs/b.md'],
      [link('docs/a.md', 'b.md'), link('docs/b.md', 'a.md')],
    );
    const after = snapshot(['docs/index.md', 'docs/a.md', 'docs/b.md'], []);
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('distinguishes missing files and broken fragments and ignores external links', () => {
    const current = snapshot(
      ['docs/index.md', 'docs/page.md'],
      [
        link('docs/index.md', 'missing.md'),
        link('docs/index.md', 'page.md#absent'),
        link('docs/index.md', 'https://example.test/x'),
      ],
    );
    expect(compare(current, current).diagnostics).toEqual([
      { code: 'missing-file', sourcePath: 'docs/index.md', line: 1 },
      { code: 'missing-anchor', sourcePath: 'docs/index.md', line: 1 },
    ]);
  });

  it('keeps links with unknown anchors in both reachability graphs', () => {
    const base = snapshot(['docs/index.md', 'docs/guide.md', 'docs/topic.md'], []);
    const files = [file('docs/index.md'), { path: 'docs/guide.md' }, file('docs/topic.md')];
    const before = {
      ...base,
      files,
      links: [link('docs/index.md', 'guide.md#intro'), link('docs/guide.md', 'topic.md')],
    };
    const after = { ...before, links: [link('docs/index.md', 'guide.md#other')] };
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'new-orphan',
        path: 'docs/topic.md',
        formerPath: ['docs/index.md', 'docs/guide.md', 'docs/topic.md'],
      },
      { code: 'unknown-anchors', sourcePath: 'docs/index.md', line: 1 },
    ]);
    expect(
      compare({ ...before, links: [link('docs/index.md', 'guide.md')] }, after).diagnostics,
    ).toEqual([{ code: 'unknown-anchors', sourcePath: 'docs/index.md', line: 1 }]);
  });

  it('is inconclusive for a missing root, incomplete extraction, or root scope mismatch', () => {
    const good = snapshot(['docs/index.md', 'docs/page.md'], []);
    expect(compare(good, snapshot(['docs/page.md'], [])).status).toBe('inconclusive');
    expect(compare(good, { ...good, complete: false }).status).toBe('inconclusive');
    expect(compare(good, { ...good, rootScope: 'other' }).status).toBe('inconclusive');
  });
});

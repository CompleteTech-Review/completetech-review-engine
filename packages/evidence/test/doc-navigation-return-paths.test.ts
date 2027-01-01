import { describe, expect, it } from 'vitest';
import { compareDocNavigationReturnPaths } from '../src/doc-navigation-return-paths.js';

const snapshot = (
  complete: boolean,
  pages: { path: string; sectionId: string }[],
  links: { sourcePath: string; targetPath: string }[],
) => ({ complete, guideRoots: [{ path: 'guide.md', sectionId: 'guide' }], pages, links });

describe('documentation navigation return paths', () => {
  it('groups pages whose sidebar return route was removed and keeps a deterministic former path', () => {
    const result = compareDocNavigationReturnPaths({
      base: snapshot(
        true,
        [
          { path: 'guide.md', sectionId: 'guide' },
          { path: 'section/start.md', sectionId: 'alpha' },
          { path: 'section/deep.md', sectionId: 'alpha' },
        ],
        [
          { sourcePath: 'guide.md', targetPath: 'section/start.md' },
          { sourcePath: 'section/start.md', targetPath: 'section/deep.md' },
          { sourcePath: 'section/start.md', targetPath: 'guide.md' },
          { sourcePath: 'section/deep.md', targetPath: 'section/start.md' },
        ],
      ),
      head: snapshot(
        true,
        [
          { path: 'guide.md', sectionId: 'guide' },
          { path: 'section/start.md', sectionId: 'alpha' },
          { path: 'section/deep.md', sectionId: 'alpha' },
        ],
        [
          { sourcePath: 'guide.md', targetPath: 'section/start.md' },
          { sourcePath: 'section/start.md', targetPath: 'section/deep.md' },
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        sectionId: 'alpha',
        pages: ['section/deep.md', 'section/start.md'],
        example: {
          pagePath: 'section/deep.md',
          returnPath: ['section/deep.md', 'section/start.md', 'guide.md'],
        },
      },
    ]);
  });

  it('does not report when another section supplies a return route', () => {
    const base = snapshot(
      true,
      [
        { path: 'guide.md', sectionId: 'guide' },
        { path: 'a.md', sectionId: 'alpha' },
        { path: 'b.md', sectionId: 'beta' },
      ],
      [
        { sourcePath: 'guide.md', targetPath: 'a.md' },
        { sourcePath: 'a.md', targetPath: 'guide.md' },
        { sourcePath: 'guide.md', targetPath: 'b.md' },
        { sourcePath: 'b.md', targetPath: 'guide.md' },
      ],
    );
    const head = snapshot(
      true,
      [
        { path: 'guide.md', sectionId: 'guide' },
        { path: 'a.md', sectionId: 'alpha' },
        { path: 'b.md', sectionId: 'beta' },
      ],
      [
        { sourcePath: 'guide.md', targetPath: 'a.md' },
        { sourcePath: 'guide.md', targetPath: 'b.md' },
        { sourcePath: 'a.md', targetPath: 'b.md' },
        { sourcePath: 'b.md', targetPath: 'a.md' },
        { sourcePath: 'b.md', targetPath: 'guide.md' },
      ],
    );

    expect(compareDocNavigationReturnPaths({ base, head }).diagnostics).toEqual([]);
  });

  it('does not treat an isolated cycle or fragment-only self links as a route to the guide', () => {
    const base = snapshot(
      true,
      [
        { path: 'guide.md', sectionId: 'guide' },
        { path: 'a.md', sectionId: 'alpha' },
        { path: 'b.md', sectionId: 'alpha' },
      ],
      [
        { sourcePath: 'guide.md', targetPath: 'a.md' },
        { sourcePath: 'a.md', targetPath: 'guide.md' },
      ],
    );
    const head = snapshot(
      true,
      [
        { path: 'guide.md', sectionId: 'guide' },
        { path: 'a.md', sectionId: 'alpha' },
        { path: 'b.md', sectionId: 'alpha' },
      ],
      [
        { sourcePath: 'guide.md', targetPath: 'a.md' },
        { sourcePath: 'a.md', targetPath: 'a.md' },
        { sourcePath: 'a.md', targetPath: 'b.md' },
        { sourcePath: 'b.md', targetPath: 'a.md' },
      ],
    );

    expect(compareDocNavigationReturnPaths({ base, head }).diagnostics[0]).toMatchObject({
      sectionId: 'alpha',
      pages: ['a.md'],
    });
  });

  it('ignores pages that were unreachable before or are unreachable from the guide now', () => {
    const base = snapshot(
      true,
      [
        { path: 'guide.md', sectionId: 'guide' },
        { path: 'a.md', sectionId: 'alpha' },
        { path: 'orphan.md', sectionId: 'alpha' },
      ],
      [
        { sourcePath: 'guide.md', targetPath: 'a.md' },
        { sourcePath: 'a.md', targetPath: 'guide.md' },
        { sourcePath: 'orphan.md', targetPath: 'guide.md' },
      ],
    );
    const head = snapshot(
      true,
      [
        { path: 'guide.md', sectionId: 'guide' },
        { path: 'a.md', sectionId: 'alpha' },
        { path: 'orphan.md', sectionId: 'alpha' },
      ],
      [{ sourcePath: 'orphan.md', targetPath: 'guide.md' }],
    );

    expect(compareDocNavigationReturnPaths({ base, head }).diagnostics).toEqual([]);
  });

  it('does not make a claim when either navigation inventory is incomplete', () => {
    const complete = snapshot(
      true,
      [
        { path: 'guide.md', sectionId: 'guide' },
        { path: 'a.md', sectionId: 'alpha' },
      ],
      [
        { sourcePath: 'guide.md', targetPath: 'a.md' },
        { sourcePath: 'a.md', targetPath: 'guide.md' },
      ],
    );
    const incomplete = {
      ...complete,
      complete: false,
      links: [{ sourcePath: 'guide.md', targetPath: 'a.md' }],
    };

    expect(
      compareDocNavigationReturnPaths({ base: complete, head: incomplete }).diagnostics,
    ).toEqual([]);
    expect(
      compareDocNavigationReturnPaths({ base: incomplete, head: complete }).diagnostics,
    ).toEqual([]);
  });
});

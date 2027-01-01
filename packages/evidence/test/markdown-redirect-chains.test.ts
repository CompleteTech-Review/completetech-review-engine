import { describe, expect, it } from 'vitest';
import { resolveMarkdownRedirectChains } from '../src/markdown-redirect-chains.js';

const files = [
  { path: 'docs/start.md', anchors: ['intro', 'new', 'final'] },
  { path: 'docs/current.md', anchors: ['new', 'final'] },
  { path: 'docs/archive.md', anchors: ['final'] },
];
const route = (route: string, filePath: string) => ({ route, filePath });
const redirect = (from: string, to: string) => ({ from, to });
const link = (
  destination: string,
  sourcePath = 'docs/start.md',
  line = 4,
  sourceRoute = sourcePath,
) => ({
  sourcePath,
  sourceRoute,
  line,
  destination,
});
const resolve = (overrides: Record<string, unknown> = {}) =>
  resolveMarkdownRedirectChains({
    complete: true,
    files,
    routes: [route('docs/start.md', 'docs/start.md'), route('docs/current.md', 'docs/current.md')],
    redirects: [],
    links: [link('current.md#new')],
    ...overrides,
  } as Parameters<typeof resolveMarkdownRedirectChains>[0]);

describe('bounded Markdown redirect chains', () => {
  it('resolves links against their explicit source routes, including aliases and fragments', () => {
    expect(
      resolve({
        files: [
          { path: 'content/start.md', anchors: ['intro'] },
          { path: 'content/target.md', anchors: ['end'] },
          { path: 'other/target.md', anchors: ['other'] },
        ],
        routes: [
          route('guide/start', 'content/start.md'),
          route('alternate/start', 'content/start.md'),
          route('guide/target', 'content/target.md'),
          route('alternate/target', 'other/target.md'),
        ],
        links: [
          link('target#end', 'content/start.md', 1, 'guide/start'),
          link('#intro', 'content/start.md', 2, 'guide/start'),
          link('target#other', 'content/start.md', 3, 'alternate/start'),
          link('#missing', 'content/start.md', 4, 'guide/start'),
        ],
      }).diagnostics,
    ).toEqual([{ code: 'missing-anchor', sourcePath: 'content/start.md', line: 4 }]);
    expect(() =>
      resolve({ links: [link('#intro', 'docs/start.md', 1, 'docs/current.md')] }),
    ).toThrow('invalid normalized input');
    expect(() => resolve({ links: [link('#intro', 'docs/start.md', 1, '../bad')] })).toThrow(
      'invalid normalized input',
    );
  });

  it('checks long Unicode anchors without revalidating an expanded destination', () => {
    const anchor = 'é'.repeat(400);
    expect(
      resolve({
        files: [files[0], { path: 'docs/current.md', anchors: [anchor] }],
        links: [link(`current.md#${anchor}`), link('current.md#missing', 'docs/start.md', 5)],
      }).diagnostics,
    ).toEqual([{ code: 'missing-anchor', sourcePath: 'docs/start.md', line: 5 }]);
  });

  it('resolves multi-hop routes and checks the final target fragment', () => {
    const result = resolve({
      routes: [route('docs/archive.md', 'docs/archive.md')],
      redirects: [redirect('docs/old.md', 'current.md'), redirect('docs/current.md', 'archive.md')],
      links: [link('old.md#final')],
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      diagnostics: [],
    });
  });

  it('reports a reachable cycle for each source location', () => {
    const result = resolve({
      redirects: [redirect('docs/a.md', 'b.md'), redirect('docs/b.md', 'a.md')],
      links: [link('a.md', 'docs/start.md', 3), link('a.md', 'docs/current.md', 9)],
    });
    expect(result.diagnostics).toEqual([
      { code: 'redirect-cycle', sourcePath: 'docs/start.md', line: 3 },
      { code: 'redirect-cycle', sourcePath: 'docs/current.md', line: 9 },
    ]);
  });

  it('separates conflicting redirects, dangling destinations and incomplete inventories', () => {
    expect(
      resolve({
        redirects: [
          redirect('docs/conflict.md', 'current.md'),
          redirect('docs/conflict.md', 'archive.md'),
          redirect('docs/dangling.md', 'absent.md'),
        ],
        links: [link('conflict.md'), link('dangling.md')],
      }).diagnostics,
    ).toEqual([
      { code: 'conflicting-redirect', sourcePath: 'docs/start.md', line: 4 },
      { code: 'dangling-destination', sourcePath: 'docs/start.md', line: 4 },
    ]);
    expect(
      resolve({ complete: false, routes: [], links: [link('unknown.md')] }).diagnostics,
    ).toEqual([{ code: 'unresolved-inventory', sourcePath: 'docs/start.md', line: 4 }]);
  });

  it('retains a source fragment when redirects omit one and lets a redirect fragment override it', () => {
    const redirects = [
      redirect('docs/retained.md', 'current.md'),
      redirect('docs/overridden.md', 'current.md#x'),
    ];
    expect(
      resolve({
        redirects,
        links: [link('retained.md#new'), link('overridden.md#missing')],
      }).diagnostics,
    ).toEqual([{ code: 'missing-anchor', sourcePath: 'docs/start.md', line: 4 }]);
  });

  it('reports missing anchors and unknown anchor metadata after redirect resolution', () => {
    expect(
      resolve({
        links: [link('old.md#missing'), link('unknown.md#x', 'docs/current.md', 8)],
        files: [...files, { path: 'docs/unknown.md' }],
        routes: [
          route('docs/archive.md', 'docs/archive.md'),
          route('docs/unknown.md', 'docs/unknown.md'),
        ],
        redirects: [redirect('docs/old.md', 'archive.md')],
      }).diagnostics,
    ).toEqual([
      { code: 'missing-anchor', sourcePath: 'docs/start.md', line: 4 },
      { code: 'unknown-anchors', sourcePath: 'docs/current.md', line: 8 },
    ]);
  });

  it('stops chains beyond the hop limit and rejects malformed bounded input', () => {
    const redirects = Array.from({ length: 17 }, (_, index) =>
      redirect(`docs/r${index}.md`, `r${index + 1}.md`),
    );
    expect(resolve({ redirects, links: [link('r0.md')] }).diagnostics).toEqual([
      { code: 'redirect-depth-exceeded', sourcePath: 'docs/start.md', line: 4 },
    ]);
    expect(() => resolve({ links: Array(1001).fill(link('x')) })).toThrow(
      'invalid normalized input',
    );
  });
});

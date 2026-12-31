import { describe, expect, it } from 'vitest';
import { detectDocRouteCollisions, type DocRouteSnapshot } from '../src/doc-route-collisions.js';

const file = (path: string, anchors?: string[]) =>
  anchors === undefined ? { path } : { path, anchors };
const route = (route: string, filePath: string) => ({ route, filePath });
const link = (destination: string, line = 7) => ({
  sourcePath: 'docs/start.md',
  sourceRoute: 'guide/start',
  line,
  destination,
});
const snapshot = (overrides: Partial<DocRouteSnapshot> = {}): DocRouteSnapshot => ({
  complete: true,
  files: [file('docs/start.md', ['intro']), file('docs/page.md', ['chosen'])],
  routes: [route('guide/start', 'docs/start.md'), route('guide/page', 'docs/page.md')],
  redirects: [],
  links: [link('page#chosen')],
  ...overrides,
});
const check = (before: DocRouteSnapshot, after: DocRouteSnapshot) =>
  detectDocRouteCollisions({ before, after }).diagnostics;

describe('published documentation route collisions', () => {
  it('reports newly colliding direct pages and explicit directory indexes in stable order', () => {
    const before = snapshot();
    const after = snapshot({
      files: [...before.files, file('docs/guide/index.md', ['other'])],
      routes: [...before.routes, route('guide/page', 'docs/guide/index.md')],
    });
    expect(check(before, after)).toEqual([
      {
        code: 'new-ambiguous-route',
        sourcePath: 'docs/start.md',
        line: 7,
        route: 'guide/page',
        candidates: ['docs/guide/index.md', 'docs/page.md'],
      },
    ]);
  });

  it('does not use a matching fragment to choose one candidate', () => {
    const before = snapshot();
    const after = snapshot({
      files: [...before.files, file('docs/other.md', ['chosen'])],
      routes: [...before.routes, route('guide/page', 'docs/other.md')],
    });
    expect(check(before, after)[0]?.candidates).toEqual(['docs/other.md', 'docs/page.md']);
  });

  it('does not confuse distinct exact routes that share a basename', () => {
    const before = snapshot();
    const after = snapshot({
      files: [...before.files, file('other/page.md', ['chosen'])],
      routes: [...before.routes, route('reference/page', 'other/page.md')],
    });
    expect(check(before, after)).toEqual([]);
  });

  it('deduplicates repeated identical route mappings to the same source file', () => {
    const before = snapshot();
    const after = snapshot({
      routes: [...before.routes, route('guide/page', 'docs/page.md')],
    });
    expect(check(before, after)).toEqual([]);
  });

  it('ignores a collision that was removed in the new snapshot', () => {
    const after = snapshot();
    const before = snapshot({
      files: [...after.files, file('docs/other.md')],
      routes: [...after.routes, route('guide/page', 'docs/other.md')],
    });
    expect(check(before, after)).toEqual([]);
  });

  it('resolves redirects before checking the exact destination route', () => {
    const before = snapshot({ links: [link('old#chosen')] });
    const after = snapshot({
      links: [link('old#chosen')],
      files: [...snapshot().files, file('docs/other.md')],
      routes: [...snapshot().routes, route('guide/page', 'docs/other.md')],
      redirects: [{ from: 'guide/old', to: 'page' }],
    });
    expect(check(before, after)).toEqual([
      {
        code: 'new-ambiguous-route',
        sourcePath: 'docs/start.md',
        line: 7,
        route: 'guide/page',
        candidates: ['docs/other.md', 'docs/page.md'],
      },
    ]);
  });

  it('marks missing destinations unresolved when the route inventory is incomplete', () => {
    const before = snapshot({ complete: false });
    const after = snapshot({ complete: false, links: [link('not-listed', 19)] });
    expect(check(before, after)).toEqual([
      { code: 'unresolved-inventory', sourcePath: 'docs/start.md', line: 19 },
    ]);
  });

  it('rejects duplicate file records and routes to files outside the inventory', () => {
    expect(() =>
      detectDocRouteCollisions({
        before: snapshot(),
        after: snapshot({ files: [file('docs/start.md'), file('docs/start.md')] }),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      detectDocRouteCollisions({
        before: snapshot(),
        after: snapshot({ routes: [route('guide/start', 'missing.md')] }),
      }),
    ).toThrow('invalid normalized input');
  });
});

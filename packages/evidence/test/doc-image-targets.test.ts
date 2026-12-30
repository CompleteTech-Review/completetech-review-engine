import { describe, expect, it } from 'vitest';
import { validateDocImageTargets } from '../src/doc-image-targets.js';

const inventory = {
  complete: true,
  files: [
    { path: 'docs/page.md', kind: 'other' as const },
    { path: 'docs/images/plot.svg', kind: 'image' as const },
    { path: 'docs/images/a b.png', kind: 'image' as const },
    { path: 'docs/images/readme.txt', kind: 'other' as const },
    { path: 'docs/images/maybe.bin', kind: 'unknown' as const },
    { path: 'other/plot.svg', kind: 'image' as const },
  ],
};
const link = (destination: string, line = 8) => ({
  sourcePath: 'docs/page.md',
  line,
  destination,
});
const run = (destinations: string[], complete = true) =>
  validateDocImageTargets({
    inventory: { ...inventory, complete },
    links: destinations.map((destination, index) => link(destination, index + 1)),
  });

describe('documentation image targets', () => {
  it('accepts encoded spaces, SVG fragments, in-repository traversal and exact directories', () => {
    expect(
      run([
        'images/a%20b.png',
        'images/plot.svg#viewBox',
        'guide/../images/plot.svg',
        '../other/plot.svg',
      ]).diagnostics,
    ).toEqual([]);
  });

  it('distinguishes absent files, non-images and unavailable kind data', () => {
    expect(
      run(['images/missing.png', 'images/readme.txt', 'images/maybe.bin']).diagnostics,
    ).toEqual([
      { code: 'missing-file', linkIndex: 0, sourcePath: 'docs/page.md', line: 1 },
      { code: 'non-image-target', linkIndex: 1, sourcePath: 'docs/page.md', line: 2 },
      { code: 'unknown-kind', linkIndex: 2, sourcePath: 'docs/page.md', line: 3 },
    ]);
  });

  it('reports absent targets as inconclusive when the inventory is incomplete', () => {
    expect(run(['images/missing.png'], false).diagnostics).toEqual([
      { code: 'incomplete-inventory', linkIndex: 0, sourcePath: 'docs/page.md', line: 1 },
    ]);
  });

  it('checks self-references against the source path regardless of inventory order', () => {
    const laterPageInventory = {
      complete: true,
      files: [
        { path: 'docs/images/plot.svg', kind: 'image' as const },
        { path: 'docs/page.md', kind: 'other' as const },
      ],
    };
    expect(
      validateDocImageTargets({ inventory: laterPageInventory, links: [link('page.md')] })
        .diagnostics,
    ).toEqual([{ code: 'non-image-target', linkIndex: 0, sourcePath: 'docs/page.md', line: 8 }]);
    expect(
      validateDocImageTargets({
        inventory: {
          complete: true,
          files: [{ path: 'docs/images/plot.svg', kind: 'image' }],
        },
        links: [link('page.md')],
      }).diagnostics,
    ).toEqual([{ code: 'missing-file', linkIndex: 0, sourcePath: 'docs/page.md', line: 8 }]);
  });

  it('ignores external URLs and marks repository escapes invalid', () => {
    expect(
      run(['https://example.test/p.png', '//example.test/p.png', '../../outside.png']).diagnostics,
    ).toEqual([{ code: 'invalid-destination', linkIndex: 2, sourcePath: 'docs/page.md', line: 3 }]);
  });

  it('keeps source positions, fixed codes and bounded deterministic output without destinations', () => {
    const input = {
      inventory,
      links: [link('images/private-name.png?token=secret#part', 42)],
    };
    const result = validateDocImageTargets(input);
    expect(result).toEqual(validateDocImageTargets(input));
    expect(result.diagnostics).toEqual([
      { code: 'missing-file', linkIndex: 0, sourcePath: 'docs/page.md', line: 42 },
    ]);
    expect(JSON.stringify(result)).not.toContain('private-name');
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('rejects malformed and oversized inventories and links', () => {
    for (const input of [
      { inventory: { complete: 'yes', files: [] }, links: [] },
      { inventory: { complete: true, files: [{ path: '../bad.png', kind: 'image' }] }, links: [] },
      { inventory: { complete: true, files: [{ path: 'a.png', kind: 'animated' }] }, links: [] },
      { inventory: { complete: true, files: [] }, links: [link('x', 0)] },
      { inventory: { complete: true, files: [] }, links: Array(1001).fill(link('x')) },
      { inventory: { complete: true, files: Array(1001).fill({ path: 'a.png' }) }, links: [] },
    ]) {
      expect(() => validateDocImageTargets(input as never)).toThrow('invalid normalized input');
    }
  });
});

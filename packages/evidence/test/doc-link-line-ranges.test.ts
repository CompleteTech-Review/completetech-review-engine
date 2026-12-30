import { describe, expect, it } from 'vitest';
import { validateDocLinkLineRanges } from '../src/doc-link-line-ranges.js';

const files = [
  { path: 'docs/guide.md', kind: 'markdown', lineCount: 20 },
  { path: 'src/empty.ts', kind: 'typescript', lineCount: 0 },
  { path: 'src/unknown.ts', kind: 'typescript' },
];
const link = (destination: string, sourcePath = 'docs/guide.md') => ({
  sourcePath,
  sourceLine: 9,
  destination,
});
const run = (destinations: string[], inventory = files, inventoryComplete = true) =>
  validateDocLinkLineRanges({
    files: inventory,
    links: destinations.map((destination) => link(destination)),
    inventoryComplete,
  });

describe('documentation source line ranges', () => {
  it('resolves relative targets, accepts the final line and ignores heading fragments and external links', () => {
    expect(
      run([
        '#L20',
        '../src/empty.ts#L1',
        '../src/unknown.ts#L1',
        '#overview',
        'https://example.test/a#L999',
      ]).diagnostics,
    ).toEqual([
      {
        code: 'out-of-range',
        linkIndex: 1,
        sourcePath: 'docs/guide.md',
        sourceLine: 9,
        targetPath: 'src/empty.ts',
      },
      {
        code: 'line-count-unavailable',
        linkIndex: 2,
        sourcePath: 'docs/guide.md',
        sourceLine: 9,
        targetPath: 'src/unknown.ts',
      },
    ]);
  });

  it('checks single lines and ranges against the exact supplied revision count', () => {
    expect(run(['#L20', '#L20-L20', '#L21', '#L18-L21']).diagnostics).toEqual([
      {
        code: 'out-of-range',
        linkIndex: 2,
        sourcePath: 'docs/guide.md',
        sourceLine: 9,
        targetPath: 'docs/guide.md',
      },
      {
        code: 'out-of-range',
        linkIndex: 3,
        sourcePath: 'docs/guide.md',
        sourceLine: 9,
        targetPath: 'docs/guide.md',
      },
    ]);
    expect(
      run(['#L10-L12'], [{ path: 'docs/guide.md', kind: 'markdown', lineCount: 11 }])
        .diagnostics[0],
    ).toMatchObject({ code: 'out-of-range', sourcePath: 'docs/guide.md', sourceLine: 9 });
  });

  it('reports reversed, malformed and unsafe coordinates without accepting partial numbers', () => {
    expect(
      run(['#L8-L2', '#L0', '#L9007199254740992', '#L4-Lx', '#L-1']).diagnostics.map(
        ({ code }) => code,
      ),
    ).toEqual([
      'reversed-range',
      'invalid-reference',
      'invalid-reference',
      'invalid-reference',
      'invalid-reference',
    ]);
  });

  it('preserves repeated source locations and distinguishes incomplete inventories from missing targets', () => {
    const links = [link('../absent.ts#L1'), link('../absent.ts#L1')];
    expect(
      validateDocLinkLineRanges({ files, links, inventoryComplete: false }).diagnostics,
    ).toEqual([
      {
        code: 'inventory-incomplete',
        linkIndex: 0,
        sourcePath: 'docs/guide.md',
        sourceLine: 9,
        targetPath: 'absent.ts',
      },
      {
        code: 'inventory-incomplete',
        linkIndex: 1,
        sourcePath: 'docs/guide.md',
        sourceLine: 9,
        targetPath: 'absent.ts',
      },
    ]);
    expect(run(['../absent.ts#L1']).diagnostics[0]).toMatchObject({ code: 'target-missing' });
  });

  it('rejects malformed and oversized inventories and link coordinates', () => {
    for (const input of [
      {
        files: [{ path: 'docs/a.md', kind: 'markdown', lineCount: -1 }],
        links: [],
        inventoryComplete: true,
      },
      { files, links: [link('#L1', 'missing.md')], inventoryComplete: true },
      { files, links: Array.from({ length: 1001 }, () => link('#L1')), inventoryComplete: true },
      {
        files: Array.from({ length: 1001 }, (_, i) => ({
          path: `f${i}`,
          kind: 'text',
          lineCount: 1,
        })),
        links: [],
        inventoryComplete: true,
      },
      {
        files,
        links: [{ ...link('#L1'), sourceLine: Number.MAX_SAFE_INTEGER + 1 }],
        inventoryComplete: true,
      },
    ]) {
      expect(() => validateDocLinkLineRanges(input as never)).toThrow('invalid normalized input');
    }
  });
});

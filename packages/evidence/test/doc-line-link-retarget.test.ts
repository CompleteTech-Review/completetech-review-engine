import { describe, expect, it } from 'vitest';
import {
  detectDocLineLinkRetargeting,
  type DocLineRetargetSnapshot,
} from '../src/doc-line-link-retarget.js';

const make = (
  declarations: DocLineRetargetSnapshot['files'][number]['declarations'],
  destination = '../src/api.ts#L10-L14',
  lineCount: number | null = 40,
  declarationsKnown = true,
): DocLineRetargetSnapshot => ({
  inventoryComplete: true,
  files: [
    { path: 'docs/guide.md', lineCount: 10, declarations: [] },
    {
      path: 'src/api.ts',
      ...(lineCount === null ? {} : { lineCount }),
      ...(declarationsKnown && declarations !== undefined ? { declarations } : {}),
    },
  ],
  links: [{ occurrenceId: 'api-link', sourcePath: 'docs/guide.md', sourceLine: 4, destination }],
});

const span = (declarationId: string, startLine: number, endLine: number) => ({
  declarationId,
  startLine,
  endLine,
});

describe('documentation source line link retargeting', () => {
  it('detects an unchanged in-bounds range that now resolves to an inserted declaration', () => {
    const result = detectDocLineLinkRetargeting({
      base: make([span('get-user', 8, 16)]),
      head: make([span('new-helper', 8, 16), span('get-user', 18, 26)]),
    });
    expect(result.diagnostics).toEqual([
      {
        status: 'retargeted',
        occurrenceId: 'api-link',
        sourcePath: 'docs/guide.md',
        sourceLine: 4,
        targetPath: 'src/api.ts',
        startLine: 10,
        endLine: 14,
        previousDeclaration: { declarationId: 'get-user', startLine: 8, endLine: 16 },
        currentDeclaration: { declarationId: 'new-helper', startLine: 8, endLine: 16 },
      },
    ]);
  });

  it('ignores a link updated to follow moved code and unchanged declaration identities', () => {
    const updated = detectDocLineLinkRetargeting({
      base: make([span('get-user', 8, 16)]),
      head: make([span('get-user', 18, 26)], '../src/api.ts#L20-L24'),
    });
    const stable = detectDocLineLinkRetargeting({
      base: make([span('get-user', 8, 16)]),
      head: make([span('get-user', 8, 16)]),
    });
    expect(updated.diagnostics).toEqual([]);
    expect(stable.diagnostics).toEqual([]);
  });

  it('marks partial overlaps and nested declaration ambiguity inconclusive', () => {
    const partial = detectDocLineLinkRetargeting({
      base: make([span('base', 8, 16)]),
      head: make([span('outer', 8, 16), span('overlap', 13, 20)]),
    });
    const nested = detectDocLineLinkRetargeting({
      base: make([span('base', 8, 16)]),
      head: make([span('outer', 7, 20), span('inner', 9, 15)]),
    });
    expect(partial.diagnostics).toMatchObject([
      { status: 'inconclusive', reason: 'partial-overlap' },
    ]);
    expect(nested.diagnostics).toMatchObject([
      { status: 'inconclusive', reason: 'ambiguous-declarations' },
    ]);
  });

  it('marks unknown line counts and incomplete declaration inventories inconclusive', () => {
    const unavailable = detectDocLineLinkRetargeting({
      base: make([span('old', 8, 16)]),
      head: make([span('new', 8, 16)], undefined, null),
    });
    const incomplete = detectDocLineLinkRetargeting({
      base: make([span('old', 8, 16)]),
      head: make(undefined, undefined, 40, false),
    });
    expect(unavailable.diagnostics).toMatchObject([
      { status: 'inconclusive', reason: 'line-count-unavailable' },
    ]);
    expect(incomplete.diagnostics).toMatchObject([
      { status: 'inconclusive', reason: 'declarations-incomplete' },
    ]);
  });

  it('resolves the same numbered range independently in different target files', () => {
    const base = make([span('base-id', 8, 16)]);
    const head: DocLineRetargetSnapshot = {
      ...make([span('head-id', 8, 16)]),
      files: [
        ...make([span('head-id', 8, 16)]).files,
        { path: 'src/other.ts', lineCount: 40, declarations: [span('other-id', 8, 16)] },
      ],
      links: [
        {
          occurrenceId: 'api-link',
          sourcePath: 'docs/guide.md',
          sourceLine: 4,
          destination: '../src/other.ts#L10-L14',
        },
      ],
    };
    expect(detectDocLineLinkRetargeting({ base, head }).diagnostics).toEqual([]);
  });
});

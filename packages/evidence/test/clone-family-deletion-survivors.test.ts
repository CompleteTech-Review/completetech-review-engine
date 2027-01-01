import { describe, expect, it } from 'vitest';
import {
  detectCloneFamilyDeletionSurvivors,
  type CloneFamilyDeletionSnapshot,
} from '../src/clone-family-deletion-survivors.js';
import type { CloneBlock, ClonePair } from '../src/clone-block-evidence.js';
import type { ChangedFile } from '../src/changed-lines.js';

const provenance = { toolName: 'jscpd', toolVersion: '4.0.5', tier: 0 as const };
const block = (path: string, start = 10, end = 19): CloneBlock => ({ path, start, end });
const files = (paths: readonly string[]) => ({ complete: true as const, files: paths });
function snapshot(
  pairs: readonly ClonePair[],
  paths: readonly string[],
  observedBlocks: readonly CloneBlock[] = [],
  overrides: Partial<CloneFamilyDeletionSnapshot> = {},
): CloneFamilyDeletionSnapshot {
  return {
    complete: true,
    pairs,
    files: files(paths),
    observedBlocks,
    provenance,
    origin: 'executed',
    ...overrides,
  };
}
const touched = (path: string, start = 10, end = 19): ChangedFile[] => [
  { path, lines: [{ start, end }] },
];

describe('clone family deletion survivors', () => {
  it('reports a changed deletion once with surviving file ranges from the prior family', () => {
    const removed = block('src/removed.ts');
    const survivorA = block('src/a.ts');
    const survivorB = block('src/b.ts', 30, 39);
    const base = snapshot(
      [
        { first: removed, second: survivorA },
        { first: removed, second: survivorB },
        { first: survivorA, second: survivorB },
      ],
      ['src/removed.ts', 'src/a.ts', 'src/b.ts'],
    );
    const head = snapshot([], ['src/a.ts', 'src/b.ts'], [survivorA, survivorB]);

    expect(
      detectCloneFamilyDeletionSurvivors({ base, head, changedBaseFiles: touched(removed.path) }),
    ).toMatchObject({
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'clone-family-deletion-survivors',
          removedBlocks: [removed],
          survivors: [survivorA, survivorB],
        },
      ],
    });
  });

  it('uses explicit identity for moved blocks and preserves head line offsets', () => {
    const removed = block('src/removed.ts');
    const movedBase = block('src/old.ts', 10, 19);
    const movedHead = block('src/new.ts', 80, 89);
    const base = snapshot(
      [{ first: removed, second: movedBase }],
      ['src/removed.ts', 'src/old.ts'],
    );
    const head = snapshot([], ['src/new.ts'], [movedHead]);
    expect(
      detectCloneFamilyDeletionSurvivors({
        base,
        head,
        changedBaseFiles: touched(removed.path),
        correspondences: [{ base: movedBase, head: movedHead }],
      }).diagnostics[0]?.survivors,
    ).toEqual([movedHead]);
  });

  it('does not infer deletion from a clone falling below the detector threshold', () => {
    const a = block('src/a.ts');
    const b = block('src/b.ts');
    const base = snapshot([{ first: a, second: b }], ['src/a.ts', 'src/b.ts']);
    const head = snapshot([], ['src/a.ts', 'src/b.ts']);
    expect(
      detectCloneFamilyDeletionSurvivors({ base, head, changedBaseFiles: touched(a.path) })
        .diagnostics,
    ).toEqual([]);
  });

  it('requires changed range proof and ignores a removed member outside changed hunks', () => {
    const a = block('src/a.ts');
    const b = block('src/b.ts');
    const base = snapshot([{ first: a, second: b }], ['src/a.ts', 'src/b.ts']);
    const head = snapshot([], ['src/b.ts'], [b]);
    expect(
      detectCloneFamilyDeletionSurvivors({
        base,
        head,
        changedBaseFiles: [{ path: a.path, lines: [{ start: 40, end: 50 }] }],
      }).diagnostics,
    ).toEqual([]);
  });

  it('requires explicit identity when an apparent survivor intersects a changed hunk', () => {
    const a = block('src/a.ts');
    const b = block('src/b.ts');
    const base = snapshot([{ first: a, second: b }], ['src/a.ts', 'src/b.ts']);
    const head = snapshot([], ['src/b.ts'], [b]);
    const changedBaseFiles = [
      { path: a.path, lines: [{ start: 10, end: 19 }] },
      { path: b.path, lines: [{ start: 10, end: 19 }] },
    ];
    expect(
      detectCloneFamilyDeletionSurvivors({ base, head, changedBaseFiles }).diagnostics,
    ).toEqual([]);
    expect(
      detectCloneFamilyDeletionSurvivors({
        base,
        head,
        changedBaseFiles,
        correspondences: [{ base: b, head: b }],
      }).diagnostics[0]?.survivors,
    ).toEqual([b]);
  });

  it('deduplicates overlapping pairs and emits nothing for a wholly deleted family', () => {
    const a = block('src/a.ts');
    const b = block('src/b.ts');
    const c = block('src/c.ts');
    const base = snapshot(
      [
        { first: a, second: b },
        { first: b, second: a },
        { first: a, second: c },
      ],
      ['src/a.ts', 'src/b.ts', 'src/c.ts'],
    );
    const result = detectCloneFamilyDeletionSurvivors({
      base,
      head: snapshot([], [], []),
      changedBaseFiles: [
        { path: a.path, lines: [{ start: 10, end: 12 }] },
        { path: b.path, lines: [{ start: 10, end: 19 }] },
        { path: c.path, lines: [{ start: 10, end: 19 }] },
      ],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects incomplete inventories and correspondence identity conflicts', () => {
    const a = block('src/a.ts');
    const b = block('src/b.ts');
    const c = block('src/c.ts');
    const base = snapshot([{ first: a, second: b }], ['src/a.ts', 'src/b.ts']);
    const head = snapshot([], ['src/c.ts'], [c]);
    expect(() =>
      detectCloneFamilyDeletionSurvivors({
        base,
        head: snapshot([], ['src/b.ts'], [b], { files: { complete: false, files: ['src/b.ts'] } }),
        changedBaseFiles: touched(a.path),
      }),
    ).toThrow('Evidence normalization invalid_input');
    expect(() =>
      detectCloneFamilyDeletionSurvivors({
        base,
        head,
        changedBaseFiles: touched(a.path),
        correspondences: [
          { base: b, head: c },
          { base: b, head: block('src/c.ts', 30, 39) },
        ],
      }),
    ).toThrow('Evidence normalization invalid_input');
  });
});

import { describe, expect, it } from 'vitest';
import {
  CLONE_FAMILY_MAX_CORRESPONDENCES,
  CLONE_FAMILY_MAX_FILES,
  CLONE_FAMILY_MAX_OBSERVED_BLOCKS,
  detectCloneFamilySplits,
  type CloneBlockCorrespondence,
  type CloneFamilySnapshot,
  type CloneFileInventory,
} from '../src/clone-family-split.js';
import type { CloneBlock, ClonePair } from '../src/clone-block-evidence.js';

const provenance = { toolName: 'jscpd', toolVersion: '4.0.5', tier: 0 as const };

function files(paths: readonly string[]): CloneFileInventory {
  return { complete: true, files: paths };
}

function snapshot(
  pairs: readonly ClonePair[],
  inventory: CloneFileInventory,
  overrides: Partial<CloneFamilySnapshot> = {},
): CloneFamilySnapshot {
  return {
    complete: true,
    pairs,
    files: inventory,
    provenance,
    origin: 'executed',
    ...overrides,
  };
}

describe('clone family split', () => {
  it('detects a split when a bridge block is removed and surviving members are isolated', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 12 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 12 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 12 };
    const allFiles = files(['src/a.ts', 'src/b.ts', 'src/c.ts']);

    const result = detectCloneFamilySplits(
      snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
        ],
        allFiles,
      ),
      snapshot([], allFiles, { observedBlocks: [c, a] }),
    );

    expect(result).toEqual({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'jscpd', version: '4.0.5', tier: 0 },
      diagnostics: [
        {
          code: 'clone-family-split',
          baseMemberCount: 3,
          survivingMemberCount: 2,
          deletedMemberCount: 1,
          survivingGroups: [[{ base: a, head: a }], [{ base: c, head: c }]],
        },
      ],
    });
  });

  it('keeps a single partition per family when surviving members form multi-node groups', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const bridge: CloneBlock = { path: 'src/bridge.ts', start: 1, end: 10 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };
    const d: CloneBlock = { path: 'src/d.ts', start: 1, end: 10 };
    const allFiles = files(['src/a.ts', 'src/b.ts', 'src/bridge.ts', 'src/c.ts', 'src/d.ts']);

    const result = detectCloneFamilySplits(
      snapshot(
        [
          { first: a, second: b },
          { first: b, second: bridge },
          { first: bridge, second: c },
          { first: c, second: d },
        ],
        allFiles,
      ),
      snapshot(
        [
          { first: d, second: c },
          { first: b, second: a },
        ],
        allFiles,
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'clone-family-split',
        baseMemberCount: 5,
        survivingMemberCount: 4,
        deletedMemberCount: 1,
        survivingGroups: [
          [
            { base: a, head: a },
            { base: b, head: b },
          ],
          [
            { base: c, head: c },
            { base: d, head: d },
          ],
        ],
      },
    ]);
  });

  it('does not report a split when an alternate surviving or revision-specific path connects members', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 15 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 15 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 15 };
    const d: CloneBlock = { path: 'src/d.ts', start: 1, end: 15 };
    const revOnly: CloneBlock = { path: 'src/rev.ts', start: 1, end: 15 };
    const baseFiles = files(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']);
    const headFiles = files(['src/a.ts', 'src/c.ts', 'src/d.ts', 'src/rev.ts']);

    // Alternate surviving path through D keeps A and C connected.
    const alternate = detectCloneFamilySplits(
      snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
          { first: a, second: d },
          { first: d, second: c },
        ],
        baseFiles,
      ),
      snapshot(
        [
          { first: a, second: d },
          { first: d, second: c },
        ],
        headFiles,
      ),
    );
    expect(alternate.diagnostics).toEqual([]);

    // Path through revision-specific head-only block keeps A and C connected.
    const viaRevisionBlock = detectCloneFamilySplits(
      snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
        ],
        baseFiles,
      ),
      snapshot(
        [
          { first: a, second: revOnly },
          { first: revOnly, second: c },
        ],
        headFiles,
      ),
    );
    expect(viaRevisionBlock.diagnostics).toEqual([]);
  });

  it('canonicalizes duplicate reversed pairs, leading ./ paths and strips excerpts', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 5, end: 20 };
    const b: CloneBlock = { path: 'src/b.ts', start: 5, end: 20 };
    const c: CloneBlock = { path: 'src/c.ts', start: 5, end: 20 };
    const allFiles = files(['./src/a.ts', 'src/b.ts', 'src/c.ts']);

    const pairAB = {
      first: a,
      second: { path: './src/b.ts', start: 5, end: 20 },
      fragment: 'do not retain this code excerpt',
    } as ClonePair;
    const pairBA: ClonePair = { first: b, second: a };
    const pairBC: ClonePair = { first: b, second: c };
    const pairCB: ClonePair = { first: c, second: { path: './src/b.ts', start: 5, end: 20 } };

    const firstOrder = detectCloneFamilySplits(
      snapshot([pairCB, pairAB, pairBA, pairBC], allFiles),
      snapshot([], allFiles, { observedBlocks: [c, { path: './src/a.ts', start: 5, end: 20 }] }),
    );
    const secondOrder = detectCloneFamilySplits(
      snapshot([pairAB, pairBC, pairCB, pairBA], allFiles),
      snapshot([], allFiles, { observedBlocks: [a, c] }),
    );

    expect(firstOrder).toEqual(secondOrder);
    expect(firstOrder.diagnostics).toHaveLength(1);
    expect(JSON.stringify(firstOrder)).not.toContain('do not retain');
    expect(firstOrder.diagnostics[0]!.survivingGroups).toEqual([
      [{ base: a, head: a }],
      [{ base: c, head: c }],
    ]);
  });

  it('distinguishes family splits from wholesale block deletion and single survivors', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };
    const allFiles = files(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    const base = snapshot(
      [
        { first: a, second: b },
        { first: b, second: c },
      ],
      allFiles,
    );

    // Wholesale deletion: no surviving members observed on head.
    expect(detectCloneFamilySplits(base, snapshot([], allFiles)).diagnostics).toEqual([]);

    // Only one surviving member observed on head: not a split.
    expect(
      detectCloneFamilySplits(base, snapshot([], allFiles, { observedBlocks: [a] })).diagnostics,
    ).toEqual([]);
  });

  it('tracks block moves through explicit correspondence without colliding with unmapped blocks', () => {
    const aBase: CloneBlock = { path: 'old/a.ts', start: 1, end: 12 };
    const aHead: CloneBlock = { path: 'new/a.ts', start: 10, end: 21 };
    const bridge: CloneBlock = { path: 'src/bridge.ts', start: 1, end: 12 };
    const cBase: CloneBlock = { path: 'old/c.ts', start: 1, end: 12 };
    const cHead: CloneBlock = { path: 'new/c.ts', start: 20, end: 31 };
    const unrelatedAtOldA: CloneBlock = { path: 'old/a.ts', start: 1, end: 12 };

    const correspondences: readonly CloneBlockCorrespondence[] = [
      { base: aBase, head: aHead },
      { base: cBase, head: cHead },
    ];

    const split = detectCloneFamilySplits(
      snapshot(
        [
          { first: aBase, second: bridge },
          { first: bridge, second: cBase },
        ],
        files(['old/a.ts', 'src/bridge.ts', 'old/c.ts']),
      ),
      snapshot(
        [{ first: unrelatedAtOldA, second: cHead }],
        files(['old/a.ts', 'new/a.ts', 'new/c.ts']),
        { observedBlocks: [aHead] },
      ),
      correspondences,
    );

    // old/a.ts on head is unmapped so it must NOT bridge base:aBase (mapped to new/a.ts) with new/c.ts.
    expect(split.diagnostics).toEqual([
      {
        code: 'clone-family-split',
        baseMemberCount: 3,
        survivingMemberCount: 2,
        deletedMemberCount: 1,
        survivingGroups: [[{ base: aBase, head: aHead }], [{ base: cBase, head: cHead }]],
      },
    ]);
  });

  it('rejects missing file coverage and incomplete reports or inventories', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 5 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 5 };
    const onlyA = files(['src/a.ts']);

    expect(() =>
      detectCloneFamilySplits(snapshot([{ first: a, second: b }], onlyA), snapshot([], onlyA)),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilySplits(snapshot([], onlyA), snapshot([{ first: a, second: b }], onlyA)),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilySplits(snapshot([], onlyA), snapshot([], onlyA, { observedBlocks: [b] })),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilySplits(snapshot([], onlyA), snapshot([], onlyA), [{ base: a, head: b }]),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilySplits(snapshot([], onlyA, { complete: false }), snapshot([], onlyA)),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilySplits(snapshot([], { complete: false, files: [] }), snapshot([], onlyA)),
    ).toThrow('Evidence normalization invalid_input');
  });

  it('rejects non-executed origins, bad provenance and mismatched tool versions', () => {
    const inv = files(['src/a.ts']);

    for (const origin of ['caller_claimed', 'model_inferred'] as const) {
      expect(() =>
        detectCloneFamilySplits(snapshot([], inv, { origin }), snapshot([], inv)),
      ).toThrow('Evidence normalization invalid_provenance');

      expect(() =>
        detectCloneFamilySplits(snapshot([], inv), snapshot([], inv, { origin })),
      ).toThrow('Evidence normalization invalid_provenance');
    }

    expect(() =>
      detectCloneFamilySplits(snapshot([], inv, { origin: 'unknown' as never }), snapshot([], inv)),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilySplits(
        snapshot([], inv, { provenance: { ...provenance, toolName: 'other' } }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization invalid_provenance');

    expect(() =>
      detectCloneFamilySplits(
        snapshot([], inv),
        snapshot([], inv, { provenance: { ...provenance, tier: 1 as never } }),
      ),
    ).toThrow('Evidence normalization invalid_provenance');

    expect(() =>
      detectCloneFamilySplits(
        snapshot([], inv, { provenance: { ...provenance, toolVersion: '3.9.0' } }),
        snapshot([], inv, { provenance: { ...provenance, toolVersion: '4.0.5' } }),
      ),
    ).toThrow('Evidence normalization invalid_provenance');
  });

  it('enforces input bounds, duplicate paths, duplicate correspondences and sparse arrays', () => {
    const inv = files(['src/a.ts', 'src/b.ts']);
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 5 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 5 };

    expect(() =>
      detectCloneFamilySplits(snapshot(new Array(2001), inv), snapshot([], inv)),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilySplits(
        snapshot([], { complete: true, files: new Array(CLONE_FAMILY_MAX_FILES + 1) }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilySplits(
        snapshot([], inv, {
          observedBlocks: new Array(CLONE_FAMILY_MAX_OBSERVED_BLOCKS + 1),
        }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilySplits(
        snapshot([], inv),
        snapshot([], inv),
        new Array(CLONE_FAMILY_MAX_CORRESPONDENCES + 1),
      ),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilySplits(
        snapshot([], { complete: true, files: ['src/a.ts', './src/a.ts'] }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilySplits(snapshot([], inv), snapshot([], inv), [
        { base: a, head: a },
        { base: a, head: b },
      ]),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilySplits(snapshot([], inv), snapshot([], inv), [
        { base: a, head: a },
        { base: b, head: a },
      ]),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilySplits(
        snapshot([], inv, { observedBlocks: new Array(1) }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization invalid_input');
  });
});

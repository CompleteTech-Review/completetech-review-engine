import { describe, expect, it } from 'vitest';
import type { CloneBlock, ClonePair } from '../src/clone-block-evidence.js';
import {
  CLONE_FAMILY_MAX_CORRESPONDENCES,
  CLONE_FAMILY_MAX_FILES,
  CLONE_FAMILY_MAX_OBSERVED_BLOCKS,
  type CloneFamilySnapshot,
  type CloneFileInventory,
} from '../src/clone-family-split.js';
import {
  CLONE_FAMILY_REPLICATION_MAX_FILE_CORRESPONDENCES,
  detectCloneFamilyReplication,
  type CloneFileCorrespondence,
} from '../src/clone-family-replication.js';

const provenance = { toolName: 'jscpd', toolVersion: '4.0.5', tier: 0 as const };

function files(paths: readonly string[], complete = true): CloneFileInventory {
  return { complete, files: paths };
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

describe('clone family replication', () => {
  it('detects a new third file expanding an existing clone family', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 15 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 15 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 15 };

    const result = detectCloneFamilyReplication({
      base: snapshot([{ first: a, second: b }], files(['src/a.ts', 'src/b.ts'])),
      head: snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
        ],
        files(['src/a.ts', 'src/b.ts', 'src/c.ts']),
      ),
    });

    expect(result).toEqual({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'jscpd', version: '4.0.5', tier: 0 },
      complete: true,
      expansions: [
        {
          code: 'clone-family-replication',
          baseFileCount: 2,
          headFileCount: 3,
          newFileCount: 1,
          baseFiles: ['src/a.ts', 'src/b.ts'],
          headFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
          newFiles: ['src/c.ts'],
          matchedMembers: [
            { base: a, head: a },
            { base: b, head: b },
          ],
        },
      ],
      diagnostics: [
        {
          code: 'clone-family-expanded',
          baseFileCount: 2,
          baseFiles: ['src/a.ts', 'src/b.ts'],
          matchedHeadGroupCount: 1,
          headFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
          newFiles: ['src/c.ts'],
          matchedMembers: [
            { base: a, head: a },
            { base: b, head: b },
          ],
        },
      ],
    });
  });

  it('tracks block relocation and line shifts with explicit block and file correspondences', () => {
    const aBase: CloneBlock = { path: 'old/a.ts', start: 1, end: 12 };
    const aHead: CloneBlock = { path: 'new/a.ts', start: 40, end: 51 };
    const bBase: CloneBlock = { path: 'src/b.ts', start: 5, end: 16 };
    const bHead: CloneBlock = { path: 'src/b.ts', start: 25, end: 36 };
    const cHead: CloneBlock = { path: 'src/c.ts', start: 1, end: 12 };

    // Pure rename/relocation without a third file is NOT an expansion.
    const relocatedOnly = detectCloneFamilyReplication({
      base: snapshot([{ first: aBase, second: bBase }], files(['old/a.ts', 'src/b.ts'])),
      head: snapshot([{ first: aHead, second: bHead }], files(['new/a.ts', 'src/b.ts'])),
      blockCorrespondences: [
        { base: aBase, head: aHead },
        { base: bBase, head: bHead },
      ],
      fileCorrespondences: [{ base: 'old/a.ts', head: 'new/a.ts' }],
    });
    expect(relocatedOnly.complete).toBe(true);
    expect(relocatedOnly.expansions).toEqual([]);
    expect(relocatedOnly.diagnostics).toEqual([]);

    // Relocation + new third file reports only src/c.ts as new, not new/a.ts.
    const relocatedAndExpanded = detectCloneFamilyReplication({
      base: snapshot([{ first: aBase, second: bBase }], files(['old/a.ts', 'src/b.ts'])),
      head: snapshot(
        [
          { first: aHead, second: bHead },
          { first: aHead, second: cHead },
        ],
        files(['new/a.ts', 'src/b.ts', 'src/c.ts']),
      ),
      blockCorrespondences: [
        { base: aBase, head: aHead },
        { base: bBase, head: bHead },
      ],
      fileCorrespondences: [{ base: 'old/a.ts', head: 'new/a.ts' }],
    });
    expect(relocatedAndExpanded.expansions).toHaveLength(1);
    expect(relocatedAndExpanded.expansions[0]).toEqual({
      code: 'clone-family-replication',
      baseFileCount: 2,
      headFileCount: 3,
      newFileCount: 1,
      baseFiles: ['old/a.ts', 'src/b.ts'],
      headFiles: ['new/a.ts', 'src/b.ts', 'src/c.ts'],
      newFiles: ['src/c.ts'],
      matchedMembers: [
        { base: aBase, head: aHead },
        { base: bBase, head: bHead },
      ],
    });
  });

  it('prevents explicit correspondences from colliding with unmapped blocks or files at the same path', () => {
    const aBase: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const aMoved: CloneBlock = { path: 'src/a-moved.ts', start: 1, end: 10 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const unrelatedAtOldA: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };

    const result = detectCloneFamilyReplication({
      base: snapshot([{ first: aBase, second: b }], files(['src/a.ts', 'src/b.ts'])),
      head: snapshot(
        [
          { first: aMoved, second: b },
          { first: b, second: unrelatedAtOldA },
        ],
        files(['src/a.ts', 'src/a-moved.ts', 'src/b.ts']),
      ),
      blockCorrespondences: [{ base: aBase, head: aMoved }],
      fileCorrespondences: [{ base: 'src/a.ts', head: 'src/a-moved.ts' }],
    });

    // src/a.ts on head is unmapped after the explicit rename, so it counts as a new file.
    expect(result.expansions).toHaveLength(1);
    expect(result.expansions[0]!.newFiles).toEqual(['src/a.ts']);
  });

  it('counts each file once even with repeated blocks in the same file and mirrored pairs', () => {
    const a1: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const a2: CloneBlock = { path: 'src/a.ts', start: 20, end: 29 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const c1: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };
    const c2: CloneBlock = { path: 'src/c.ts', start: 25, end: 34 };
    const invBase = files(['src/a.ts', 'src/b.ts']);
    const invHead = files(['src/a.ts', 'src/b.ts', 'src/c.ts']);

    // Adding a second repeated block inside existing file src/a.ts is not file expansion.
    const sameFileRepeat = detectCloneFamilyReplication({
      base: snapshot([{ first: a1, second: b }], invBase),
      head: snapshot(
        [
          { first: a1, second: b },
          { first: b, second: a1 },
          { first: a1, second: a2 },
          { first: a2, second: b },
        ],
        invBase,
      ),
    });
    expect(sameFileRepeat.expansions).toEqual([]);

    // Adding two repeated blocks in new file src/c.ts with mirrored pairs counts src/c.ts once.
    const orderA = detectCloneFamilyReplication({
      base: snapshot(
        [
          { first: a1, second: b },
          { first: b, second: a1 },
        ],
        invBase,
      ),
      head: snapshot(
        [
          { first: c2, second: b },
          { first: b, second: c2 },
          { first: { path: './src/c.ts', start: 1, end: 10 }, second: a1 },
          { first: a1, second: c1 },
          { first: c1, second: c2 },
          { first: a1, second: b },
        ],
        invHead,
      ),
    });
    const orderB = detectCloneFamilyReplication({
      base: snapshot([{ first: b, second: a1 }], invBase),
      head: snapshot(
        [
          { first: a1, second: b },
          { first: c1, second: c2 },
          { first: a1, second: c1 },
          { first: b, second: c2 },
        ],
        invHead,
      ),
    });

    expect(orderA).toEqual(orderB);
    expect(orderA.expansions).toHaveLength(1);
    expect(orderA.expansions[0]!.newFileCount).toBe(1);
    expect(orderA.expansions[0]!.newFiles).toEqual(['src/c.ts']);
  });

  it('reconstructs families across transitive pairs and strips code excerpts', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };
    const d: CloneBlock = { path: 'src/d.ts', start: 1, end: 10 };
    const e: CloneBlock = { path: 'src/e.ts', start: 1, end: 10 };

    const result = detectCloneFamilyReplication({
      base: snapshot(
        [
          { first: a, second: b, fragment: 'do not leak excerpt' } as ClonePair,
          { first: b, second: c },
        ],
        files(['src/a.ts', 'src/b.ts', 'src/c.ts']),
      ),
      head: snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
          { first: c, second: d },
          { first: d, second: e },
        ],
        files(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts']),
      ),
    });

    expect(JSON.stringify(result)).not.toContain('do not leak excerpt');
    expect(result.expansions).toHaveLength(1);
    expect(result.expansions[0]!.baseFiles).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(result.expansions[0]!.newFiles).toEqual(['src/d.ts', 'src/e.ts']);
    expect(result.expansions[0]!.newFileCount).toBe(2);
  });

  it('separates family mergers from confirmed expansion', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };
    const d: CloneBlock = { path: 'src/d.ts', start: 1, end: 10 };
    const e: CloneBlock = { path: 'src/e.ts', start: 1, end: 10 };

    const result = detectCloneFamilyReplication({
      base: snapshot(
        [
          { first: a, second: b },
          { first: c, second: d },
        ],
        files(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']),
      ),
      head: snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
          { first: c, second: d },
          { first: d, second: e },
        ],
        files(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts']),
      ),
    });

    expect(result.complete).toBe(true);
    expect(result.expansions).toEqual([]);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'clone-family-merged',
      'clone-family-merged',
    ]);
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic.newFiles).toEqual([]);
    }
  });

  it('separates family splits from confirmed expansion', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const bridge: CloneBlock = { path: 'src/bridge.ts', start: 1, end: 10 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };
    const extra: CloneBlock = { path: 'src/extra.ts', start: 1, end: 10 };

    const result = detectCloneFamilyReplication({
      base: snapshot(
        [
          { first: a, second: bridge },
          { first: bridge, second: c },
        ],
        files(['src/a.ts', 'src/bridge.ts', 'src/c.ts']),
      ),
      head: snapshot(
        [{ first: a, second: extra }],
        files(['src/a.ts', 'src/c.ts', 'src/extra.ts']),
        { observedBlocks: [c] },
      ),
    });

    expect(result.complete).toBe(true);
    expect(result.expansions).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]!.code).toBe('clone-family-split');
    expect(result.diagnostics[0]!.matchedHeadGroupCount).toBe(2);
    expect(result.diagnostics[0]!.newFiles).toEqual([]);
  });

  it('separates ambiguous block and file mappings from confirmed expansion', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };
    const aAlt: CloneBlock = { path: 'src/a-alt.ts', start: 1, end: 10 };

    // One-to-many block correspondence marks the family ambiguous.
    const ambiguousBlock = detectCloneFamilyReplication({
      base: snapshot([{ first: a, second: b }], files(['src/a.ts', 'src/b.ts'])),
      head: snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
          { first: aAlt, second: c },
        ],
        files(['src/a.ts', 'src/a-alt.ts', 'src/b.ts', 'src/c.ts']),
      ),
      blockCorrespondences: [
        { base: a, head: a },
        { base: a, head: aAlt },
      ],
    });
    expect(ambiguousBlock.expansions).toEqual([]);
    expect(ambiguousBlock.diagnostics.map((d) => d.code)).toEqual([
      'clone-family-ambiguous-mapping',
    ]);
    expect(ambiguousBlock.diagnostics[0]!.newFiles).toEqual([]);

    // One-to-many file correspondence marks the family ambiguous.
    const ambiguousFile = detectCloneFamilyReplication({
      base: snapshot([{ first: a, second: b }], files(['src/a.ts', 'src/b.ts'])),
      head: snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
        ],
        files(['src/a.ts', 'src/a-alt.ts', 'src/b.ts', 'src/c.ts']),
      ),
      fileCorrespondences: [
        { base: 'src/a.ts', head: 'src/a.ts' },
        { base: 'src/a.ts', head: 'src/a-alt.ts' },
      ],
    });
    expect(ambiguousFile.expansions).toEqual([]);
    expect(ambiguousFile.diagnostics.map((d) => d.code)).toEqual([
      'clone-family-ambiguous-mapping',
    ]);
  });

  it('separates missing scan coverage from confirmed expansion', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };

    const incompleteBase = detectCloneFamilyReplication({
      base: snapshot([{ first: a, second: b }], files(['src/a.ts', 'src/b.ts']), {
        complete: false,
      }),
      head: snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
        ],
        files(['src/a.ts', 'src/b.ts', 'src/c.ts']),
      ),
    });
    expect(incompleteBase).toEqual({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'jscpd', version: '4.0.5', tier: 0 },
      complete: false,
      reason: 'missing_scan_coverage',
      expansions: [],
      diagnostics: [],
    });

    const incompleteHeadInventory = detectCloneFamilyReplication({
      base: snapshot([{ first: a, second: b }], files(['src/a.ts', 'src/b.ts'])),
      head: snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
        ],
        files(['src/a.ts', 'src/b.ts', 'src/c.ts'], false),
      ),
    });
    expect(incompleteHeadInventory.complete).toBe(false);
    expect(incompleteHeadInventory.reason).toBe('missing_scan_coverage');
    expect(incompleteHeadInventory.expansions).toEqual([]);
  });

  it('keeps an unaffected unambiguous family expansion when another family is ambiguous', () => {
    const a1: CloneBlock = { path: 'src/a1.ts', start: 1, end: 10 };
    const a2: CloneBlock = { path: 'src/a2.ts', start: 1, end: 10 };
    const a3: CloneBlock = { path: 'src/a3.ts', start: 1, end: 10 };
    const b1: CloneBlock = { path: 'src/b1.ts', start: 1, end: 10 };
    const b2: CloneBlock = { path: 'src/b2.ts', start: 1, end: 10 };
    const bAlt: CloneBlock = { path: 'src/b-alt.ts', start: 1, end: 10 };

    const result = detectCloneFamilyReplication({
      base: snapshot(
        [
          { first: a1, second: a2 },
          { first: b1, second: b2 },
        ],
        files(['src/a1.ts', 'src/a2.ts', 'src/b1.ts', 'src/b2.ts']),
      ),
      head: snapshot(
        [
          { first: a1, second: a2 },
          { first: a2, second: a3 },
          { first: b1, second: b2 },
        ],
        files(['src/a1.ts', 'src/a2.ts', 'src/a3.ts', 'src/b1.ts', 'src/b2.ts', 'src/b-alt.ts']),
      ),
      blockCorrespondences: [
        { base: b1, head: b1 },
        { base: b1, head: bAlt },
      ],
    });

    expect(result.expansions).toHaveLength(1);
    expect(result.expansions[0]!.newFiles).toEqual(['src/a3.ts']);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'clone-family-ambiguous-mapping',
      'clone-family-expanded',
    ]);
  });

  it('rejects missing file coverage, bad provenance, non-executed origins and tool version mismatch', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 5 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 5 };
    const inv = files(['src/a.ts']);

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([{ first: a, second: b }], inv),
        head: snapshot([], inv),
      }),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([], inv),
        head: snapshot([], inv),
        fileCorrespondences: [{ base: 'src/a.ts', head: 'src/b.ts' }],
      }),
    ).toThrow('Evidence normalization invalid_input');

    for (const origin of ['caller_claimed', 'model_inferred'] as const) {
      expect(() =>
        detectCloneFamilyReplication({
          base: snapshot([], inv, { origin }),
          head: snapshot([], inv),
        }),
      ).toThrow('Evidence normalization invalid_provenance');

      expect(() =>
        detectCloneFamilyReplication({
          base: snapshot([], inv),
          head: snapshot([], inv, { origin }),
        }),
      ).toThrow('Evidence normalization invalid_provenance');
    }

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([], inv, { origin: 'unknown' as never }),
        head: snapshot([], inv),
      }),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([], inv, { provenance: { ...provenance, toolName: 'other' } }),
        head: snapshot([], inv),
      }),
    ).toThrow('Evidence normalization invalid_provenance');

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([], inv),
        head: snapshot([], inv, { provenance: { ...provenance, tier: 1 as never } }),
      }),
    ).toThrow('Evidence normalization invalid_provenance');

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([], inv, { provenance: { ...provenance, toolVersion: '3.9.0' } }),
        head: snapshot([], inv, { provenance: { ...provenance, toolVersion: '4.0.5' } }),
      }),
    ).toThrow('Evidence normalization invalid_provenance');
  });

  it('enforces input bounds, duplicate inventory paths and sparse arrays', () => {
    const inv = files(['src/a.ts', 'src/b.ts']);

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot(new Array(2001), inv),
        head: snapshot([], inv),
      }),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([], files(new Array(CLONE_FAMILY_MAX_FILES + 1))),
        head: snapshot([], inv),
      }),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([], inv, {
          observedBlocks: new Array(CLONE_FAMILY_MAX_OBSERVED_BLOCKS + 1),
        }),
        head: snapshot([], inv),
      }),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([], inv),
        head: snapshot([], inv),
        blockCorrespondences: new Array(CLONE_FAMILY_MAX_CORRESPONDENCES + 1),
      }),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([], inv),
        head: snapshot([], inv),
        fileCorrespondences: new Array(
          CLONE_FAMILY_REPLICATION_MAX_FILE_CORRESPONDENCES + 1,
        ) as unknown as readonly CloneFileCorrespondence[],
      }),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([], files(['src/a.ts', './src/a.ts'])),
        head: snapshot([], inv),
      }),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyReplication({
        base: snapshot([], inv, { observedBlocks: new Array(1) }),
        head: snapshot([], inv),
      }),
    ).toThrow('Evidence normalization invalid_input');
  });
});

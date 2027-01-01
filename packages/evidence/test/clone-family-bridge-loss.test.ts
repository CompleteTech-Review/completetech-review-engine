import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLONE_FAMILY_BRIDGE_MAX_NODES,
  detectCloneFamilyBridgeLoss,
} from '../src/clone-family-bridge-loss.js';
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

interface CorpusSnapshot {
  readonly files: readonly string[];
  readonly pairs: readonly ClonePair[];
  readonly observedBlocks?: readonly CloneBlock[];
}

interface CorpusExpectedEdge {
  readonly firstHead: CloneBlock;
  readonly secondHead: CloneBlock;
  readonly sideSizes: readonly [number, number];
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly base: CorpusSnapshot;
  readonly head: CorpusSnapshot;
  readonly correspondences: readonly CloneBlockCorrespondence[];
  readonly expected: readonly CorpusExpectedEdge[];
}

interface CorpusFixture {
  readonly version: number;
  readonly scope: string;
  readonly cases: readonly CorpusCase[];
}

function edgeKey(first: CloneBlock, second: CloneBlock): string {
  const a = JSON.stringify([first.path, first.start, first.end]);
  const b = JSON.stringify([second.path, second.start, second.end]);
  return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

describe('clone family bridge loss', () => {
  it('reports surviving edges that become bridges when a triangle collapses to a chain', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };
    const allFiles = files(['src/a.ts', 'src/b.ts', 'src/c.ts']);

    const result = detectCloneFamilyBridgeLoss(
      snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
          { first: a, second: c },
        ],
        allFiles,
      ),
      snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
        ],
        allFiles,
      ),
    );

    expect(result).toEqual({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'jscpd', version: '4.0.5', tier: 0 },
      diagnostics: [
        {
          code: 'clone-family-bridge-loss',
          memberCount: 3,
          basePairCount: 3,
          headPairCount: 2,
          removedPairCount: 1,
          first: { base: a, head: a },
          second: { base: b, head: b },
          sideSizes: [1, 2],
        },
        {
          code: 'clone-family-bridge-loss',
          memberCount: 3,
          basePairCount: 3,
          headPairCount: 2,
          removedPairCount: 1,
          first: { base: b, head: b },
          second: { base: c, head: c },
          sideSizes: [1, 2],
        },
      ],
    });
  });

  it('ignores families where redundant paths remain after edge loss', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 8 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 8 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 8 };
    const d: CloneBlock = { path: 'src/d.ts', start: 1, end: 8 };
    const allFiles = files(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']);

    const basePairs: ClonePair[] = [
      { first: a, second: b },
      { first: a, second: c },
      { first: a, second: d },
      { first: b, second: c },
      { first: b, second: d },
      { first: c, second: d },
    ];
    const headPairs: ClonePair[] = basePairs.filter((p) => !(p.first === a && p.second === d));

    const result = detectCloneFamilyBridgeLoss(
      snapshot(basePairs, allFiles),
      snapshot(headPairs, allFiles),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('does not report stable bridges that were already indispensable on base', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };
    const d: CloneBlock = { path: 'src/d.ts', start: 1, end: 10 };
    const allFiles = files(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']);

    // Unchanged chain: both bridges are stable.
    const unchanged = detectCloneFamilyBridgeLoss(
      snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
        ],
        allFiles,
      ),
      snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
        ],
        allFiles,
      ),
    );
    expect(unchanged.diagnostics).toEqual([]);

    // Barbell: triangle A-B-C plus bridge C-D. Removing A-C makes A-B and B-C bridges;
    // C-D was already a bridge on base so it must not be reported.
    const barbell = detectCloneFamilyBridgeLoss(
      snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
          { first: a, second: c },
          { first: c, second: d },
        ],
        allFiles,
      ),
      snapshot(
        [
          { first: a, second: b },
          { first: b, second: c },
          { first: c, second: d },
        ],
        allFiles,
      ),
    );

    expect(barbell.diagnostics).toEqual([
      {
        code: 'clone-family-bridge-loss',
        memberCount: 4,
        basePairCount: 4,
        headPairCount: 3,
        removedPairCount: 1,
        first: { base: a, head: a },
        second: { base: b, head: b },
        sideSizes: [1, 3],
      },
      {
        code: 'clone-family-bridge-loss',
        memberCount: 4,
        basePairCount: 4,
        headPairCount: 3,
        removedPairCount: 1,
        first: { base: b, head: b },
        second: { base: c, head: c },
        sideSizes: [2, 2],
      },
    ]);
  });

  it('tracks moved blocks via explicit correspondence without colliding with unmapped coordinates', () => {
    const aBase: CloneBlock = { path: 'old/a.ts', start: 1, end: 10 };
    const aHead: CloneBlock = { path: 'new/a.ts', start: 15, end: 24 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };
    const correspondences: readonly CloneBlockCorrespondence[] = [{ base: aBase, head: aHead }];

    const moved = detectCloneFamilyBridgeLoss(
      snapshot(
        [
          { first: aBase, second: b },
          { first: b, second: c },
          { first: aBase, second: c },
        ],
        files(['old/a.ts', 'src/b.ts', 'src/c.ts']),
      ),
      snapshot(
        [
          { first: aHead, second: b },
          { first: b, second: c },
        ],
        files(['new/a.ts', 'src/b.ts', 'src/c.ts']),
      ),
      correspondences,
    );

    expect(moved.diagnostics).toEqual([
      {
        code: 'clone-family-bridge-loss',
        memberCount: 3,
        basePairCount: 3,
        headPairCount: 2,
        removedPairCount: 1,
        first: { base: aBase, head: aHead },
        second: { base: b, head: b },
        sideSizes: [1, 2],
      },
      {
        code: 'clone-family-bridge-loss',
        memberCount: 3,
        basePairCount: 3,
        headPairCount: 2,
        removedPairCount: 1,
        first: { base: b, head: b },
        second: { base: c, head: c },
        sideSizes: [1, 2],
      },
    ]);

    // An extra unmapped block at old/a.ts on head changes head component membership
    // so the family is ignored rather than treated as unchanged.
    const withCollision = detectCloneFamilyBridgeLoss(
      snapshot(
        [
          { first: aBase, second: b },
          { first: b, second: c },
          { first: aBase, second: c },
        ],
        files(['old/a.ts', 'src/b.ts', 'src/c.ts']),
      ),
      snapshot(
        [
          { first: aHead, second: b },
          { first: b, second: c },
          { first: aBase, second: c },
        ],
        files(['old/a.ts', 'new/a.ts', 'src/b.ts', 'src/c.ts']),
      ),
      correspondences,
    );

    expect(withCollision.diagnostics).toEqual([]);
  });

  it('collapses reversed duplicates, self-loops and leading ./ paths while stripping excerpts', () => {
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
    const pairAC: ClonePair = { first: a, second: c };
    const selfLoop: ClonePair = { first: a, second: a };

    const firstOrder = detectCloneFamilyBridgeLoss(
      snapshot([selfLoop, pairAC, pairCB, pairAB, pairBA, pairBC], allFiles),
      snapshot([selfLoop, pairCB, pairAB, pairBA], allFiles),
    );
    const secondOrder = detectCloneFamilyBridgeLoss(
      snapshot([pairAB, pairBC, pairAC, pairCB, pairBA], allFiles),
      snapshot([pairBA, pairBC], allFiles),
    );

    expect(firstOrder).toEqual(secondOrder);
    expect(firstOrder.diagnostics).toHaveLength(2);
    expect(JSON.stringify(firstOrder)).not.toContain('do not retain');
  });

  it('ignores a real family split as a control', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 12 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 12 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 12 };
    const allFiles = files(['src/a.ts', 'src/b.ts', 'src/c.ts']);

    const base = snapshot(
      [
        { first: a, second: b },
        { first: b, second: c },
        { first: a, second: c },
      ],
      allFiles,
    );
    const head = snapshot([{ first: a, second: b }], allFiles, { observedBlocks: [c] });

    expect(detectCloneFamilySplits(base, head).diagnostics).toHaveLength(1);
    expect(detectCloneFamilyBridgeLoss(base, head).diagnostics).toEqual([]);
  });

  it('ignores families whose membership shrinks or expands on head', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 10 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 10 };
    const c: CloneBlock = { path: 'src/c.ts', start: 1, end: 10 };
    const d: CloneBlock = { path: 'src/d.ts', start: 1, end: 10 };
    const baseFiles = files(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    const headFiles = files(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']);

    const base = snapshot(
      [
        { first: a, second: b },
        { first: b, second: c },
        { first: a, second: c },
      ],
      baseFiles,
    );

    // Shrunk: c disappears.
    expect(
      detectCloneFamilyBridgeLoss(base, snapshot([{ first: a, second: b }], baseFiles)).diagnostics,
    ).toEqual([]);

    // Expanded: d joins c.
    expect(
      detectCloneFamilyBridgeLoss(
        base,
        snapshot(
          [
            { first: a, second: b },
            { first: b, second: c },
            { first: c, second: d },
          ],
          headFiles,
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('rejects incomplete reports, incomplete inventories and missing file coverage', () => {
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 5 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 5 };
    const onlyA = files(['src/a.ts']);

    expect(() =>
      detectCloneFamilyBridgeLoss(snapshot([{ first: a, second: b }], onlyA), snapshot([], onlyA)),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyBridgeLoss(snapshot([], onlyA), snapshot([{ first: a, second: b }], onlyA)),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([], onlyA),
        snapshot([], onlyA, { observedBlocks: [b] }),
      ),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyBridgeLoss(snapshot([], onlyA), snapshot([], onlyA), [{ base: a, head: b }]),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyBridgeLoss(snapshot([], onlyA, { complete: false }), snapshot([], onlyA)),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([], { complete: false, files: [] }),
        snapshot([], onlyA),
      ),
    ).toThrow('Evidence normalization invalid_input');
  });

  it('rejects non-executed origins, bad provenance and mismatched tool versions', () => {
    const inv = files(['src/a.ts']);

    for (const origin of ['caller_claimed', 'model_inferred'] as const) {
      expect(() =>
        detectCloneFamilyBridgeLoss(snapshot([], inv, { origin }), snapshot([], inv)),
      ).toThrow('Evidence normalization invalid_provenance');

      expect(() =>
        detectCloneFamilyBridgeLoss(snapshot([], inv), snapshot([], inv, { origin })),
      ).toThrow('Evidence normalization invalid_provenance');
    }

    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([], inv, { origin: 'unknown' as never }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([], inv, { provenance: { ...provenance, toolName: 'other' } }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization invalid_provenance');

    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([], inv),
        snapshot([], inv, { provenance: { ...provenance, tier: 1 as never } }),
      ),
    ).toThrow('Evidence normalization invalid_provenance');

    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([], inv, { provenance: { ...provenance, toolVersion: '3.9.0' } }),
        snapshot([], inv, { provenance: { ...provenance, toolVersion: '4.0.5' } }),
      ),
    ).toThrow('Evidence normalization invalid_provenance');
  });

  it('enforces input bounds, node cap, duplicate paths, duplicate correspondences and sparse arrays', () => {
    const inv = files(['src/a.ts', 'src/b.ts']);
    const a: CloneBlock = { path: 'src/a.ts', start: 1, end: 5 };
    const b: CloneBlock = { path: 'src/b.ts', start: 1, end: 5 };

    expect(() =>
      detectCloneFamilyBridgeLoss(snapshot(new Array(2001), inv), snapshot([], inv)),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([], { complete: true, files: new Array(CLONE_FAMILY_MAX_FILES + 1) }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([], inv, {
          observedBlocks: new Array(CLONE_FAMILY_MAX_OBSERVED_BLOCKS + 1),
        }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([], inv),
        snapshot([], inv),
        new Array(CLONE_FAMILY_MAX_CORRESPONDENCES + 1),
      ),
    ).toThrow('Evidence normalization size_limit');

    // Exceeding node cap via pairs + observedBlocks combined.
    const manyObserved: CloneBlock[] = Array.from(
      { length: CLONE_FAMILY_BRIDGE_MAX_NODES },
      (_, idx) => ({ path: 'src/a.ts', start: idx + 1, end: idx + 1 }),
    );
    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([{ first: a, second: b }], inv, { observedBlocks: manyObserved }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([], { complete: true, files: ['src/a.ts', './src/a.ts'] }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyBridgeLoss(snapshot([], inv), snapshot([], inv), [
        { base: a, head: a },
        { base: a, head: b },
      ]),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyBridgeLoss(snapshot([], inv), snapshot([], inv), [
        { base: a, head: a },
        { base: b, head: a },
      ]),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneFamilyBridgeLoss(
        snapshot([], inv, { observedBlocks: new Array(1) }),
        snapshot([], inv),
      ),
    ).toThrow('Evidence normalization invalid_input');
  });

  it('scores the hand-labeled graph corpus with exact precision and recall', () => {
    const fixturePath = resolve(
      import.meta.dirname,
      '../../../fixtures/evaluation/clone-family-bridge-loss-v1.json',
    );
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as CorpusFixture;
    expect(fixture.version).toBe(1);
    expect(fixture.cases.length).toBeGreaterThanOrEqual(8);

    let tp = 0;
    let fp = 0;
    let fn = 0;

    for (const testCase of fixture.cases) {
      const result = detectCloneFamilyBridgeLoss(
        snapshot(
          testCase.base.pairs,
          files(testCase.base.files),
          testCase.base.observedBlocks !== undefined
            ? { observedBlocks: testCase.base.observedBlocks }
            : {},
        ),
        snapshot(
          testCase.head.pairs,
          files(testCase.head.files),
          testCase.head.observedBlocks !== undefined
            ? { observedBlocks: testCase.head.observedBlocks }
            : {},
        ),
        testCase.correspondences,
      );

      const expected = new Map(
        testCase.expected.map((e) => [edgeKey(e.firstHead, e.secondHead), e.sideSizes]),
      );
      const actual = new Map(
        result.diagnostics.map((d) => [edgeKey(d.first.head, d.second.head), d.sideSizes]),
      );

      for (const [key, expectedSizes] of expected.entries()) {
        const actualSizes = actual.get(key);
        if (
          actualSizes &&
          actualSizes[0] === expectedSizes[0] &&
          actualSizes[1] === expectedSizes[1]
        ) {
          tp++;
        } else {
          fn++;
        }
      }
      for (const [key, actualSizes] of actual.entries()) {
        const expectedSizes = expected.get(key);
        if (
          !expectedSizes ||
          actualSizes[0] !== expectedSizes[0] ||
          actualSizes[1] !== expectedSizes[1]
        ) {
          fp++;
        }
      }

      expect(actual, testCase.id).toEqual(expected);
    }

    const precision = tp / (tp + fp);
    const recall = tp / (tp + fn);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });
});

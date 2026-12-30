import { describe, expect, it } from 'vitest';
import {
  CLONE_COMPONENT_MAX_FILES,
  detectCloneComponentSpread,
  type CloneComponentSnapshot,
  type ComponentInventory,
} from '../src/clone-component-spread.js';
import type { ClonePair } from '../src/clone-block-evidence.js';
import type { ChangedFile } from '../src/changed-lines.js';

const provenance = { toolName: 'jscpd', toolVersion: '4.0.5', tier: 0 as const };

function inventory(files: readonly { path: string; component: string }[]): ComponentInventory {
  return { complete: true, files };
}

function snapshot(
  pairs: readonly ClonePair[],
  components: ComponentInventory,
  overrides: Partial<CloneComponentSnapshot> = {},
): CloneComponentSnapshot {
  return {
    complete: true,
    pairs,
    components,
    provenance,
    origin: 'executed',
    ...overrides,
  };
}

describe('clone component spread', () => {
  it('identifies newly connected component pairs, canonicalizes reversed pairs and strips excerpts', () => {
    const comp = inventory([
      { path: 'apps/web/card.ts', component: 'web' },
      { path: 'packages/billing/calc.ts', component: 'billing' },
      { path: 'packages/billing/extra.ts', component: 'billing' },
    ]);
    const pairAB = {
      first: { path: 'apps/web/card.ts', start: 10, end: 25 },
      second: { path: 'packages/billing/calc.ts', start: 40, end: 55 },
      fragment: 'secret code snippet that must never be retained',
    } as ClonePair;
    const pairBA = {
      first: { path: './packages/billing/calc.ts', start: 40, end: 55 },
      second: { path: 'apps/web/card.ts', start: 10, end: 25 },
    };
    const pairAC = {
      first: { path: 'packages/billing/extra.ts', start: 1, end: 12 },
      second: { path: 'apps/web/card.ts', start: 30, end: 41 },
    };
    const changes: ChangedFile[] = [{ path: 'apps/web/card.ts', lines: [{ start: 15, end: 35 }] }];

    const result = detectCloneComponentSpread(
      snapshot([], comp),
      snapshot([pairBA, pairAC, pairAB], comp),
      changes,
    );
    const reversedOrder = detectCloneComponentSpread(
      snapshot([], comp),
      snapshot([pairAB, pairBA, pairAC], comp),
      changes,
    );

    expect(result).toEqual({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'jscpd', version: '4.0.5', tier: 0 },
      diagnostics: [
        {
          code: 'cross-component-duplicate-spread',
          status: 'newly_connected',
          components: ['billing', 'web'],
          basePairCount: 0,
          headPairCount: 2,
          baseFileCount: 0,
          headFileCount: 3,
          affectedFiles: [
            'apps/web/card.ts',
            'packages/billing/calc.ts',
            'packages/billing/extra.ts',
          ],
          example: {
            first: { path: 'apps/web/card.ts', start: 10, end: 25, overlapsChangedLines: true },
            second: {
              path: 'packages/billing/calc.ts',
              start: 40,
              end: 55,
              overlapsChangedLines: false,
            },
          },
        },
      ],
    });
    expect(reversedOrder).toEqual(result);
    expect(JSON.stringify(result)).not.toContain('secret code snippet');
  });

  it('distinguishes expanded existing pairs from unchanged existing pairs', () => {
    const comp = inventory([
      { path: 'a/one.ts', component: 'alpha' },
      { path: 'b/one.ts', component: 'beta' },
      { path: 'b/two.ts', component: 'beta' },
    ]);
    const existing: ClonePair = {
      first: { path: 'a/one.ts', start: 1, end: 10 },
      second: { path: 'b/one.ts', start: 1, end: 10 },
    };
    const extraCopy: ClonePair = {
      first: { path: 'a/one.ts', start: 1, end: 10 },
      second: { path: 'b/two.ts', start: 20, end: 30 },
    };

    // Editing an already existing pair without adding pairs or files does not report spread.
    expect(
      detectCloneComponentSpread(snapshot([existing], comp), snapshot([existing], comp), [
        { path: 'b/one.ts', lines: [{ start: 5, end: 5 }] },
      ]).diagnostics,
    ).toEqual([]);

    // Adding an extra copy within the existing component pair reports expanded_pair.
    const expanded = detectCloneComponentSpread(
      snapshot([existing], comp),
      snapshot([existing, extraCopy], comp),
      [{ path: 'b/two.ts', lines: [{ start: 22, end: 24 }] }],
    );
    expect(expanded.diagnostics).toEqual([
      {
        code: 'cross-component-duplicate-spread',
        status: 'expanded_pair',
        components: ['alpha', 'beta'],
        basePairCount: 1,
        headPairCount: 2,
        baseFileCount: 2,
        headFileCount: 3,
        affectedFiles: ['a/one.ts', 'b/one.ts', 'b/two.ts'],
        example: {
          first: { path: 'a/one.ts', start: 1, end: 10, overlapsChangedLines: false },
          second: { path: 'b/two.ts', start: 20, end: 30, overlapsChangedLines: true },
        },
      },
    ]);
  });

  it('ignores same-component clones and pairs without changed-line overlap', () => {
    const comp = inventory([
      { path: 'a/one.ts', component: 'alpha' },
      { path: 'a/two.ts', component: 'alpha' },
      { path: 'b/one.ts', component: 'beta' },
    ]);
    const sameComponent: ClonePair = {
      first: { path: 'a/one.ts', start: 1, end: 20 },
      second: { path: 'a/two.ts', start: 1, end: 20 },
    };
    const crossComponent: ClonePair = {
      first: { path: 'a/one.ts', start: 1, end: 20 },
      second: { path: 'b/one.ts', start: 1, end: 20 },
    };

    const result = detectCloneComponentSpread(
      snapshot([], comp),
      snapshot([sameComponent, crossComponent], comp),
      [{ path: 'a/two.ts', lines: [{ start: 10, end: 10 }] }],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('counts overlapping ranges as distinct pairs while deduplicating affected files', () => {
    const comp = inventory([
      { path: 'a/one.ts', component: 'alpha' },
      { path: 'b/one.ts', component: 'beta' },
    ]);
    const pair1: ClonePair = {
      first: { path: 'a/one.ts', start: 10, end: 20 },
      second: { path: 'b/one.ts', start: 10, end: 20 },
    };
    const pair2: ClonePair = {
      first: { path: 'a/one.ts', start: 15, end: 25 },
      second: { path: 'b/one.ts', start: 15, end: 25 },
    };

    const result = detectCloneComponentSpread(
      snapshot([pair1], comp),
      snapshot([pair1, pair2], comp),
      [{ path: 'a/one.ts', lines: [{ start: 22, end: 22 }] }],
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'cross-component-duplicate-spread',
        status: 'expanded_pair',
        components: ['alpha', 'beta'],
        basePairCount: 1,
        headPairCount: 2,
        baseFileCount: 2,
        headFileCount: 2,
        affectedFiles: ['a/one.ts', 'b/one.ts'],
        example: {
          first: { path: 'a/one.ts', start: 15, end: 25, overlapsChangedLines: true },
          second: { path: 'b/one.ts', start: 15, end: 25, overlapsChangedLines: false },
        },
      },
    ]);
  });

  it('detects spread caused by moved files across component boundaries', () => {
    const baseComp = inventory([
      { path: 'alpha/shared.ts', component: 'alpha' },
      { path: 'alpha/copy.ts', component: 'alpha' },
    ]);
    const headComp = inventory([
      { path: 'alpha/shared.ts', component: 'alpha' },
      { path: 'beta/copy.ts', component: 'beta' },
    ]);
    const basePair: ClonePair = {
      first: { path: 'alpha/shared.ts', start: 1, end: 15 },
      second: { path: 'alpha/copy.ts', start: 1, end: 15 },
    };
    const headPair: ClonePair = {
      first: { path: 'alpha/shared.ts', start: 1, end: 15 },
      second: { path: 'beta/copy.ts', start: 1, end: 15 },
    };

    const result = detectCloneComponentSpread(
      snapshot([basePair], baseComp),
      snapshot([headPair], headComp),
      [{ path: 'beta/copy.ts', lines: [{ start: 1, end: 15 }] }],
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'cross-component-duplicate-spread',
        status: 'newly_connected',
        components: ['alpha', 'beta'],
        basePairCount: 0,
        headPairCount: 1,
        baseFileCount: 0,
        headFileCount: 2,
        affectedFiles: ['alpha/shared.ts', 'beta/copy.ts'],
        example: {
          first: { path: 'alpha/shared.ts', start: 1, end: 15, overlapsChangedLines: false },
          second: { path: 'beta/copy.ts', start: 1, end: 15, overlapsChangedLines: true },
        },
      },
    ]);
  });

  it('rejects missing ownership, incomplete reports and incomplete inventories', () => {
    const comp = inventory([{ path: 'a/one.ts', component: 'alpha' }]);
    const pair: ClonePair = {
      first: { path: 'a/one.ts', start: 1, end: 5 },
      second: { path: 'b/unowned.ts', start: 1, end: 5 },
    };

    expect(() =>
      detectCloneComponentSpread(snapshot([], comp), snapshot([pair], comp), [
        { path: 'a/one.ts', lines: [{ start: 1, end: 1 }] },
      ]),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneComponentSpread(snapshot([pair], comp), snapshot([], comp), []),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneComponentSpread(snapshot([], comp, { complete: false }), snapshot([], comp), []),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneComponentSpread(snapshot([], comp), snapshot([], comp, { complete: false }), []),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneComponentSpread(
        snapshot([], { complete: false, files: [] }),
        snapshot([], comp),
        [],
      ),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneComponentSpread(
        snapshot([], comp),
        snapshot([], { complete: false, files: [] }),
        [],
      ),
    ).toThrow('Evidence normalization invalid_input');
  });

  it('rejects non-executed origins, bad provenance and incomparable tool runs', () => {
    const comp = inventory([{ path: 'a/one.ts', component: 'alpha' }]);

    for (const origin of ['caller_claimed', 'model_inferred'] as const) {
      expect(() =>
        detectCloneComponentSpread(snapshot([], comp, { origin }), snapshot([], comp), []),
      ).toThrow('Evidence normalization invalid_provenance');

      expect(() =>
        detectCloneComponentSpread(snapshot([], comp), snapshot([], comp, { origin }), []),
      ).toThrow('Evidence normalization invalid_provenance');
    }

    expect(() =>
      detectCloneComponentSpread(
        snapshot([], comp, { origin: 'unknown' as never }),
        snapshot([], comp),
        [],
      ),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneComponentSpread(
        snapshot([], comp, { provenance: { ...provenance, toolName: 'other' } }),
        snapshot([], comp),
        [],
      ),
    ).toThrow('Evidence normalization invalid_provenance');

    expect(() =>
      detectCloneComponentSpread(
        snapshot([], comp),
        snapshot([], comp, { provenance: { ...provenance, tier: 1 as never } }),
        [],
      ),
    ).toThrow('Evidence normalization invalid_provenance');

    expect(() =>
      detectCloneComponentSpread(
        snapshot([], comp, { provenance: { ...provenance, toolVersion: '3.9.0' } }),
        snapshot([], comp, { provenance: { ...provenance, toolVersion: '4.0.5' } }),
        [],
      ),
    ).toThrow('Evidence normalization invalid_provenance');
  });

  it('enforces input bounds, duplicate ownership, sparse arrays and changed line validation', () => {
    const comp = inventory([{ path: 'a/one.ts', component: 'alpha' }]);

    expect(() =>
      detectCloneComponentSpread(snapshot(new Array(2001), comp), snapshot([], comp), []),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneComponentSpread(snapshot([], comp), snapshot(new Array(2001), comp), []),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneComponentSpread(
        snapshot([], { complete: true, files: new Array(CLONE_COMPONENT_MAX_FILES + 1) }),
        snapshot([], comp),
        [],
      ),
    ).toThrow('Evidence normalization size_limit');

    expect(() =>
      detectCloneComponentSpread(
        snapshot([], { complete: true, files: new Array(1) }),
        snapshot([], comp),
        [],
      ),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneComponentSpread(
        snapshot(
          [],
          inventory([
            { path: 'a/one.ts', component: 'alpha' },
            { path: './a/one.ts', component: 'beta' },
          ]),
        ),
        snapshot([], comp),
        [],
      ),
    ).toThrow('Evidence normalization invalid_input');

    expect(() =>
      detectCloneComponentSpread(snapshot([], comp), snapshot([], comp), [
        { path: 'a/one.ts', lines: [{ start: 10, end: 5 }] },
      ]),
    ).toThrow('Evidence normalization invalid_changed_lines');

    expect(() =>
      detectCloneComponentSpread(
        snapshot([], inventory([{ path: 'a/one.ts', component: ' alpha ' }])),
        snapshot([], comp),
        [],
      ),
    ).toThrow('Evidence normalization invalid_input');
  });
});

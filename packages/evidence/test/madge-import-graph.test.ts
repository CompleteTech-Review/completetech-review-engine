import { describe, expect, it } from 'vitest';
import { compareImportCycles } from '../src/import-cycle-delta.js';
import { normalizeMadgeImportGraph } from '../src/madge-import-graph.js';

const revision = 'a'.repeat(40);
const snapshot = (adjacency: Record<string, string[]>, complete = true) =>
  normalizeMadgeImportGraph({ adjacency, toolVersion: 'madge@8.0.0', revision, complete });

describe('Madge import graph adapter', () => {
  it('adapts before and after maps to a deterministic cycle comparison', () => {
    const before = snapshot({
      'src/isolated.ts': [],
      'src/one/a.ts': ['src/two/b.ts', 'src/two/b.ts'],
      'src/two/b.ts': [],
      'src/two/c.ts': [],
    });
    const after = snapshot({
      'src/two/c.ts': ['src/two/c.ts'],
      'src/two/b.ts': ['src/one/a.ts'],
      'src/one/a.ts': ['src/two/b.ts', 'src/two/b.ts'],
      'src/isolated.ts': [],
    });

    expect(before).toMatchObject({ toolVersion: 'madge@8.0.0', revision, source: 'static_tool' });
    expect(before.modules).toContainEqual({ module: 'src/isolated.ts', imports: [] });
    expect(compareImportCycles({ base: before.modules, head: after.modules })).toMatchObject({
      evidenceCeiling: 'static_tool',
      cycles: [
        { status: 'new', modules: ['src/one/a.ts', 'src/two/b.ts'] },
        { status: 'new', modules: ['src/two/c.ts'], witness: ['src/two/c.ts', 'src/two/c.ts'] },
      ],
    });
    expect(
      compareImportCycles({ base: before.modules, head: after.modules }).cycles[0]?.witness,
    ).toEqual(['src/one/a.ts', 'src/two/b.ts', 'src/one/a.ts']);
  });

  it('rejects incomplete extraction and imports without a corresponding file key', () => {
    expect(() => snapshot({ 'src/a.ts': [] }, false)).toThrow('invalid Madge import graph');
    expect(() => snapshot({ 'src/a.ts': ['src/missing.ts'] })).toThrow(
      'incomplete Madge import graph',
    );
  });

  it('rejects unsafe repository paths and bounds keys and edges', () => {
    for (const adjacency of [
      { '../secret.ts': [] },
      { '/absolute.ts': [] },
      { 'src\\file.ts': [] },
      { 'src/a.ts': ['../secret.ts'] },
      Object.fromEntries(Array.from({ length: 1001 }, (_, index) => [`m${index}`, []])),
      { 'src/a.ts': Array(10001).fill('src/a.ts') },
    ]) {
      expect(() => snapshot(adjacency)).toThrow('invalid Madge import graph');
    }
  });

  it('requires pinned version and full repository revision metadata', () => {
    expect(() =>
      normalizeMadgeImportGraph({ adjacency: {}, toolVersion: '', revision, complete: true }),
    ).toThrow('invalid Madge import graph');
    expect(() =>
      normalizeMadgeImportGraph({
        adjacency: {},
        toolVersion: 'madge@8',
        revision: 'abc',
        complete: true,
      }),
    ).toThrow('invalid Madge import graph');
  });
});

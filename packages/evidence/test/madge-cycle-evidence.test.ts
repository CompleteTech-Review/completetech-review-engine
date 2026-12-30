import { describe, expect, it } from 'vitest';
import {
  MADGE_CYCLE_EVIDENCE_VERSION,
  compareMadgeCycleEvidence,
} from '../src/madge-cycle-evidence.js';
import { IMPORT_CYCLE_DELTA_VERSION } from '../src/import-cycle-delta.js';
import type { MadgeImportSnapshotInput } from '../src/madge-import-graph.js';

const BASE_REV = 'a'.repeat(40);
const HEAD_REV = 'b'.repeat(40);
const TOOL_VERSION = 'madge@8.0.0';

function snapshot(
  adjacency: Record<string, string[]>,
  overrides: Partial<MadgeImportSnapshotInput> = {},
): MadgeImportSnapshotInput {
  return {
    adjacency,
    toolVersion: TOOL_VERSION,
    revision: BASE_REV,
    complete: true,
    ...overrides,
  };
}

describe('Madge cycle evidence', () => {
  it('separates a new two-module cycle from an existing cycle and preserves isolated modules and bindings', () => {
    const baseAdjacency = {
      'src/existing/a.ts': ['src/existing/b.ts'],
      'src/existing/b.ts': ['src/existing/a.ts'],
      'src/new/x.ts': ['src/new/y.ts', 'src/new/y.ts'],
      'src/new/y.ts': [],
      'src/isolated.ts': [],
    };
    const headAdjacency = {
      'src/existing/a.ts': ['src/existing/b.ts'],
      'src/existing/b.ts': ['src/existing/a.ts'],
      'src/new/x.ts': ['src/new/y.ts', 'src/new/y.ts'],
      'src/new/y.ts': ['src/new/x.ts'],
      'src/isolated.ts': [],
      'src/other-isolated.ts': [],
    };

    const result = compareMadgeCycleEvidence({
      base: snapshot(baseAdjacency, { revision: BASE_REV }),
      head: snapshot(headAdjacency, { revision: HEAD_REV }),
      expectedBaseRevision: BASE_REV,
      expectedHeadRevision: HEAD_REV,
      expectedToolVersion: TOOL_VERSION,
    });

    expect(result).toEqual({
      adapterVersion: MADGE_CYCLE_EVIDENCE_VERSION,
      validatorVersion: IMPORT_CYCLE_DELTA_VERSION,
      source: 'static_tool',
      evidenceCeiling: 'static_tool',
      toolVersion: TOOL_VERSION,
      baseRevision: BASE_REV,
      headRevision: HEAD_REV,
      baseModuleCount: 5,
      headModuleCount: 6,
      newCycles: [
        {
          status: 'new',
          modules: ['src/new/x.ts', 'src/new/y.ts'],
          witness: ['src/new/x.ts', 'src/new/y.ts', 'src/new/x.ts'],
        },
      ],
      existingCycles: [
        {
          status: 'existing',
          modules: ['src/existing/a.ts', 'src/existing/b.ts'],
          witness: ['src/existing/a.ts', 'src/existing/b.ts', 'src/existing/a.ts'],
        },
      ],
    });
  });

  it('produces identical output regardless of adjacency key and import ordering', () => {
    const first = compareMadgeCycleEvidence({
      base: snapshot(
        {
          'src/a.ts': ['src/b.ts'],
          'src/b.ts': ['src/a.ts'],
          'src/c.ts': [],
          'src/d.ts': [],
        },
        { revision: BASE_REV },
      ),
      head: snapshot(
        {
          'src/a.ts': ['src/b.ts', 'src/c.ts'],
          'src/b.ts': ['src/a.ts'],
          'src/c.ts': ['src/d.ts'],
          'src/d.ts': ['src/c.ts'],
        },
        { revision: HEAD_REV },
      ),
      expectedBaseRevision: BASE_REV,
      expectedHeadRevision: HEAD_REV,
      expectedToolVersion: TOOL_VERSION,
    });

    const reordered = compareMadgeCycleEvidence({
      base: snapshot(
        {
          'src/d.ts': [],
          'src/c.ts': [],
          'src/b.ts': ['src/a.ts'],
          'src/a.ts': ['src/b.ts'],
        },
        { revision: BASE_REV },
      ),
      head: snapshot(
        {
          'src/d.ts': ['src/c.ts'],
          'src/c.ts': ['src/d.ts'],
          'src/b.ts': ['src/a.ts'],
          'src/a.ts': ['src/c.ts', 'src/b.ts'],
        },
        { revision: HEAD_REV },
      ),
      expectedBaseRevision: BASE_REV,
      expectedHeadRevision: HEAD_REV,
      expectedToolVersion: TOOL_VERSION,
    });

    expect(reordered).toEqual(first);
  });

  it('rejects swapped base and head revisions before comparing', () => {
    const baseAdjacency = { 'src/a.ts': [], 'src/b.ts': [] };
    const headAdjacency = { 'src/a.ts': ['src/b.ts'], 'src/b.ts': ['src/a.ts'] };

    expect(() =>
      compareMadgeCycleEvidence({
        base: snapshot(headAdjacency, { revision: HEAD_REV }),
        head: snapshot(baseAdjacency, { revision: BASE_REV }),
        expectedBaseRevision: BASE_REV,
        expectedHeadRevision: HEAD_REV,
        expectedToolVersion: TOOL_VERSION,
      }),
    ).toThrow('Madge revision binding mismatch');
  });

  it('rejects mismatched base or head revision bindings independently', () => {
    const otherRev = 'c'.repeat(40);
    const graph = { 'src/a.ts': [] };

    expect(() =>
      compareMadgeCycleEvidence({
        base: snapshot(graph, { revision: otherRev }),
        head: snapshot(graph, { revision: HEAD_REV }),
        expectedBaseRevision: BASE_REV,
        expectedHeadRevision: HEAD_REV,
        expectedToolVersion: TOOL_VERSION,
      }),
    ).toThrow('Madge revision binding mismatch');

    expect(() =>
      compareMadgeCycleEvidence({
        base: snapshot(graph, { revision: BASE_REV }),
        head: snapshot(graph, { revision: otherRev }),
        expectedBaseRevision: BASE_REV,
        expectedHeadRevision: HEAD_REV,
        expectedToolVersion: TOOL_VERSION,
      }),
    ).toThrow('Madge revision binding mismatch');
  });

  it('rejects truncated graphs in either base or head snapshot', () => {
    const graph = { 'src/a.ts': [] };

    expect(() =>
      compareMadgeCycleEvidence({
        base: snapshot(graph, { revision: BASE_REV, complete: false }),
        head: snapshot(graph, { revision: HEAD_REV, complete: true }),
        expectedBaseRevision: BASE_REV,
        expectedHeadRevision: HEAD_REV,
        expectedToolVersion: TOOL_VERSION,
      }),
    ).toThrow('invalid Madge import graph');

    expect(() =>
      compareMadgeCycleEvidence({
        base: snapshot(graph, { revision: BASE_REV, complete: true }),
        head: snapshot(graph, { revision: HEAD_REV, complete: false }),
        expectedBaseRevision: BASE_REV,
        expectedHeadRevision: HEAD_REV,
        expectedToolVersion: TOOL_VERSION,
      }),
    ).toThrow('invalid Madge import graph');
  });

  it('rejects missing dependency targets in either base or head snapshot', () => {
    const completeGraph = { 'src/a.ts': [] };
    const missingTargetGraph = { 'src/a.ts': ['src/missing.ts'] };

    expect(() =>
      compareMadgeCycleEvidence({
        base: snapshot(missingTargetGraph, { revision: BASE_REV }),
        head: snapshot(completeGraph, { revision: HEAD_REV }),
        expectedBaseRevision: BASE_REV,
        expectedHeadRevision: HEAD_REV,
        expectedToolVersion: TOOL_VERSION,
      }),
    ).toThrow('incomplete Madge import graph');

    expect(() =>
      compareMadgeCycleEvidence({
        base: snapshot(completeGraph, { revision: BASE_REV }),
        head: snapshot(missingTargetGraph, { revision: HEAD_REV }),
        expectedBaseRevision: BASE_REV,
        expectedHeadRevision: HEAD_REV,
        expectedToolVersion: TOOL_VERSION,
      }),
    ).toThrow('incomplete Madge import graph');
  });

  it('rejects mismatched pinned Madge tool versions', () => {
    const graph = { 'src/a.ts': [] };

    expect(() =>
      compareMadgeCycleEvidence({
        base: snapshot(graph, { revision: BASE_REV, toolVersion: 'madge@7.0.0' }),
        head: snapshot(graph, { revision: HEAD_REV, toolVersion: TOOL_VERSION }),
        expectedBaseRevision: BASE_REV,
        expectedHeadRevision: HEAD_REV,
        expectedToolVersion: TOOL_VERSION,
      }),
    ).toThrow('Madge tool version mismatch');

    expect(() =>
      compareMadgeCycleEvidence({
        base: snapshot(graph, { revision: BASE_REV, toolVersion: TOOL_VERSION }),
        head: snapshot(graph, { revision: HEAD_REV, toolVersion: 'madge@8.0.1' }),
        expectedBaseRevision: BASE_REV,
        expectedHeadRevision: HEAD_REV,
        expectedToolVersion: TOOL_VERSION,
      }),
    ).toThrow('Madge tool version mismatch');
  });

  it('rejects malformed expected input bindings', () => {
    const graph = { 'src/a.ts': [] };
    const valid = {
      base: snapshot(graph, { revision: BASE_REV }),
      head: snapshot(graph, { revision: HEAD_REV }),
      expectedBaseRevision: BASE_REV,
      expectedHeadRevision: HEAD_REV,
      expectedToolVersion: TOOL_VERSION,
    };

    expect(() => compareMadgeCycleEvidence(null as never)).toThrow(
      'invalid Madge cycle evidence input',
    );
    expect(() => compareMadgeCycleEvidence({ ...valid, expectedBaseRevision: 'short' })).toThrow(
      'invalid Madge cycle evidence input',
    );
    expect(() => compareMadgeCycleEvidence({ ...valid, expectedHeadRevision: 'short' })).toThrow(
      'invalid Madge cycle evidence input',
    );
    expect(() => compareMadgeCycleEvidence({ ...valid, expectedToolVersion: '' })).toThrow(
      'invalid Madge cycle evidence input',
    );
    expect(() =>
      compareMadgeCycleEvidence({ ...valid, expectedToolVersion: 'madge 8.0.0' }),
    ).toThrow('invalid Madge cycle evidence input');
  });
});

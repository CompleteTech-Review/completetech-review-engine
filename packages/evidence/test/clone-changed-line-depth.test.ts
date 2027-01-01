import { describe, expect, it } from 'vitest';
import {
  compareCloneChangedLineDepth,
  measureCloneChangedLineDepth,
  CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE,
  type CloneChangedLineDepthSnapshot,
} from '../src/clone-changed-line-depth.js';
import type { ChangedFile } from '../src/changed-lines.js';
import type { CloneBlockGrowthSettings } from '../src/clone-block-growth.js';

const settings: CloneBlockGrowthSettings = {
  toolName: 'jscpd',
  toolVersion: '4.0.5',
  settingsFingerprint: 'sha256:min-lines-10-ignore-comments',
};

const otherSettings: CloneBlockGrowthSettings = {
  toolName: 'jscpd',
  toolVersion: '4.0.5',
  settingsFingerprint: 'sha256:min-lines-5-default',
};

const block = (path: string, start: number, end: number) => ({ path, start, end });

const snapshot = (
  pairs: CloneChangedLineDepthSnapshot['pairs'],
  overrides: Partial<CloneChangedLineDepthSnapshot> = {},
): CloneChangedLineDepthSnapshot => ({
  settings,
  coverage: 'complete',
  pairs,
  ...overrides,
});

describe('clone changed-line depth', () => {
  it('detects a third copy added without changing overall covered line count', () => {
    const changedFiles: readonly ChangedFile[] = [
      { path: 'a.ts', lines: [{ start: 10, end: 30 }] },
    ];
    const base = snapshot([{ first: block('a.ts', 10, 30), second: block('b.ts', 10, 30) }]);
    const head = snapshot([
      { first: block('a.ts', 10, 30), second: block('b.ts', 10, 30) },
      { first: block('a.ts', 10, 30), second: block('c.ts', 10, 30) },
    ]);

    expect(measureCloneChangedLineDepth({ snapshot: base, changedFiles })).toEqual({
      status: 'complete',
      evidenceCeiling: 'static_tool',
      settings,
      maxPeersPerRange: CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE,
      files: [
        {
          path: 'a.ts',
          ranges: [
            { start: 10, end: 30, depth: 1, peers: [block('b.ts', 10, 30)], omittedPeerCount: 0 },
          ],
        },
      ],
    });

    expect(measureCloneChangedLineDepth({ snapshot: head, changedFiles })).toEqual({
      status: 'complete',
      evidenceCeiling: 'static_tool',
      settings,
      maxPeersPerRange: CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE,
      files: [
        {
          path: 'a.ts',
          ranges: [
            {
              start: 10,
              end: 30,
              depth: 2,
              peers: [block('b.ts', 10, 30), block('c.ts', 10, 30)],
              omittedPeerCount: 0,
            },
          ],
        },
      ],
    });

    expect(
      compareCloneChangedLineDepth({
        base,
        head,
        changedFiles,
        correspondences: [
          { basePath: 'a.ts', baseStart: 10, headPath: 'a.ts', headStart: 10, lineCount: 21 },
        ],
      }),
    ).toEqual({
      status: 'comparable',
      evidenceCeiling: 'static_tool',
      settings,
      maxPeersPerRange: CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE,
      changes: [
        {
          headPath: 'a.ts',
          headStart: 10,
          headEnd: 30,
          basePath: 'a.ts',
          baseStart: 10,
          baseEnd: 30,
          baseDepth: 1,
          headDepth: 2,
          delta: 1,
          headPeers: [block('b.ts', 10, 30), block('c.ts', 10, 30)],
          headOmittedPeerCount: 0,
        },
      ],
    });
  });

  it('normalizes mirrored pairs and overlapping observations for the same peer', () => {
    const changedFiles: readonly ChangedFile[] = [
      { path: 'a.ts', lines: [{ start: 1, end: 50 }] },
      { path: 'b.ts', lines: [{ start: 1, end: 50 }] },
    ];
    const report = snapshot([
      { first: block('a.ts', 10, 40), second: block('b.ts', 20, 50) },
      { first: block('b.ts', 20, 50), second: block('a.ts', 10, 40) },
      { first: block('a.ts', 15, 25), second: block('b.ts', 20, 50) },
      { first: block('a.ts', 10, 40), second: block('a.ts', 10, 40) },
    ]);

    expect(measureCloneChangedLineDepth({ snapshot: report, changedFiles })).toEqual({
      status: 'complete',
      evidenceCeiling: 'static_tool',
      settings,
      maxPeersPerRange: CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE,
      files: [
        {
          path: 'a.ts',
          ranges: [
            { start: 10, end: 40, depth: 1, peers: [block('b.ts', 20, 50)], omittedPeerCount: 0 },
          ],
        },
        {
          path: 'b.ts',
          ranges: [
            { start: 20, end: 50, depth: 1, peers: [block('a.ts', 10, 40)], omittedPeerCount: 0 },
          ],
        },
      ],
    });
  });

  it('handles disjoint intervals and adjacent endpoints without inflating depth', () => {
    const changedFiles: readonly ChangedFile[] = [
      {
        path: 'a.ts',
        lines: [
          { start: 1, end: 10 },
          { start: 15, end: 25 },
        ],
      },
    ];
    const report = snapshot([
      { first: block('a.ts', 1, 5), second: block('b.ts', 1, 5) },
      { first: block('a.ts', 6, 10), second: block('b.ts', 1, 5) },
      { first: block('a.ts', 15, 20), second: block('b.ts', 1, 5) },
      { first: block('a.ts', 20, 25), second: block('c.ts', 1, 6) },
    ]);

    expect(measureCloneChangedLineDepth({ snapshot: report, changedFiles })).toEqual({
      status: 'complete',
      evidenceCeiling: 'static_tool',
      settings,
      maxPeersPerRange: CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE,
      files: [
        {
          path: 'a.ts',
          ranges: [
            { start: 1, end: 10, depth: 1, peers: [block('b.ts', 1, 5)], omittedPeerCount: 0 },
            { start: 15, end: 19, depth: 1, peers: [block('b.ts', 1, 5)], omittedPeerCount: 0 },
            {
              start: 20,
              end: 20,
              depth: 2,
              peers: [block('b.ts', 1, 5), block('c.ts', 1, 6)],
              omittedPeerCount: 0,
            },
            { start: 21, end: 25, depth: 1, peers: [block('c.ts', 1, 6)], omittedPeerCount: 0 },
          ],
        },
      ],
    });
  });

  it('keeps adjacent ranges separate when equal depth comes from different peers', () => {
    const changedFiles: readonly ChangedFile[] = [{ path: 'a.ts', lines: [{ start: 1, end: 20 }] }];
    const report = snapshot([
      { first: block('a.ts', 1, 10), second: block('b.ts', 1, 10) },
      { first: block('a.ts', 11, 20), second: block('c.ts', 1, 10) },
    ]);

    const result = measureCloneChangedLineDepth({ snapshot: report, changedFiles });
    expect(result.status).toBe('complete');
    if (result.status === 'complete') {
      expect(result.files[0]?.ranges).toEqual([
        { start: 1, end: 10, depth: 1, peers: [block('b.ts', 1, 10)], omittedPeerCount: 0 },
        { start: 11, end: 20, depth: 1, peers: [block('c.ts', 1, 10)], omittedPeerCount: 0 },
      ]);
    }
  });

  it('bounds peer locations per range and reports omitted peer count', () => {
    const changedFiles: readonly ChangedFile[] = [{ path: 'a.ts', lines: [{ start: 1, end: 10 }] }];
    const report = snapshot([
      { first: block('a.ts', 1, 10), second: block('d.ts', 1, 10) },
      { first: block('a.ts', 1, 10), second: block('b.ts', 1, 10) },
      { first: block('a.ts', 1, 10), second: block('c.ts', 1, 10) },
    ]);

    expect(
      measureCloneChangedLineDepth({ snapshot: report, changedFiles, maxPeersPerRange: 2 }),
    ).toEqual({
      status: 'complete',
      evidenceCeiling: 'static_tool',
      settings,
      maxPeersPerRange: 2,
      files: [
        {
          path: 'a.ts',
          ranges: [
            {
              start: 1,
              end: 10,
              depth: 3,
              peers: [block('b.ts', 1, 10), block('c.ts', 1, 10)],
              omittedPeerCount: 1,
            },
          ],
        },
      ],
    });
  });

  it('uses interval operations for large spans without expanding lines', () => {
    const changedFiles: readonly ChangedFile[] = [
      { path: 'large.ts', lines: [{ start: 1, end: 200_000 }] },
    ];
    const report = snapshot([
      { first: block('large.ts', 1, 200_000), second: block('peer1.ts', 1, 200_000) },
      { first: block('large.ts', 50_000, 150_000), second: block('peer2.ts', 1, 100_001) },
    ]);

    const result = measureCloneChangedLineDepth({ snapshot: report, changedFiles });
    expect(result).toEqual({
      status: 'complete',
      evidenceCeiling: 'static_tool',
      settings,
      maxPeersPerRange: CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE,
      files: [
        {
          path: 'large.ts',
          ranges: [
            {
              start: 1,
              end: 49_999,
              depth: 1,
              peers: [block('peer1.ts', 1, 200_000)],
              omittedPeerCount: 0,
            },
            {
              start: 50_000,
              end: 150_000,
              depth: 2,
              peers: [block('peer1.ts', 1, 200_000), block('peer2.ts', 1, 100_001)],
              omittedPeerCount: 0,
            },
            {
              start: 150_001,
              end: 200_000,
              depth: 1,
              peers: [block('peer1.ts', 1, 200_000)],
              omittedPeerCount: 0,
            },
          ],
        },
      ],
    });
  });

  it('compares only explicitly corresponding lines and supports shifted line numbers', () => {
    const changedFiles: readonly ChangedFile[] = [
      { path: 'head.ts', lines: [{ start: 100, end: 120 }] },
    ];
    const base = snapshot([
      { first: block('base.ts', 10, 15), second: block('p1.ts', 1, 6) },
      { first: block('unmapped.ts', 1, 10), second: block('p2.ts', 1, 10) },
    ]);
    const head = snapshot([
      { first: block('head.ts', 100, 105), second: block('p1.ts', 1, 6) },
      { first: block('head.ts', 100, 105), second: block('p3.ts', 1, 6) },
      { first: block('head.ts', 110, 120), second: block('p4.ts', 1, 11) },
    ]);

    const result = compareCloneChangedLineDepth({
      base,
      head,
      changedFiles,
      correspondences: [
        { basePath: 'base.ts', baseStart: 10, headPath: 'head.ts', headStart: 100, lineCount: 6 },
      ],
    });

    expect(result).toEqual({
      status: 'comparable',
      evidenceCeiling: 'static_tool',
      settings,
      maxPeersPerRange: CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE,
      changes: [
        {
          headPath: 'head.ts',
          headStart: 100,
          headEnd: 105,
          basePath: 'base.ts',
          baseStart: 10,
          baseEnd: 15,
          baseDepth: 1,
          headDepth: 2,
          delta: 1,
          headPeers: [block('p1.ts', 1, 6), block('p3.ts', 1, 6)],
          headOmittedPeerCount: 0,
        },
      ],
    });
  });

  it('reports unavailable scans and detector settings mismatches as incomplete/incomparable', () => {
    const changedFiles: readonly ChangedFile[] = [{ path: 'a.ts', lines: [{ start: 1, end: 10 }] }];
    const complete = snapshot([]);
    const unavailable = snapshot([], { coverage: 'unavailable' });
    const mismatched = snapshot([], { settings: otherSettings });

    expect(measureCloneChangedLineDepth({ snapshot: unavailable, changedFiles })).toEqual({
      status: 'incomplete',
      reason: 'unavailable_scan',
      evidenceCeiling: 'static_tool',
      maxPeersPerRange: CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE,
      files: [],
    });

    expect(measureCloneChangedLineDepth({ snapshot: undefined, changedFiles }).status).toBe(
      'incomplete',
    );
    expect(
      measureCloneChangedLineDepth({ snapshot: complete, changedFiles: undefined }).status,
    ).toBe('incomplete');

    expect(
      compareCloneChangedLineDepth({
        base: unavailable,
        head: complete,
        changedFiles,
        correspondences: [],
      }),
    ).toEqual({
      status: 'incomparable',
      reason: 'unavailable_scan',
      evidenceCeiling: 'static_tool',
      maxPeersPerRange: CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE,
      changes: [],
    });

    expect(
      compareCloneChangedLineDepth({
        base: complete,
        head: mismatched,
        changedFiles,
        correspondences: [],
      }),
    ).toEqual({
      status: 'incomparable',
      reason: 'detector_settings_mismatch',
      evidenceCeiling: 'static_tool',
      maxPeersPerRange: CLONE_CHANGED_LINE_DEPTH_MAX_PEERS_PER_RANGE,
      changes: [],
    });
  });
});

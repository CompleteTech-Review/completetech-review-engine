import { describe, expect, it } from 'vitest';
import {
  compareLockReleasePaths,
  LOCK_RELEASE_PATHS_VERSION,
  type LockControlEdge,
  type LockControlNode,
  type LockReleaseSnapshot,
  type LockReleaseSpan,
} from '../src/lock-release-paths.js';

const span = (startLine: number, endLine = startLine, file = 'section.ts'): LockReleaseSpan => ({
  file,
  startLine,
  startColumn: 1,
  endLine,
  endColumn: 10,
});

const snapshot = (
  nodes: LockControlNode[],
  edges: LockControlEdge[],
  overrides: Partial<LockReleaseSnapshot> = {},
): LockReleaseSnapshot => ({
  complete: true,
  exitEvidenceComplete: true,
  entryNodeId: 'entry',
  targetAcquisitionId: 'acq-1',
  targetLockId: 'mutex-a',
  nodes,
  edges,
  ...overrides,
});

const compare = (before: LockReleaseSnapshot, after: LockReleaseSnapshot) =>
  compareLockReleasePaths({ before, after });

describe('offline lock release path checking', () => {
  it('reports a newly uncovered ordinary exit with witness path and spans', () => {
    const baseNodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      { nodeId: 'acq', kind: 'acquire', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(2) },
      { nodeId: 'body', kind: 'step', span: span(3) },
      { nodeId: 'rel', kind: 'release', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(4) },
      { nodeId: 'exit', kind: 'exit', span: span(5) },
    ];
    const before = snapshot(baseNodes, [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'body', kind: 'normal' },
      { from: 'body', to: 'rel', kind: 'normal' },
      { from: 'rel', to: 'exit', kind: 'normal' },
    ]);
    const after = snapshot(baseNodes, [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'body', kind: 'normal' },
      { from: 'body', to: 'exit', kind: 'normal' },
    ]);

    const result = compare(before, after);
    expect(result.checkerVersion).toBe(LOCK_RELEASE_PATHS_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toEqual([
      {
        acquisitionId: 'acq-1',
        lockId: 'mutex-a',
        exitNodeId: 'exit',
        exitKind: 'ordinary',
        witness: [
          { nodeId: 'entry', nodeKind: 'entry', span: span(1) },
          { nodeId: 'acq', nodeKind: 'acquire', edgeKindFromPrev: 'normal', span: span(2) },
          { nodeId: 'body', nodeKind: 'step', edgeKindFromPrev: 'normal', span: span(3) },
          { nodeId: 'exit', nodeKind: 'exit', edgeKindFromPrev: 'normal', span: span(5) },
        ],
        witnessTruncated: false,
        acquisitionSpan: span(2),
        exitSpan: span(5),
        spans: [span(2), span(5)],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report an exit that was already uncovered in before', () => {
    const nodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      { nodeId: 'acq', kind: 'acquire', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(2) },
      { nodeId: 'exit', kind: 'exit', span: span(3) },
    ];
    const edges: LockControlEdge[] = [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'exit', kind: 'normal' },
    ];
    const result = compare(snapshot(nodes, edges), snapshot(nodes, edges));
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('tracks early returns and supplied exceptional edges separately', () => {
    const nodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      { nodeId: 'acq', kind: 'acquire', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(2) },
      { nodeId: 'rel', kind: 'release', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(3) },
      { nodeId: 'ret', kind: 'return', span: span(4) },
      { nodeId: 'err', kind: 'throw', span: span(5) },
    ];
    const before = snapshot(nodes, [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'rel', kind: 'normal' },
      { from: 'rel', to: 'ret', kind: 'early-return' },
      { from: 'rel', to: 'err', kind: 'exception' },
    ]);
    const after = snapshot(nodes, [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'ret', kind: 'early-return' },
      { from: 'acq', to: 'err', kind: 'exception' },
    ]);

    const result = compare(before, after);
    expect(result.findings.map((finding) => [finding.exitNodeId, finding.exitKind])).toEqual([
      ['err', 'exception'],
      ['ret', 'early-return'],
    ]);
  });

  it('honors explicit finally and deferred cleanup across multiple cleanup branches', () => {
    const nodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      { nodeId: 'acq', kind: 'acquire', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(2) },
      { nodeId: 'branch', kind: 'step', span: span(3) },
      {
        nodeId: 'clean-finally',
        kind: 'cleanup',
        cleanupKind: 'finally',
        acquisitionId: 'acq-1',
        lockId: 'mutex-a',
        span: span(4),
      },
      {
        nodeId: 'clean-defer',
        kind: 'cleanup',
        cleanupKind: 'defer',
        acquisitionId: 'acq-1',
        lockId: 'mutex-a',
        span: span(5),
      },
      { nodeId: 'exit', kind: 'exit', span: span(6) },
    ];
    const covered = snapshot(nodes, [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'branch', kind: 'normal' },
      { from: 'branch', to: 'clean-finally', kind: 'finally' },
      { from: 'branch', to: 'clean-defer', kind: 'defer' },
      { from: 'clean-finally', to: 'exit', kind: 'normal' },
      { from: 'clean-defer', to: 'exit', kind: 'normal' },
    ]);
    const broken = snapshot(nodes, [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'branch', kind: 'normal' },
      { from: 'branch', to: 'clean-finally', kind: 'finally' },
      { from: 'clean-finally', to: 'exit', kind: 'normal' },
      { from: 'branch', to: 'exit', kind: 'defer' },
    ]);

    expect(compare(covered, covered).findings).toEqual([]);
    const result = compare(covered, broken);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.exitNodeId).toBe('exit');
    expect(result.findings[0]?.witness.map((step) => step.nodeId)).toEqual([
      'entry',
      'acq',
      'branch',
      'exit',
    ]);
  });

  it('handles conditional acquisition failure without reporting a false leak', () => {
    const nodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      {
        nodeId: 'try-acq',
        kind: 'acquire',
        acquisitionId: 'acq-1',
        lockId: 'mutex-a',
        conditionalAcquire: true,
        span: span(2),
      },
      { nodeId: 'rel', kind: 'release', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(3) },
      { nodeId: 'ret-fail', kind: 'return', span: span(4) },
      { nodeId: 'exit', kind: 'exit', span: span(5) },
    ];
    const edges: LockControlEdge[] = [
      { from: 'entry', to: 'try-acq', kind: 'normal' },
      { from: 'try-acq', to: 'ret-fail', kind: 'acquire-failed' },
      { from: 'try-acq', to: 'rel', kind: 'acquire-succeeded' },
      { from: 'rel', to: 'exit', kind: 'normal' },
    ];
    const result = compare(snapshot(nodes, edges), snapshot(nodes, edges));
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('keeps nested acquisitions of the same lock distinct', () => {
    const nodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      {
        nodeId: 'acq-outer',
        kind: 'acquire',
        acquisitionId: 'acq-outer',
        lockId: 'mutex-a',
        span: span(2),
      },
      {
        nodeId: 'acq-inner',
        kind: 'acquire',
        acquisitionId: 'acq-inner',
        lockId: 'mutex-a',
        span: span(3),
      },
      {
        nodeId: 'rel-inner',
        kind: 'release',
        acquisitionId: 'acq-inner',
        lockId: 'mutex-a',
        span: span(4),
      },
      {
        nodeId: 'rel-outer',
        kind: 'release',
        acquisitionId: 'acq-outer',
        lockId: 'mutex-a',
        span: span(5),
      },
      { nodeId: 'exit', kind: 'exit', span: span(6) },
    ];
    const before = snapshot(
      nodes,
      [
        { from: 'entry', to: 'acq-outer', kind: 'normal' },
        { from: 'acq-outer', to: 'acq-inner', kind: 'normal' },
        { from: 'acq-inner', to: 'rel-inner', kind: 'normal' },
        { from: 'rel-inner', to: 'rel-outer', kind: 'normal' },
        { from: 'rel-outer', to: 'exit', kind: 'normal' },
      ],
      { targetAcquisitionId: 'acq-outer' },
    );
    const after = snapshot(
      nodes,
      [
        { from: 'entry', to: 'acq-outer', kind: 'normal' },
        { from: 'acq-outer', to: 'acq-inner', kind: 'normal' },
        { from: 'acq-inner', to: 'rel-inner', kind: 'normal' },
        { from: 'rel-inner', to: 'exit', kind: 'normal' },
      ],
      { targetAcquisitionId: 'acq-outer' },
    );

    const result = compare(before, after);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.acquisitionId).toBe('acq-outer');
    expect(result.findings[0]?.acquisitionSpan).toEqual(span(2));
  });

  it('honors caller-declared ownership transfers', () => {
    const nodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      { nodeId: 'acq', kind: 'acquire', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(2) },
      {
        nodeId: 'handoff',
        kind: 'transfer',
        acquisitionId: 'acq-1',
        lockId: 'mutex-a',
        targetOwner: 'worker-guard',
        span: span(3),
      },
      { nodeId: 'exit', kind: 'exit', span: span(4) },
    ];
    const edges: LockControlEdge[] = [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'handoff', kind: 'normal' },
      { from: 'handoff', to: 'exit', kind: 'normal' },
    ];
    const result = compare(snapshot(nodes, edges), snapshot(nodes, edges));
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('terminates cleanly on loops with balanced ownership', () => {
    const nodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      { nodeId: 'loop', kind: 'step', span: span(2) },
      { nodeId: 'acq', kind: 'acquire', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(3) },
      { nodeId: 'work', kind: 'step', span: span(4) },
      { nodeId: 'rel', kind: 'release', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(5) },
      { nodeId: 'exit', kind: 'exit', span: span(6) },
    ];
    const edges: LockControlEdge[] = [
      { from: 'entry', to: 'loop', kind: 'normal' },
      { from: 'loop', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'work', kind: 'normal' },
      { from: 'work', to: 'rel', kind: 'normal' },
      { from: 'rel', to: 'loop', kind: 'loop-back' },
      { from: 'loop', to: 'exit', kind: 'normal' },
    ];
    const result = compare(snapshot(nodes, edges), snapshot(nodes, edges));
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('reports ambiguous aliasing as inconclusive instead of a finding', () => {
    const nodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      { nodeId: 'acq', kind: 'acquire', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(2) },
      {
        nodeId: 'rel-alias',
        kind: 'release',
        lockId: 'mutex-a',
        aliasAmbiguous: true,
        span: span(3),
      },
      { nodeId: 'exit', kind: 'exit', span: span(4) },
    ];
    const before = snapshot(
      nodes.map((node) =>
        node.nodeId === 'rel-alias'
          ? { ...node, acquisitionId: 'acq-1', aliasAmbiguous: false }
          : node,
      ),
      [
        { from: 'entry', to: 'acq', kind: 'normal' },
        { from: 'acq', to: 'rel-alias', kind: 'normal' },
        { from: 'rel-alias', to: 'exit', kind: 'normal' },
      ],
    );
    const after = snapshot(nodes, [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'rel-alias', kind: 'normal' },
      { from: 'rel-alias', to: 'exit', kind: 'normal' },
    ]);

    const result = compare(before, after);
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeId: 'rel-alias', reason: 'ambiguous-aliasing' }),
      ]),
    );
  });

  it('reports incomplete snapshots and incomplete exit evidence as inconclusive', () => {
    const nodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      { nodeId: 'acq', kind: 'acquire', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(2) },
      { nodeId: 'exit', kind: 'exit', span: span(3) },
    ];
    const edges: LockControlEdge[] = [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'exit', kind: 'normal' },
    ];

    const incompleteSnapshot = compare(
      snapshot(nodes, edges, { complete: false }),
      snapshot(nodes, edges),
    );
    expect(incompleteSnapshot.findings).toEqual([]);
    expect(incompleteSnapshot.inconclusive).toEqual([{ reason: 'incomplete-snapshot' }]);

    const incompleteExits = compare(
      snapshot(nodes, edges),
      snapshot(nodes, edges, { exitEvidenceComplete: false }),
    );
    expect(incompleteExits.findings).toEqual([]);
    expect(incompleteExits.inconclusive).toEqual([{ reason: 'incomplete-exit-evidence' }]);
  });

  it('produces deterministic diagnostics regardless of edge input order', () => {
    const nodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      { nodeId: 'acq', kind: 'acquire', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(2) },
      { nodeId: 'rel', kind: 'release', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(3) },
      { nodeId: 'exit-a', kind: 'exit', span: span(4) },
      { nodeId: 'exit-b', kind: 'return', span: span(5) },
    ];
    const before = snapshot(nodes, [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'rel', kind: 'normal' },
      { from: 'rel', to: 'exit-a', kind: 'normal' },
      { from: 'rel', to: 'exit-b', kind: 'early-return' },
    ]);
    const edgesOne: LockControlEdge[] = [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 'exit-b', kind: 'early-return' },
      { from: 'acq', to: 'exit-a', kind: 'normal' },
    ];
    const edgesTwo = [...edgesOne].reverse();

    expect(compare(before, snapshot(nodes, edgesOne))).toEqual(
      compare(before, snapshot(nodes, edgesTwo)),
    );
  });

  it('bounds witness paths for long paths leaving a critical section', () => {
    const stepCount = 70;
    const nodes: LockControlNode[] = [
      { nodeId: 'entry', kind: 'entry', span: span(1) },
      { nodeId: 'acq', kind: 'acquire', acquisitionId: 'acq-1', lockId: 'mutex-a', span: span(2) },
    ];
    const beforeEdges: LockControlEdge[] = [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 's0', kind: 'normal' },
    ];
    const afterEdges: LockControlEdge[] = [
      { from: 'entry', to: 'acq', kind: 'normal' },
      { from: 'acq', to: 's0', kind: 'normal' },
    ];
    for (let index = 0; index < stepCount; index++) {
      nodes.push({ nodeId: `s${index}`, kind: 'step', span: span(3 + index) });
      if (index < stepCount - 1) {
        const edge: LockControlEdge = { from: `s${index}`, to: `s${index + 1}`, kind: 'normal' };
        beforeEdges.push(edge);
        afterEdges.push(edge);
      }
    }
    nodes.push({
      nodeId: 'rel',
      kind: 'release',
      acquisitionId: 'acq-1',
      lockId: 'mutex-a',
      span: span(80),
    });
    nodes.push({ nodeId: 'exit', kind: 'exit', span: span(81) });
    beforeEdges.push(
      { from: `s${stepCount - 1}`, to: 'rel', kind: 'normal' },
      { from: 'rel', to: 'exit', kind: 'normal' },
    );
    afterEdges.push({ from: `s${stepCount - 1}`, to: 'exit', kind: 'normal' });

    const result = compare(snapshot(nodes, beforeEdges), snapshot(nodes, afterEdges));
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.witnessTruncated).toBe(true);
    expect(result.findings[0]?.witness).toHaveLength(64);
    expect(result.findings[0]?.witness[63]?.nodeId).toBe('exit');
    expect(result.findings[0]?.exitSpan).toEqual(span(81));
  });

  it('rejects invalid normalized inputs', () => {
    const valid = snapshot(
      [
        { nodeId: 'entry', kind: 'entry', span: span(1) },
        {
          nodeId: 'acq',
          kind: 'acquire',
          acquisitionId: 'acq-1',
          lockId: 'mutex-a',
          span: span(2),
        },
      ],
      [{ from: 'entry', to: 'acq', kind: 'normal' }],
    );
    expect(() =>
      compareLockReleasePaths({
        before: valid,
        after: {
          ...valid,
          nodes: [
            {
              nodeId: 'entry',
              kind: 'entry',
              span: { file: 'a.ts', startLine: 5, startColumn: 1, endLine: 2, endColumn: 1 },
            },
          ],
        },
      }),
    ).toThrow('invalid normalized input');
  });
});

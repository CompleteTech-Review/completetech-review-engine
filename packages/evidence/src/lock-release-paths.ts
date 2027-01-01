/**
 * Checks caller-normalized control-flow observations for paths that leave a critical
 * section without releasing or transferring one tracked lock acquisition identity.
 * It does not parse application code, infer aliases, or make runtime race claims.
 */
export const LOCK_RELEASE_PATHS_VERSION = '1.0.0';

const NODE_LIMIT = 500;
const EDGE_LIMIT = 1500;
const WITNESS_LIMIT = 64;
const STATE_EXPLORATION_LIMIT = 5000;
const MAX_ID_LENGTH = 256;
const MAX_FILE_LENGTH = 512;

export type LockControlNodeKind =
  'entry' | 'step' | 'acquire' | 'release' | 'transfer' | 'cleanup' | 'return' | 'throw' | 'exit';

export type LockControlEdgeKind =
  | 'normal'
  | 'early-return'
  | 'exception'
  | 'finally'
  | 'defer'
  | 'acquire-succeeded'
  | 'acquire-failed'
  | 'loop-back';

export type LockExitKind = 'ordinary' | 'early-return' | 'exception';

export interface LockReleaseSpan {
  readonly file: string;
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
}

export interface LockControlNode {
  readonly nodeId: string;
  readonly kind: LockControlNodeKind;
  /** Caller-assigned identity for a single acquire operation; nested acquires use distinct IDs. */
  readonly acquisitionId?: string;
  /** Caller-assigned identity for the underlying lock object. */
  readonly lockId?: string;
  /** Caller-declared destination owner for `transfer` nodes. */
  readonly targetOwner?: string;
  /** Explicit cleanup form for `cleanup` nodes. */
  readonly cleanupKind?: 'finally' | 'defer';
  /** True when an `acquire` node may fail and only `acquire-succeeded` takes ownership. */
  readonly conditionalAcquire?: boolean;
  /** True when alias analysis could not uniquely resolve which acquisition this node affects. */
  readonly aliasAmbiguous?: boolean;
  readonly span: LockReleaseSpan;
}

export interface LockControlEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: LockControlEdgeKind;
}

export interface LockReleaseSnapshot {
  readonly complete: boolean;
  readonly exitEvidenceComplete: boolean;
  readonly entryNodeId: string;
  readonly targetAcquisitionId: string;
  readonly targetLockId: string;
  readonly nodes: readonly LockControlNode[];
  readonly edges: readonly LockControlEdge[];
}

export interface LockReleasePathsInput {
  readonly before: LockReleaseSnapshot;
  readonly after: LockReleaseSnapshot;
}

export interface LockReleaseWitnessStep {
  readonly nodeId: string;
  readonly nodeKind: LockControlNodeKind;
  readonly edgeKindFromPrev?: LockControlEdgeKind;
  readonly span: LockReleaseSpan;
}

export interface NewlyUncoveredLockExit {
  readonly acquisitionId: string;
  readonly lockId: string;
  readonly exitNodeId: string;
  readonly exitKind: LockExitKind;
  readonly witness: readonly LockReleaseWitnessStep[];
  readonly witnessTruncated: boolean;
  readonly acquisitionSpan: LockReleaseSpan;
  readonly exitSpan: LockReleaseSpan;
  readonly spans: readonly LockReleaseSpan[];
  readonly evidenceLevel: 'model_inferred';
}

export type LockReleaseInconclusiveReason =
  | 'incomplete-snapshot'
  | 'incomplete-exit-evidence'
  | 'ambiguous-aliasing'
  | 'mismatched-acquisition'
  | 'missing-target-acquisition'
  | 'exploration-limit-exceeded'
  | 'unterminated-path';

export interface LockReleaseInconclusive {
  readonly exitNodeId?: string;
  readonly nodeId?: string;
  readonly reason: LockReleaseInconclusiveReason;
}

export interface LockReleasePathsReport {
  readonly checkerVersion: typeof LOCK_RELEASE_PATHS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly NewlyUncoveredLockExit[];
  readonly inconclusive: readonly LockReleaseInconclusive[];
}

const NODE_KINDS = new Set<string>([
  'entry',
  'step',
  'acquire',
  'release',
  'transfer',
  'cleanup',
  'return',
  'throw',
  'exit',
]);

const EDGE_KINDS = new Set<string>([
  'normal',
  'early-return',
  'exception',
  'finally',
  'defer',
  'acquire-succeeded',
  'acquire-failed',
  'loop-back',
]);

const EXIT_NODE_KINDS = new Set<LockControlNodeKind>(['return', 'throw', 'exit']);

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function isId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function normalizeSpan(value: unknown): LockReleaseSpan {
  if (
    !isRecord(value) ||
    typeof value.file !== 'string' ||
    value.file.length === 0 ||
    value.file.length > MAX_FILE_LENGTH ||
    !Number.isSafeInteger(value.startLine) ||
    (value.startLine as number) < 1 ||
    !Number.isSafeInteger(value.startColumn) ||
    (value.startColumn as number) < 1 ||
    !Number.isSafeInteger(value.endLine) ||
    (value.endLine as number) < 1 ||
    !Number.isSafeInteger(value.endColumn) ||
    (value.endColumn as number) < 1
  )
    return invalid();
  const startLine = value.startLine as number;
  const startColumn = value.startColumn as number;
  const endLine = value.endLine as number;
  const endColumn = value.endColumn as number;
  if (endLine < startLine || (endLine === startLine && endColumn < startColumn)) return invalid();
  return {
    file: value.file,
    startLine,
    startColumn,
    endLine,
    endColumn,
  };
}

interface NormalizedSnapshot {
  readonly complete: boolean;
  readonly exitEvidenceComplete: boolean;
  readonly entryNodeId: string;
  readonly targetAcquisitionId: string;
  readonly targetLockId: string;
  readonly nodes: Map<string, LockControlNode>;
  readonly outgoing: Map<string, LockControlEdge[]>;
}

function normalizeSnapshot(value: unknown): NormalizedSnapshot {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    typeof value.exitEvidenceComplete !== 'boolean' ||
    !isId(value.entryNodeId) ||
    !isId(value.targetAcquisitionId) ||
    !isId(value.targetLockId) ||
    !Array.isArray(value.nodes) ||
    value.nodes.length > NODE_LIMIT ||
    !Array.isArray(value.edges) ||
    value.edges.length > EDGE_LIMIT
  )
    return invalid();

  const nodes = new Map<string, LockControlNode>();
  for (const raw of value.nodes) {
    if (
      !isRecord(raw) ||
      !isId(raw.nodeId) ||
      nodes.has(raw.nodeId) ||
      typeof raw.kind !== 'string' ||
      !NODE_KINDS.has(raw.kind)
    )
      return invalid();

    if (raw.acquisitionId !== undefined && !isId(raw.acquisitionId)) return invalid();
    if (raw.lockId !== undefined && !isId(raw.lockId)) return invalid();
    if (raw.targetOwner !== undefined && !isId(raw.targetOwner)) return invalid();
    if (
      raw.cleanupKind !== undefined &&
      raw.cleanupKind !== 'finally' &&
      raw.cleanupKind !== 'defer'
    )
      return invalid();
    if (raw.conditionalAcquire !== undefined && typeof raw.conditionalAcquire !== 'boolean')
      return invalid();
    if (raw.aliasAmbiguous !== undefined && typeof raw.aliasAmbiguous !== 'boolean')
      return invalid();

    const node: LockControlNode = {
      nodeId: raw.nodeId,
      kind: raw.kind as LockControlNodeKind,
      ...(raw.acquisitionId !== undefined ? { acquisitionId: raw.acquisitionId } : {}),
      ...(raw.lockId !== undefined ? { lockId: raw.lockId } : {}),
      ...(raw.targetOwner !== undefined ? { targetOwner: raw.targetOwner } : {}),
      ...(raw.cleanupKind !== undefined ? { cleanupKind: raw.cleanupKind } : {}),
      ...(raw.conditionalAcquire !== undefined
        ? { conditionalAcquire: raw.conditionalAcquire }
        : {}),
      ...(raw.aliasAmbiguous !== undefined ? { aliasAmbiguous: raw.aliasAmbiguous } : {}),
      span: normalizeSpan(raw.span),
    };
    nodes.set(node.nodeId, node);
  }

  if (nodes.size > 0 && !nodes.has(value.entryNodeId)) return invalid();

  const outgoing = new Map<string, LockControlEdge[]>();
  const edgeKeys = new Set<string>();
  for (const raw of value.edges) {
    if (
      !isRecord(raw) ||
      !isId(raw.from) ||
      !isId(raw.to) ||
      typeof raw.kind !== 'string' ||
      !EDGE_KINDS.has(raw.kind)
    )
      return invalid();
    if (!nodes.has(raw.from) || !nodes.has(raw.to)) return invalid();
    const edgeKey = `${raw.from}\0${raw.to}\0${raw.kind}`;
    if (edgeKeys.has(edgeKey)) return invalid();
    edgeKeys.add(edgeKey);
    const list = outgoing.get(raw.from) ?? [];
    list.push({
      from: raw.from,
      to: raw.to,
      kind: raw.kind as LockControlEdgeKind,
    });
    outgoing.set(raw.from, list);
  }

  for (const list of outgoing.values()) {
    list.sort((a, b) => compareText(a.to, b.to) || compareText(a.kind, b.kind));
  }

  return {
    complete: value.complete,
    exitEvidenceComplete: value.exitEvidenceComplete,
    entryNodeId: value.entryNodeId,
    targetAcquisitionId: value.targetAcquisitionId,
    targetLockId: value.targetLockId,
    nodes,
    outgoing,
  };
}

interface UncoveredExitRecord {
  readonly exitNodeId: string;
  readonly exitKind: LockExitKind;
  readonly witness: readonly LockReleaseWitnessStep[];
  readonly witnessTruncated: boolean;
  readonly acquisitionSpan: LockReleaseSpan;
  readonly exitSpan: LockReleaseSpan;
  readonly spans: readonly LockReleaseSpan[];
}

interface SnapshotAnalysis {
  readonly uncovered: Map<string, UncoveredExitRecord>;
  readonly inconclusive: LockReleaseInconclusive[];
}

function exitKey(exitNodeId: string, exitKind: LockExitKind): string {
  return `${exitNodeId}\0${exitKind}`;
}

function classifyExitKind(
  node: LockControlNode,
  incomingEdgeKind: LockControlEdgeKind | undefined,
): LockExitKind {
  if (node.kind === 'throw' || incomingEdgeKind === 'exception') return 'exception';
  if (incomingEdgeKind === 'early-return') return 'early-return';
  return 'ordinary';
}

function boundWitness(fullPath: readonly LockReleaseWitnessStep[]): {
  witness: readonly LockReleaseWitnessStep[];
  truncated: boolean;
} {
  if (fullPath.length <= WITNESS_LIMIT) {
    return { witness: fullPath, truncated: false };
  }
  const head = fullPath.slice(0, WITNESS_LIMIT - 1);
  const tail = fullPath[fullPath.length - 1]!;
  return { witness: [...head, tail], truncated: true };
}

function uniqueSpans(spans: readonly LockReleaseSpan[]): readonly LockReleaseSpan[] {
  const seen = new Set<string>();
  const result: LockReleaseSpan[] = [];
  for (const span of spans) {
    const key = `${span.file}\0${span.startLine}\0${span.startColumn}\0${span.endLine}\0${span.endColumn}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(span);
  }
  return result;
}

interface QueueState {
  readonly nodeId: string;
  readonly held: boolean;
  readonly acquisitionSpan: LockReleaseSpan | undefined;
  readonly incomingEdgeKind: LockControlEdgeKind | undefined;
  readonly path: readonly LockReleaseWitnessStep[];
  readonly ambiguousSeen: boolean;
}

function targetsLockOperation(node: LockControlNode): boolean {
  return (
    node.kind === 'acquire' ||
    node.kind === 'release' ||
    node.kind === 'transfer' ||
    node.kind === 'cleanup'
  );
}

function affectsTargetAmbiguity(node: LockControlNode, snapshot: NormalizedSnapshot): boolean {
  if (!node.aliasAmbiguous || !targetsLockOperation(node)) return false;
  if (node.acquisitionId === snapshot.targetAcquisitionId) return true;
  if (
    node.acquisitionId === undefined &&
    (node.lockId === undefined || node.lockId === snapshot.targetLockId)
  )
    return true;
  return node.lockId === snapshot.targetLockId && node.acquisitionId !== undefined;
}

function analyzeSnapshot(snapshot: NormalizedSnapshot): SnapshotAnalysis {
  const uncovered = new Map<string, UncoveredExitRecord>();
  const inconclusive: LockReleaseInconclusive[] = [];
  const inconclusiveKeys = new Set<string>();

  const pushInconclusive = (item: LockReleaseInconclusive): void => {
    const key = `${item.reason}\0${item.exitNodeId ?? ''}\0${item.nodeId ?? ''}`;
    if (inconclusiveKeys.has(key)) return;
    inconclusiveKeys.add(key);
    inconclusive.push(item);
  };

  if (snapshot.nodes.size === 0) {
    pushInconclusive({ reason: 'missing-target-acquisition' });
    return { uncovered, inconclusive };
  }

  let hasTargetAcquire = false;
  for (const node of snapshot.nodes.values()) {
    if (node.kind === 'acquire' && node.acquisitionId === snapshot.targetAcquisitionId) {
      hasTargetAcquire = true;
      if (node.lockId !== undefined && node.lockId !== snapshot.targetLockId) {
        pushInconclusive({ nodeId: node.nodeId, reason: 'mismatched-acquisition' });
      }
    } else if (
      targetsLockOperation(node) &&
      node.acquisitionId === snapshot.targetAcquisitionId &&
      node.lockId !== undefined &&
      node.lockId !== snapshot.targetLockId
    ) {
      pushInconclusive({ nodeId: node.nodeId, reason: 'mismatched-acquisition' });
    }
  }

  if (!hasTargetAcquire) {
    pushInconclusive({ reason: 'missing-target-acquisition' });
    return { uncovered, inconclusive };
  }

  const entryNode = snapshot.nodes.get(snapshot.entryNodeId)!;
  const visited = new Set<string>();
  const queue: QueueState[] = [
    {
      nodeId: entryNode.nodeId,
      held: false,
      acquisitionSpan: undefined,
      incomingEdgeKind: undefined,
      path: [
        {
          nodeId: entryNode.nodeId,
          nodeKind: entryNode.kind,
          span: entryNode.span,
        },
      ],
      ambiguousSeen: false,
    },
  ];

  let explored = 0;
  let queueIndex = 0;

  while (queueIndex < queue.length) {
    const state = queue[queueIndex++]!;
    const stateKey = `${state.nodeId}\0${state.held ? 1 : 0}\0${state.ambiguousSeen ? 1 : 0}`;
    if (visited.has(stateKey)) continue;
    visited.add(stateKey);

    if (++explored > STATE_EXPLORATION_LIMIT) {
      pushInconclusive({ reason: 'exploration-limit-exceeded' });
      break;
    }

    const node = snapshot.nodes.get(state.nodeId)!;
    let ambiguousSeen = state.ambiguousSeen;
    if (affectsTargetAmbiguity(node, snapshot)) {
      ambiguousSeen = true;
      pushInconclusive({ nodeId: node.nodeId, reason: 'ambiguous-aliasing' });
    }

    let held = state.held;
    const acquisitionSpan = state.acquisitionSpan;

    const isTarget = node.acquisitionId === snapshot.targetAcquisitionId;
    if (isTarget && (node.lockId === undefined || node.lockId === snapshot.targetLockId)) {
      if (node.kind === 'release' || node.kind === 'transfer' || node.kind === 'cleanup') {
        if (!node.aliasAmbiguous) {
          held = false;
        }
      }
    }

    if (EXIT_NODE_KINDS.has(node.kind)) {
      if (held && acquisitionSpan) {
        const exitKind = classifyExitKind(node, state.incomingEdgeKind);
        if (ambiguousSeen) {
          pushInconclusive({ exitNodeId: node.nodeId, reason: 'ambiguous-aliasing' });
        } else {
          const key = exitKey(node.nodeId, exitKind);
          if (!uncovered.has(key)) {
            const bounded = boundWitness(state.path);
            uncovered.set(key, {
              exitNodeId: node.nodeId,
              exitKind,
              witness: bounded.witness,
              witnessTruncated: bounded.truncated,
              acquisitionSpan,
              exitSpan: node.span,
              spans: uniqueSpans([acquisitionSpan, node.span]),
            });
          }
        }
      }
      continue;
    }

    const edges = snapshot.outgoing.get(node.nodeId) ?? [];
    if (edges.length === 0) {
      if (held) {
        pushInconclusive({ nodeId: node.nodeId, reason: 'unterminated-path' });
      }
      continue;
    }

    for (const edge of edges) {
      let nextHeld = held;
      let nextAcquisitionSpan = acquisitionSpan;

      if (
        node.kind === 'acquire' &&
        isTarget &&
        (node.lockId === undefined || node.lockId === snapshot.targetLockId)
      ) {
        if (node.conditionalAcquire) {
          if (edge.kind === 'acquire-succeeded') {
            nextHeld = true;
            nextAcquisitionSpan = node.span;
          } else if (edge.kind === 'acquire-failed') {
            nextHeld = false;
          }
        } else if (edge.kind !== 'acquire-failed') {
          nextHeld = true;
          nextAcquisitionSpan = node.span;
        }
      }

      const targetNode = snapshot.nodes.get(edge.to)!;
      const nextStep: LockReleaseWitnessStep = {
        nodeId: targetNode.nodeId,
        nodeKind: targetNode.kind,
        edgeKindFromPrev: edge.kind,
        span: targetNode.span,
      };
      const nextPath =
        state.path.length < WITNESS_LIMIT + 1
          ? [...state.path, nextStep]
          : [...state.path.slice(0, WITNESS_LIMIT - 1), nextStep];

      queue.push({
        nodeId: targetNode.nodeId,
        held: nextHeld,
        acquisitionSpan: nextAcquisitionSpan,
        incomingEdgeKind: edge.kind,
        path: nextPath,
        ambiguousSeen,
      });
    }
  }

  return { uncovered, inconclusive };
}

function sortInconclusive(items: readonly LockReleaseInconclusive[]): LockReleaseInconclusive[] {
  return [...items].sort(
    (a, b) =>
      compareText(a.reason, b.reason) ||
      compareText(a.exitNodeId ?? '', b.exitNodeId ?? '') ||
      compareText(a.nodeId ?? '', b.nodeId ?? ''),
  );
}

/**
 * Reports only exits that were covered in `before` and become uncovered for the
 * tracked acquisition identity in `after`, with bounded witness paths and spans.
 */
export function compareLockReleasePaths(input: LockReleasePathsInput): LockReleasePathsReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);

  if (!before.complete || !after.complete) {
    return {
      checkerVersion: LOCK_RELEASE_PATHS_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      inconclusive: [{ reason: 'incomplete-snapshot' }],
    };
  }

  if (!before.exitEvidenceComplete || !after.exitEvidenceComplete) {
    return {
      checkerVersion: LOCK_RELEASE_PATHS_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      inconclusive: [{ reason: 'incomplete-exit-evidence' }],
    };
  }

  if (
    before.targetAcquisitionId !== after.targetAcquisitionId ||
    before.targetLockId !== after.targetLockId
  ) {
    return {
      checkerVersion: LOCK_RELEASE_PATHS_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      inconclusive: [{ reason: 'mismatched-acquisition' }],
    };
  }

  const beforeAnalysis = analyzeSnapshot(before);
  const afterAnalysis = analyzeSnapshot(after);

  const inconclusiveMap = new Map<string, LockReleaseInconclusive>();
  for (const item of [...beforeAnalysis.inconclusive, ...afterAnalysis.inconclusive]) {
    const key = `${item.reason}\0${item.exitNodeId ?? ''}\0${item.nodeId ?? ''}`;
    inconclusiveMap.set(key, item);
  }

  const hasSnapshotWideBlocker = [...inconclusiveMap.values()].some(
    (item) =>
      item.reason === 'missing-target-acquisition' ||
      item.reason === 'mismatched-acquisition' ||
      item.reason === 'exploration-limit-exceeded',
  );

  const findings: NewlyUncoveredLockExit[] = [];
  if (!hasSnapshotWideBlocker) {
    for (const [key, record] of afterAnalysis.uncovered.entries()) {
      if (beforeAnalysis.uncovered.has(key)) continue;
      findings.push({
        acquisitionId: after.targetAcquisitionId,
        lockId: after.targetLockId,
        exitNodeId: record.exitNodeId,
        exitKind: record.exitKind,
        witness: record.witness,
        witnessTruncated: record.witnessTruncated,
        acquisitionSpan: record.acquisitionSpan,
        exitSpan: record.exitSpan,
        spans: record.spans,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  findings.sort(
    (a, b) => compareText(a.exitNodeId, b.exitNodeId) || compareText(a.exitKind, b.exitKind),
  );

  return {
    checkerVersion: LOCK_RELEASE_PATHS_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusive: sortInconclusive([...inconclusiveMap.values()]),
  };
}

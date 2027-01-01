import { WorkflowNodeSchema, type WorkflowNode } from '@ctr/core';

type ReviewNode = Extract<WorkflowNode, { type: 're_review' }>;
type Outcome = 'resolved' | 'unresolved';
export interface CycleRecord {
  runId: string;
  nodeId: string;
  nodeConfig: ReviewNode['config'];
  dependsOn: string[];
  cycle: number;
  scope: ReviewNode['config']['scope'];
  outcome: Outcome;
  evidenceRefs: string[];
}

/** The lock must cover all executors for this key, including list, verify and append. */
export interface CycleStore {
  withLock<T>(key: { runId: string; nodeId: string }, operation: () => Promise<T>): Promise<T>;
  list(key: { runId: string; nodeId: string }): Promise<CycleRecord[]>;
  append(record: CycleRecord): Promise<void>;
}

export interface CycleInput {
  runId: string;
  node: unknown;
  verificationCap?: number;
  signal?: AbortSignal;
}
export interface CycleOperations {
  store: CycleStore;
  verify(input: {
    runId: string;
    node: ReviewNode;
    cycle: number;
    signal?: AbortSignal;
  }): Promise<{ outcome: Outcome; evidenceRefs: string[] }>;
}

function snapshotResult(result: unknown): { outcome: Outcome; evidenceRefs: string[] } | null {
  if (result === null || typeof result !== 'object') return null;
  const { outcome, evidenceRefs: rawRefs } = result as {
    outcome?: unknown;
    evidenceRefs?: unknown;
  };
  if (outcome !== 'resolved' && outcome !== 'unresolved') return null;
  if (!Array.isArray(rawRefs)) return null;
  const length = rawRefs.length;
  const evidenceRefs: string[] = [];
  for (let i = 0; i < length; i++) {
    if (!Object.prototype.hasOwnProperty.call(rawRefs, i)) return null;
    const ref: unknown = rawRefs[i];
    if (typeof ref !== 'string' || !ref.trim()) return null;
    evidenceRefs.push(ref);
  }
  return { outcome, evidenceRefs };
}

function dependsOnMatches(actual: unknown, expected: readonly string[]): boolean {
  if (!Array.isArray(actual)) return false;
  const length = actual.length;
  if (length !== expected.length) return false;
  for (let i = 0; i < length; i++) {
    if (!Object.prototype.hasOwnProperty.call(actual, i)) return false;
    if (actual[i] !== expected[i]) return false;
  }
  return true;
}

/** Execute only a single already-admitted, pinned node; this does not authorize a run. */
export async function executeRemediationCycles(
  input: CycleInput,
  operations: CycleOperations,
): Promise<{ outcome: 'resolved' | 'incomplete'; cycles: number }> {
  const runId = input.runId;
  if (typeof runId !== 'string' || !runId.trim()) throw new Error('Invalid run ID');
  const node = WorkflowNodeSchema.parse(input.node);
  if (node.type !== 're_review') throw new Error('Expected re_review node');
  const nodeId = node.id;
  const cap = input.verificationCap;
  if (cap !== undefined && (!Number.isSafeInteger(cap) || cap < 1))
    throw new Error('Invalid verification cap');
  const signal = input.signal;
  const limit = Math.min(node.config.maxIterations, cap ?? node.config.maxIterations);
  signal?.throwIfAborted();
  const store = operations.store;
  const withLock = store.withLock.bind(store);
  const list = store.list.bind(store);
  const append = store.append.bind(store);
  const verify = operations.verify.bind(operations);
  return withLock({ runId, nodeId }, async () => {
    signal?.throwIfAborted();
    const history = await list({ runId, nodeId });
    if (!Array.isArray(history)) throw new Error('Invalid cycle history');
    const historyLength = history.length;
    if (historyLength > node.config.maxIterations) throw new Error('Invalid cycle history');
    let lastOutcome: Outcome | undefined;
    for (let i = 0; i < historyLength; i++) {
      if (!Object.prototype.hasOwnProperty.call(history, i))
        throw new Error('Invalid cycle history');
      const record = history[i];
      if (!record || typeof record !== 'object') throw new Error('Invalid cycle history');
      const config = record.nodeConfig;
      const validated = snapshotResult(record);
      if (
        record.runId !== runId ||
        record.nodeId !== nodeId ||
        record.cycle !== i + 1 ||
        record.scope !== node.config.scope ||
        !config ||
        config.maxIterations !== node.config.maxIterations ||
        config.scope !== node.config.scope ||
        config.timeoutMs !== node.config.timeoutMs ||
        config.maxCostMicrousd !== node.config.maxCostMicrousd ||
        !dependsOnMatches(record.dependsOn, node.dependsOn) ||
        !validated ||
        (validated.outcome === 'resolved' && i !== historyLength - 1)
      )
        throw new Error('Invalid cycle history');
      lastOutcome = validated.outcome;
    }
    signal?.throwIfAborted();
    if (lastOutcome === 'resolved') return { outcome: 'resolved', cycles: historyLength };
    for (let cycle = historyLength + 1; cycle <= limit; cycle++) {
      signal?.throwIfAborted();
      const result = await verify({
        runId,
        node: structuredClone(node),
        cycle,
        ...(signal ? { signal } : {}),
      });
      const verified = snapshotResult(result);
      if (!verified) throw new Error('Invalid verification result');
      await append({
        runId,
        nodeId,
        nodeConfig: { ...node.config },
        dependsOn: [...node.dependsOn],
        cycle,
        scope: node.config.scope,
        outcome: verified.outcome,
        evidenceRefs: [...verified.evidenceRefs],
      });
      signal?.throwIfAborted();
      if (verified.outcome === 'resolved') return { outcome: 'resolved', cycles: cycle };
    }
    return { outcome: 'incomplete', cycles: historyLength >= limit ? historyLength : limit };
  });
}

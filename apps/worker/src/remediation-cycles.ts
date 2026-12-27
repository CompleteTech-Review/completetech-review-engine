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

function validResult(result: { outcome: Outcome; evidenceRefs: string[] }): boolean {
  if (
    result === null ||
    result === undefined ||
    (result.outcome !== 'resolved' && result.outcome !== 'unresolved') ||
    !Array.isArray(result.evidenceRefs)
  )
    return false;
  for (const ref of result.evidenceRefs) {
    if (typeof ref !== 'string' || !ref.trim()) return false;
  }
  return true;
}

/** Execute only a single already-admitted, pinned node; this does not authorize a run. */
export async function executeRemediationCycles(
  input: CycleInput,
  operations: CycleOperations,
): Promise<{ outcome: 'resolved' | 'incomplete'; cycles: number }> {
  if (typeof input.runId !== 'string' || !input.runId.trim()) throw new Error('Invalid run ID');
  const node = WorkflowNodeSchema.parse(input.node);
  if (node.type !== 're_review') throw new Error('Expected re_review node');
  const cap = input.verificationCap;
  if (cap !== undefined && (!Number.isSafeInteger(cap) || cap < 1))
    throw new Error('Invalid verification cap');
  const limit = Math.min(node.config.maxIterations, cap ?? node.config.maxIterations);
  const key = { runId: input.runId, nodeId: node.id };
  input.signal?.throwIfAborted();
  return operations.store.withLock(key, async () => {
    input.signal?.throwIfAborted();
    const history = await operations.store.list(key);
    if (!Array.isArray(history) || history.length > node.config.maxIterations)
      throw new Error('Invalid cycle history');
    for (let i = 0; i < history.length; i++) {
      const record = history[i];
      if (
        !record ||
        record.runId !== key.runId ||
        record.nodeId !== key.nodeId ||
        record.cycle !== i + 1 ||
        record.scope !== node.config.scope ||
        !record.nodeConfig ||
        record.nodeConfig.maxIterations !== node.config.maxIterations ||
        record.nodeConfig.scope !== node.config.scope ||
        record.nodeConfig.timeoutMs !== node.config.timeoutMs ||
        record.nodeConfig.maxCostMicrousd !== node.config.maxCostMicrousd ||
        !Array.isArray(record.dependsOn) ||
        JSON.stringify(record.dependsOn) !== JSON.stringify(node.dependsOn) ||
        !validResult(record) ||
        (record.outcome === 'resolved' && i !== history.length - 1)
      )
        throw new Error('Invalid cycle history');
    }
    input.signal?.throwIfAborted();
    if (history.at(-1)?.outcome === 'resolved')
      return { outcome: 'resolved', cycles: history.length };
    for (let cycle = history.length + 1; cycle <= limit; cycle++) {
      input.signal?.throwIfAborted();
      const result = await operations.verify({
        runId: key.runId,
        node: structuredClone(node),
        cycle,
        ...(input.signal ? { signal: input.signal } : {}),
      });
      if (!validResult(result)) throw new Error('Invalid verification result');
      const outcome = result.outcome;
      await operations.store.append({
        ...key,
        nodeConfig: { ...node.config },
        dependsOn: [...node.dependsOn],
        cycle,
        scope: node.config.scope,
        outcome,
        evidenceRefs: [...result.evidenceRefs],
      });
      input.signal?.throwIfAborted();
      if (outcome === 'resolved') return { outcome: 'resolved', cycles: cycle };
    }
    return { outcome: 'incomplete', cycles: history.length >= limit ? history.length : limit };
  });
}

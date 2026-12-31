import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  WorkflowDocumentSchema,
  type WorkflowDocument,
  type WorkflowNode,
} from './workflow-document.js';
import { replayWorkflowGraph, type WorkflowCompletionLedger } from './workflow-graph.js';

const specialistSchema = z.strictObject({
  agent: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(57),
  manifestVersion: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .max(64),
  timeoutMs: z.number().int().min(1).max(3_600_000),
  maxCostMicrousd: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  evidence: z.array(z.string().min(1).max(128)).max(128),
});
export type Specialist = z.infer<typeof specialistSchema>;

const measuredResultSchema = z.strictObject({
  evidence: z.array(z.string()),
  costMicrousd: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

function awaitWithinDeadline<T>(
  work: () => Promise<T>,
  timeoutMs: number,
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ timedOut: true });
    }, timeoutMs);

    let pending: Promise<T>;
    try {
      pending = Promise.resolve(work());
    } catch (error) {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(error);
      }
      return;
    }

    pending.then(
      (value) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        resolve({ timedOut: false, value });
      },
      (error) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        reject(error);
      },
    );
  });
}

/** Offline fixture runner; callers supply the already resolved required set and synthetic handler. */
export async function runComprehensiveSmoke(
  input: unknown,
  applicable: Specialist[],
  mandatory: Specialist[],
  handler: (specialist: Specialist) => Promise<unknown>,
) {
  const template = WorkflowDocumentSchema.parse(input);
  const start = template.nodes.find((n) => n.id === 'start');
  const route = template.nodes.find((n) => n.id === 'route');
  const branch = template.nodes.find((n) => n.id === 'branch');
  const finish = template.nodes.find((n) => n.id === 'finish');
  if (
    template.nodes.length !== 4 ||
    start?.type !== 'trigger' ||
    route?.type !== 'routing' ||
    branch?.type !== 'parallel_branch' ||
    finish?.type !== 'finish' ||
    JSON.stringify(route.dependsOn) !== '["start"]' ||
    JSON.stringify(branch.dependsOn) !== '["route"]' ||
    JSON.stringify(finish.dependsOn) !== '["branch"]'
  )
    throw new Error('Invalid comprehensive template');
  const agents = new Map<string, Specialist>();
  for (const value of [...applicable, ...mandatory]) {
    const parsed = specialistSchema.parse(value);
    const agent = { ...parsed, evidence: [...new Set(parsed.evidence)].sort() };
    const previous = agents.get(agent.agent);
    if (previous && JSON.stringify(previous) !== JSON.stringify(agent))
      throw new Error('Conflicting specialist identity');
    agents.set(agent.agent, agent);
  }
  if (agents.size === 0 || agents.size > 124) throw new Error('Invalid specialist count');
  const selected = [...agents.values()].sort((a, b) =>
    a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0,
  );
  const specialists: WorkflowNode[] = selected.map(({ evidence: _evidence, ...config }) => ({
    id: `agent-${config.agent}`,
    type: 'specialist_agent',
    dependsOn: ['branch'],
    config,
  }));
  const document: WorkflowDocument = WorkflowDocumentSchema.parse({
    ...template,
    nodes: [
      start,
      route,
      branch,
      ...specialists,
      { ...finish, dependsOn: specialists.map((n) => n.id) },
    ],
  });
  const contentDigest = createHash('sha256').update(JSON.stringify(document)).digest('hex');
  const ledger: WorkflowCompletionLedger = {
    key: document.key,
    version: document.version,
    contentDigest,
    records: [],
  };
  const trace: string[] = [];
  const replay = () => replayWorkflowGraph(document, contentDigest, ledger);
  const record = (nodeId: string, status: 'succeeded' | 'failed') => {
    ledger.records.push({ nodeId, status });
  };
  for (const id of ['start', 'route', 'branch']) {
    if (!replay().ready.includes(id)) throw new Error('Unexpected graph state');
    trace.push(id);
    record(id, 'succeeded');
  }
  for (let offset = 0; offset < selected.length; offset += branch.config.maxConcurrency) {
    const batch = selected.slice(offset, offset + branch.config.maxConcurrency);
    const ready = replay().ready;
    if (batch.some((agent) => !ready.includes(`agent-${agent.agent}`)))
      throw new Error('Unexpected graph state');
    const outcomes = await Promise.all(
      batch.map(async (agent) => {
        trace.push(`agent-${agent.agent}`);
        try {
          const pinnedCeiling = agent.maxCostMicrousd;
          const pinnedTimeoutMs = agent.timeoutMs;
          const outcome = await awaitWithinDeadline(
            () => handler({ ...agent, evidence: [...agent.evidence] }),
            pinnedTimeoutMs,
          );
          if (outcome.timedOut) return 'failed' as const;
          const result = outcome.value;
          const measured = Array.isArray(result) ? null : measuredResultSchema.parse(result);
          if (measured && measured.costMicrousd > pinnedCeiling) return 'failed' as const;
          const available = measured ? measured.evidence : z.array(z.string()).parse(result);
          return agent.evidence.every((item) => available.includes(item))
            ? ('succeeded' as const)
            : ('failed' as const);
        } catch {
          return 'failed' as const;
        }
      }),
    );
    batch.forEach((agent, i) => record(`agent-${agent.agent}`, outcomes[i]!));
  }
  if (replay().ready.includes('finish')) {
    trace.push('finish');
    record('finish', 'succeeded');
  }
  return {
    status: ledger.records.some((r) => r.nodeId === 'finish' && r.status === 'succeeded')
      ? ('succeeded' as const)
      : ('failed' as const),
    document,
    contentDigest,
    ledger,
    trace,
    replay: replay(),
  };
}

import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  FindingSchema,
  mapWorkflowStateToCheck,
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type Finding,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { dispatchWorkflowBranch } from '../src/branch-dispatch.js';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const head = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const agents = [
  { nodeId: 'specialist-a', agent: 'specialist-a', manifestVersion: '1.2.0' },
  { nodeId: 'specialist-b', agent: 'specialist-b', manifestVersion: '4.0.1' },
  { nodeId: 'specialist-c', agent: 'specialist-c', manifestVersion: '2.3.0' },
  { nodeId: 'specialist-d', agent: 'specialist-d', manifestVersion: '3.1.4' },
] as const;
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'cancelled-fanout-parity-fixture',
  version: 2,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'fan-out', type: 'parallel_branch', dependsOn: ['start'], config: { maxConcurrency: 2 } },
    ...agents.map(({ nodeId, agent, manifestVersion }) => ({
      id: nodeId,
      type: 'specialist_agent' as const,
      dependsOn: ['fan-out'],
      config: { agent, manifestVersion, timeoutMs: 500, maxCostMicrousd: 10 },
    })),
    {
      id: 'finish',
      type: 'finish',
      dependsOn: agents.map(({ nodeId }) => nodeId),
      config: {},
    },
  ],
});
const copyOutput = (value: unknown) => structuredClone(value);

function finding(
  id: string,
  agentId: string,
  severity: Finding['severity'],
  evidenceLevel: Finding['evidenceLevel'],
  file: string,
  line: number,
): Finding {
  return {
    id,
    fingerprint: `fingerprint-${id}`,
    agentId,
    title: `Synthetic ${id}`,
    body: 'Synthetic cancelled fan-out parity evidence.',
    severity,
    evidenceLevel,
    confidence: 0.94,
    file,
    line,
    status: 'open',
    headSha: head,
  };
}

const findingsByAgent: Record<(typeof agents)[number]['agent'], Finding[]> = {
  'specialist-a': [
    finding('finding-a', 'specialist-a', 'high', 'static_tool', 'src/shared.ts', 17),
  ],
  'specialist-b': [
    finding('finding-b', 'specialist-b', 'high', 'model_inferred', 'src/shared.ts', 17),
  ],
  'specialist-c': [
    finding('finding-c', 'specialist-c', 'medium', 'static_tool', 'src/parser.ts', 42),
  ],
  'specialist-d': [
    finding('finding-d', 'specialist-d', 'low', 'model_inferred', 'src/notes.ts', 8),
  ],
};

type SpecialistResult = {
  agent: string;
  manifestVersion: string;
  head: string;
  findings: Finding[];
};

function specialistResult(spec: (typeof agents)[number]): SpecialistResult {
  return {
    agent: spec.agent,
    manifestVersion: spec.manifestVersion,
    head,
    findings: findingsByAgent[spec.agent],
  };
}

function conclude(results: readonly SpecialistResult[]) {
  const contributions = [...results]
    .sort((left, right) => left.agent.localeCompare(right.agent))
    .map(({ agent, manifestVersion, head: resultHead, findings }) => ({
      agent,
      manifestVersion,
      head: resultHead,
      findings: findings
        .map((item) => FindingSchema.parse(item))
        .sort((left, right) => left.id.localeCompare(right.id)),
    }));
  const findings = contributions
    .flatMap(({ findings: items }) => items)
    .sort((left, right) => left.id.localeCompare(right.id));
  const decision = computeAgentDecision({ findings });
  const state = decision.outcome === 'blocking' ? 'changes_requested' : 'approved_with_notes';
  return {
    findings,
    contributions,
    decision,
    checkConclusion: mapWorkflowStateToCheck({ state }).checkConclusion,
  };
}

function ledger(records: WorkflowCompletionLedger['records']): WorkflowCompletionLedger {
  return { key: document.key, version: document.version, contentDigest: digest, records };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function startWorkflow() {
  const result = await dispatchWorkflowNode({
    document,
    contentDigest: digest,
    ledger: ledger([]),
    nodeId: 'start',
    event: { type: 'pull_request', admitted: true },
    outputs: {},
    copyOutput,
  });
  if (result.kind !== 'executed' || result.outcome !== 'succeeded')
    throw new Error('trigger did not execute');
  return { ledger: ledger([result.record]), outputs: { start: result.output } };
}

function createHandlers(
  review: Parameters<typeof createScannerSpecialistHandlers>[0]['review'],
  parallelBranch = vi.fn(() => 'fan-out'),
) {
  return {
    parallelBranch,
    handlers: {
      ...createScannerSpecialistHandlers({
        head,
        inventory: {
          scanners: [],
          agents: agents.map(({ agent, manifestVersion }) => ({ key: agent, manifestVersion })),
        },
        scan: vi.fn(),
        review,
      }),
      parallel_branch: parallelBranch,
    },
  };
}

describe('cancelled fan-out wave parity', () => {
  it('cancels between waves, drains in-flight work, resumes with a fresh signal, and matches direct output', async () => {
    const directResults = agents.map((spec) => specialistResult(spec));
    const direct = conclude(directResults);

    const controller = new AbortController();
    const started = {
      'specialist-a': deferred<void>(),
      'specialist-b': deferred<void>(),
    };
    const release = {
      'specialist-a': deferred<SpecialistResult>(),
      'specialist-b': deferred<SpecialistResult>(),
    };
    const counts = new Map<string, number>();
    const review = vi.fn(async ({ agent }: { agent: string }) => {
      counts.set(agent, (counts.get(agent) ?? 0) + 1);
      const spec = agents.find((entry) => entry.agent === agent);
      if (!spec) throw new Error(`Unexpected agent ${agent}`);
      if (agent === 'specialist-a') {
        started['specialist-a'].resolve();
        const result = await release['specialist-a'].promise;
        // Abort after specialist-a has its result so specialist-b stays in flight
        // and the next wave cannot start before draining.
        controller.abort();
        return result;
      }
      if (agent === 'specialist-b') {
        started['specialist-b'].resolve();
        return release['specialist-b'].promise;
      }
      return specialistResult(spec);
    });
    const parallelBranch = vi.fn(() => 'fan-out');
    const { handlers } = createHandlers(review, parallelBranch);
    const workflow = await startWorkflow();

    const firstRun = dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: workflow.ledger,
      nodeId: 'fan-out',
      event: { type: 'pull_request', admitted: true },
      outputs: workflow.outputs,
      copyOutput,
      signal: controller.signal,
      handlers,
    });

    await Promise.all([started['specialist-a'].promise, started['specialist-b'].promise]);
    expect(counts.get('specialist-a')).toBe(1);
    expect(counts.get('specialist-b')).toBe(1);
    expect(counts.get('specialist-c') ?? 0).toBe(0);
    expect(counts.get('specialist-d') ?? 0).toBe(0);

    let firstSettled = false;
    void firstRun.then(() => {
      firstSettled = true;
    });

    // Retain specialist-a and trigger cancellation while specialist-b is still in flight.
    release['specialist-a'].resolve(specialistResult(agents[0]));
    await vi.waitFor(() => expect(controller.signal.aborted).toBe(true));
    await Promise.resolve();
    expect(firstSettled).toBe(false);
    expect(counts.get('specialist-c') ?? 0).toBe(0);
    expect(counts.get('specialist-d') ?? 0).toBe(0);

    // Drain the in-flight wave-1 sibling.
    release['specialist-b'].resolve(specialistResult(agents[1]));
    const cancelled = await firstRun;

    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.errors).toEqual([]);
    expect(cancelled.unavailable).toEqual([]);
    expect(cancelled.ledger.records).toEqual([
      { nodeId: 'fan-out', status: 'succeeded' },
      { nodeId: 'specialist-a', status: 'succeeded' },
      { nodeId: 'specialist-b', status: 'succeeded' },
      { nodeId: 'start', status: 'succeeded' },
    ]);
    expect(cancelled.outputs).toHaveProperty('specialist-a');
    expect(cancelled.outputs).toHaveProperty('specialist-b');
    expect(cancelled.outputs).not.toHaveProperty('specialist-c');
    expect(cancelled.outputs).not.toHaveProperty('specialist-d');
    expect(counts.get('specialist-c') ?? 0).toBe(0);
    expect(counts.get('specialist-d') ?? 0).toBe(0);

    // Save the actual ledger and outputs before resuming.
    const savedLedger = structuredClone(cancelled.ledger);
    const savedOutputs = copyOutput(cancelled.outputs) as Record<string, unknown>;

    // Finish cannot run before all required specialist contributions exist.
    const prematureFinish = vi.fn(() => conclude([]));
    await expect(
      dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: savedLedger,
        nodeId: 'finish',
        event: { type: 'pull_request', admitted: true },
        outputs: savedOutputs,
        copyOutput,
        handlers: { finish: prematureFinish },
      }),
    ).rejects.toThrow('Workflow node is not ready');
    expect(prematureFinish).not.toHaveBeenCalled();

    // Resume dispatch with a fresh signal.
    const freshController = new AbortController();
    const resumed = await dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: savedLedger,
      nodeId: 'fan-out',
      event: { type: 'pull_request', admitted: true },
      outputs: savedOutputs,
      copyOutput,
      signal: freshController.signal,
      handlers,
    });

    expect(resumed.cancelled).toBe(false);
    expect(resumed.errors).toEqual([]);
    expect(resumed.unavailable).toEqual([]);
    expect(parallelBranch).toHaveBeenCalledOnce();
    expect(agents.map(({ agent }) => counts.get(agent))).toEqual([1, 1, 1, 1]);
    expect(resumed.ledger.records).toEqual([
      { nodeId: 'fan-out', status: 'succeeded' },
      { nodeId: 'specialist-a', status: 'succeeded' },
      { nodeId: 'specialist-b', status: 'succeeded' },
      { nodeId: 'specialist-c', status: 'succeeded' },
      { nodeId: 'specialist-d', status: 'succeeded' },
      { nodeId: 'start', status: 'succeeded' },
    ]);

    const finishHandler = vi.fn(
      ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) =>
        conclude(agents.map(({ nodeId }) => dependencies[nodeId] as SpecialistResult)),
    );
    const finish = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: resumed.ledger,
      nodeId: 'finish',
      event: { type: 'pull_request', admitted: true },
      outputs: resumed.outputs,
      copyOutput,
      handlers: { finish: finishHandler },
    });

    expect(finishHandler).toHaveBeenCalledOnce();
    expect(finish).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    if (finish.kind !== 'executed' || finish.outcome !== 'succeeded')
      throw new Error('shared finish did not execute');
    expect(finish.output).toEqual(direct);
    expect(direct.findings.map(({ id }) => id)).toEqual([
      'finding-a',
      'finding-b',
      'finding-c',
      'finding-d',
    ]);
    expect(
      direct.contributions.map(({ agent, manifestVersion }) => [agent, manifestVersion]),
    ).toEqual([
      ['specialist-a', '1.2.0'],
      ['specialist-b', '4.0.1'],
      ['specialist-c', '2.3.0'],
      ['specialist-d', '3.1.4'],
    ]);
    expect(direct.decision.outcome).toBe('blocking');
    expect(direct.checkConclusion).toBe('failure');
  });

  it('prevents finish on replay when an in-flight sibling fails while draining', async () => {
    const controller = new AbortController();
    const started = {
      'specialist-a': deferred<void>(),
      'specialist-b': deferred<void>(),
    };
    const release = {
      'specialist-a': deferred<SpecialistResult>(),
      'specialist-b': deferred<SpecialistResult>(),
    };
    const counts = new Map<string, number>();
    const review = vi.fn(async ({ agent }: { agent: string }) => {
      counts.set(agent, (counts.get(agent) ?? 0) + 1);
      const spec = agents.find((entry) => entry.agent === agent);
      if (!spec) throw new Error(`Unexpected agent ${agent}`);
      if (agent === 'specialist-a') {
        started['specialist-a'].resolve();
        const result = await release['specialist-a'].promise;
        controller.abort();
        return result;
      }
      if (agent === 'specialist-b') {
        started['specialist-b'].resolve();
        return release['specialist-b'].promise;
      }
      return specialistResult(spec);
    });
    const parallelBranch = vi.fn(() => 'fan-out');
    const { handlers } = createHandlers(review, parallelBranch);
    const workflow = await startWorkflow();

    const firstRun = dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: workflow.ledger,
      nodeId: 'fan-out',
      event: { type: 'pull_request', admitted: true },
      outputs: workflow.outputs,
      copyOutput,
      signal: controller.signal,
      handlers,
    });

    await Promise.all([started['specialist-a'].promise, started['specialist-b'].promise]);
    release['specialist-a'].resolve(specialistResult(agents[0]));
    await vi.waitFor(() => expect(controller.signal.aborted).toBe(true));
    release['specialist-b'].reject(new Error('synthetic in-flight sibling failure'));
    const cancelled = await firstRun;

    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.ledger.records).toEqual([
      { nodeId: 'fan-out', status: 'succeeded' },
      { nodeId: 'specialist-a', status: 'succeeded' },
      { nodeId: 'specialist-b', status: 'failed' },
      { nodeId: 'start', status: 'succeeded' },
    ]);
    expect(cancelled.outputs).toHaveProperty('specialist-a');
    expect(cancelled.outputs).not.toHaveProperty('specialist-b');
    expect(counts.get('specialist-c') ?? 0).toBe(0);
    expect(counts.get('specialist-d') ?? 0).toBe(0);

    const savedLedger = structuredClone(cancelled.ledger);
    const savedOutputs = copyOutput(cancelled.outputs) as Record<string, unknown>;
    const freshController = new AbortController();
    const resumed = await dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: savedLedger,
      nodeId: 'fan-out',
      event: { type: 'pull_request', admitted: true },
      outputs: savedOutputs,
      copyOutput,
      signal: freshController.signal,
      handlers,
    });

    expect(resumed.cancelled).toBe(false);
    expect(parallelBranch).toHaveBeenCalledOnce();
    expect(agents.map(({ agent }) => counts.get(agent))).toEqual([1, 1, 1, 1]);
    expect(resumed.ledger.records).toEqual([
      { nodeId: 'fan-out', status: 'succeeded' },
      { nodeId: 'specialist-a', status: 'succeeded' },
      { nodeId: 'specialist-b', status: 'failed' },
      { nodeId: 'specialist-c', status: 'succeeded' },
      { nodeId: 'specialist-d', status: 'succeeded' },
      { nodeId: 'start', status: 'succeeded' },
    ]);
    expect(replayWorkflowGraph(document, digest, resumed.ledger).prevented).toContain('finish');
    expect(resumed.replay.prevented).toContain('finish');

    const finishHandler = vi.fn(() => conclude([]));
    await expect(
      dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: resumed.ledger,
        nodeId: 'finish',
        event: { type: 'pull_request', admitted: true },
        outputs: resumed.outputs,
        copyOutput,
        handlers: { finish: finishHandler },
      }),
    ).rejects.toThrow('Workflow node is not ready');
    expect(finishHandler).not.toHaveBeenCalled();
  });
});

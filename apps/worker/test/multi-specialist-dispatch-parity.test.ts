import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  FindingSchema,
  mapWorkflowStateToCheck,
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
] as const;
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'multi-specialist-parity-fixture',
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

function finding(id: string, agentId: string, evidenceLevel: Finding['evidenceLevel']): Finding {
  return {
    id,
    fingerprint: `fingerprint-${id}`,
    agentId,
    title: `Synthetic ${id}`,
    body: 'Synthetic fan-out parity evidence.',
    severity: 'high',
    evidenceLevel,
    confidence: 0.94,
    file: 'src/shared.ts',
    line: 17,
    status: 'open',
    headSha: head,
  };
}

const findingsA = [finding('finding-a', 'specialist-a', 'static_tool')];
const findingsB = [finding('finding-b', 'specialist-b', 'model_inferred')];
type SpecialistResult = {
  agent: string;
  manifestVersion: string;
  head: string;
  findings: Finding[];
};

function specialistResult(
  agent: (typeof agents)[number]['agent'],
  manifestVersion: string,
  findings: Finding[],
): SpecialistResult {
  return { agent, manifestVersion, head, findings };
}

function conclude(results: readonly SpecialistResult[]) {
  const findings = results
    .flatMap(({ findings: items }) => items)
    .map((item) => FindingSchema.parse(item))
    .sort((left, right) => left.id.localeCompare(right.id));
  const decision = computeAgentDecision({ findings });
  const state = decision.outcome === 'blocking' ? 'changes_requested' : 'approved_with_notes';
  return {
    findings,
    decision,
    checkConclusion: mapWorkflowStateToCheck({ state }).checkConclusion,
  };
}

function ledger(records: WorkflowCompletionLedger['records']): WorkflowCompletionLedger {
  return { key: document.key, version: document.version, contentDigest: digest, records };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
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

function handlers(review: Parameters<typeof createScannerSpecialistHandlers>[0]['review']) {
  return {
    ...createScannerSpecialistHandlers({
      head,
      inventory: {
        scanners: [],
        agents: agents.map(({ agent, manifestVersion }) => ({ key: agent, manifestVersion })),
      },
      scan: vi.fn(),
      review,
    }),
    parallel_branch: () => 'fan-out',
  };
}

describe('multi-specialist fan-out and shared-finish parity', () => {
  it('matches direct normalized findings and policy after specialists finish in reverse order', async () => {
    const directA = specialistResult('specialist-a', '1.2.0', findingsA);
    const directB = specialistResult('specialist-b', '4.0.1', findingsB);
    const pendingB = deferred<SpecialistResult>();
    const pendingA = deferred<SpecialistResult>();
    const mockA = vi
      .fn()
      .mockResolvedValueOnce(directA)
      .mockImplementationOnce(() => pendingA.promise);
    const mockB = vi
      .fn()
      .mockResolvedValueOnce(directB)
      .mockImplementationOnce(() => pendingB.promise);
    const direct = conclude([await mockA(), await mockB()]);
    const review = vi.fn(({ agent }: { agent: string }) =>
      agent === 'specialist-a' ? mockA() : mockB(),
    );
    const workflow = await startWorkflow();
    const run = dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: workflow.ledger,
      nodeId: 'fan-out',
      event: { type: 'pull_request', admitted: true },
      outputs: workflow.outputs,
      copyOutput,
      handlers: handlers(review),
    });
    await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(2));
    pendingB.resolve(directB);
    pendingA.resolve(directA);
    const branched = await run;
    expect(branched.ledger.records).toContainEqual({ nodeId: 'specialist-a', status: 'succeeded' });
    expect(branched.ledger.records).toContainEqual({ nodeId: 'specialist-b', status: 'succeeded' });
    expect(review.mock.calls.map(([call]) => call.agent)).toEqual(['specialist-a', 'specialist-b']);

    const finish = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: branched.ledger,
      nodeId: 'finish',
      event: { type: 'pull_request', admitted: true },
      outputs: branched.outputs,
      copyOutput,
      handlers: {
        finish: ({ dependencies }) =>
          conclude(agents.map(({ nodeId }) => dependencies[nodeId] as SpecialistResult)),
      },
    });
    expect(finish).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    if (finish.kind !== 'executed' || finish.outcome !== 'succeeded')
      throw new Error('shared finish did not execute');
    expect(finish.output).toEqual(direct);
    expect(direct.findings.map(({ file, line }) => [file, line])).toEqual([
      ['src/shared.ts', 17],
      ['src/shared.ts', 17],
    ]);
    expect(direct.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'static_tool',
      'model_inferred',
    ]);
    expect(direct.decision.outcome).toBe('blocking');
    expect(direct.checkConclusion).toBe('failure');
  });

  it('resumes one completed specialist without invoking it again or duplicating contributions', async () => {
    const savedA = specialistResult('specialist-a', '1.2.0', findingsA);
    const review = vi.fn(({ agent }: { agent: string }) => {
      expect(agent).toBe('specialist-b');
      return specialistResult('specialist-b', '4.0.1', findingsB);
    });
    const workflow = await startWorkflow();
    const result = await dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: ledger([
        ...workflow.ledger.records,
        { nodeId: 'fan-out', status: 'succeeded' },
        { nodeId: 'specialist-a', status: 'succeeded' },
      ]),
      nodeId: 'fan-out',
      event: { type: 'pull_request', admitted: true },
      outputs: { ...workflow.outputs, 'fan-out': 'fan-out', 'specialist-a': savedA },
      copyOutput,
      handlers: handlers(review),
    });
    expect(review).toHaveBeenCalledOnce();
    const combined = conclude(
      agents.map(({ nodeId }) => result.outputs[nodeId] as SpecialistResult),
    );
    expect(combined.findings.map(({ id }) => id)).toEqual(['finding-a', 'finding-b']);
    expect(result.ledger.records.filter(({ nodeId }) => nodeId === 'specialist-a')).toHaveLength(1);
    expect(result.ledger.records.filter(({ nodeId }) => nodeId === 'specialist-b')).toHaveLength(1);
    expect(combined).toEqual(
      conclude([savedA, specialistResult('specialist-b', '4.0.1', findingsB)]),
    );
  });

  it('does not produce a successful shared finish when one sibling fails', async () => {
    const review = vi.fn(({ agent }: { agent: string }) => {
      if (agent === 'specialist-a') return specialistResult(agent, '1.2.0', findingsA);
      throw new Error('synthetic sibling failure');
    });
    const workflow = await startWorkflow();
    const branched = await dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: workflow.ledger,
      nodeId: 'fan-out',
      event: { type: 'pull_request', admitted: true },
      outputs: workflow.outputs,
      copyOutput,
      handlers: handlers(review),
    });
    expect(branched.ledger.records).toContainEqual({ nodeId: 'specialist-b', status: 'failed' });
    const finish = vi.fn(() => ({
      findings: [],
      decision: computeAgentDecision({ findings: [] }),
    }));
    await expect(
      dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: branched.ledger,
        nodeId: 'finish',
        event: { type: 'pull_request', admitted: true },
        outputs: branched.outputs,
        copyOutput,
        handlers: { finish },
      }),
    ).rejects.toThrow('Workflow node is not ready');
    expect(finish).not.toHaveBeenCalled();
  });
});

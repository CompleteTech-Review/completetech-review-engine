import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  deriveWorkflowState,
  mapWorkflowStateToCheck,
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type Finding,
  type MandatoryToolInput,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const head = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const changedDigest = 'c'.repeat(64);

const scannerKey = 'semgrep-fixture';
const agentKey = 'm1-mock-specialist';
const manifestVersion = '1.0.0';

function makeDocument(version = 1): WorkflowDocument {
  return WorkflowDocumentSchema.parse({
    schemaVersion: 1,
    key: 'm1-scanner-parity-fixture',
    version,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      {
        id: 'scan',
        type: 'shared_scanner',
        dependsOn: ['start'],
        config: { scanner: scannerKey, timeoutMs: 500, maxCostMicrousd: 10 },
      },
      {
        id: 'review',
        type: 'specialist_agent',
        dependsOn: ['scan'],
        config: {
          agent: agentKey,
          manifestVersion,
          timeoutMs: 500,
          maxCostMicrousd: 20,
        },
      },
      { id: 'finish', type: 'finish', dependsOn: ['review'], config: {} },
    ],
  });
}

const document = makeDocument();

const syntheticInput = {
  head,
  repository: 'fixture/repository',
  diff: '+ deterministic scanner parity change',
};

const finding = (
  id: string,
  severity: Finding['severity'],
  evidenceLevel: Finding['evidenceLevel'],
): Finding => ({
  id,
  fingerprint: `fingerprint-${id}`,
  agentId: agentKey,
  title: `Synthetic ${id}`,
  body: 'Synthetic scanner parity fixture finding.',
  severity,
  evidenceLevel,
  confidence: 0.95,
  file: 'src/example.ts',
  line: 1,
  status: 'open',
  headSha: head,
});

interface ScanOutput {
  scanner: string;
  head: string;
  mandatoryTool: MandatoryToolInput;
  findings: Finding[];
}

interface ReviewOutput {
  agent: string;
  manifestVersion: string;
  head: string;
  mandatoryTools: MandatoryToolInput[];
  findings: Finding[];
}

interface ParityFixture {
  name: string;
  mandatoryTool: MandatoryToolInput;
  findings: Finding[];
  expectedOutcome: 'non_blocking' | 'blocking' | 'incomplete';
  expectedState: 'approved' | 'changes_requested' | 'incomplete';
  expectedConclusion: 'success' | 'failure' | 'action_required';
}

const parityCases: ParityFixture[] = [
  {
    name: 'clean output',
    mandatoryTool: { tool: scannerKey, required: true, status: 'passed' },
    findings: [],
    expectedOutcome: 'non_blocking',
    expectedState: 'approved',
    expectedConclusion: 'success',
  },
  {
    name: 'blocking static finding',
    mandatoryTool: { tool: scannerKey, required: true, status: 'passed' },
    findings: [finding('blocker-1', 'blocker', 'static_tool')],
    expectedOutcome: 'blocking',
    expectedState: 'changes_requested',
    expectedConclusion: 'failure',
  },
  {
    name: 'unavailable required evidence',
    mandatoryTool: { tool: scannerKey, required: true, status: 'missing' },
    findings: [],
    expectedOutcome: 'incomplete',
    expectedState: 'incomplete',
    expectedConclusion: 'action_required',
  },
];

function runSyntheticScan(fixture: Pick<ParityFixture, 'mandatoryTool' | 'findings'>): ScanOutput {
  return {
    scanner: scannerKey,
    head,
    mandatoryTool: fixture.mandatoryTool,
    findings: fixture.findings,
  };
}

function runSyntheticReview(scanOutput: ScanOutput): ReviewOutput {
  if (scanOutput.head !== head) throw new Error('Unexpected head');
  return {
    agent: agentKey,
    manifestVersion,
    head: scanOutput.head,
    mandatoryTools: [scanOutput.mandatoryTool],
    findings: scanOutput.findings,
  };
}

function evaluateReview(reviewOutput: ReviewOutput) {
  const decision = computeAgentDecision({
    findings: reviewOutput.findings,
    mandatoryTools: reviewOutput.mandatoryTools,
  });
  const workflowState = deriveWorkflowState({
    decision,
    requiredSpecialists: [agentKey],
    specialists: [{ agentId: agentKey, required: true, status: 'completed' }],
  });
  const mapping = mapWorkflowStateToCheck({ state: workflowState.state });
  return {
    decision,
    state: workflowState.state,
    checkConclusion: mapping.checkConclusion,
  };
}

const copyOutput = (value: unknown) => deserialize(serialize(value));

const defaultInventory = {
  scanners: [{ key: scannerKey }],
  agents: [{ key: agentKey, manifestVersion }],
};

describe('offline M1 scanner-to-specialist parity', () => {
  it.each(parityCases)('matches direct evaluation for $name', async (fixture) => {
    const directScan = runSyntheticScan(fixture);
    const directReview = runSyntheticReview(directScan);
    const direct = evaluateReview(directReview);

    expect(direct.decision.outcome).toBe(fixture.expectedOutcome);
    expect(direct.state).toBe(fixture.expectedState);
    expect(direct.checkConclusion).toBe(fixture.expectedConclusion);

    const scan = vi.fn(({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) => {
      expect(dependencies).toEqual({ start: { type: 'pull_request', admitted: true } });
      expect(syntheticInput.head).toBe(head);
      return runSyntheticScan(fixture);
    });
    const review = vi.fn(
      ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) => {
        return runSyntheticReview(dependencies.scan as ScanOutput);
      },
    );
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory: defaultInventory,
      scan,
      review,
    });

    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};
    const dispatch = (nodeId: string) =>
      dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: { key: document.key, version: document.version, contentDigest: digest, records },
        nodeId,
        event: { type: 'pull_request', admitted: true },
        outputs,
        copyOutput,
        handlers: {
          ...handlers,
          finish: ({ dependencies }) => evaluateReview(dependencies.review as ReviewOutput),
        },
      });

    for (const nodeId of ['start', 'scan', 'review', 'finish']) {
      const result = await dispatch(nodeId);
      expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
        throw new Error(`Node ${nodeId} failed unexpectedly`);
      }
      records.push(result.record);
      outputs[nodeId] = result.output;
    }

    const dispatchedReview = outputs.review as ReviewOutput;
    const dispatched = outputs.finish as ReturnType<typeof evaluateReview>;

    expect(dispatchedReview).toEqual(directReview);
    expect(dispatched).toEqual(direct);
    expect(dispatched.decision).toEqual(direct.decision);
    expect(dispatched.checkConclusion).toBe(direct.checkConclusion);
    expect(scan).toHaveBeenCalledOnce();
    expect(review).toHaveBeenCalledOnce();
  });

  it('prevents downstream specialist execution when the scanner fails', async () => {
    const directFailedDecision = computeAgentDecision({
      findings: [],
      mandatoryTools: [{ tool: scannerKey, required: true, status: 'failed' }],
    });
    const directFailedState = deriveWorkflowState({
      decision: directFailedDecision,
      requiredSpecialists: [agentKey],
      specialists: [{ agentId: agentKey, required: true, status: 'missing' }],
    });
    const directFailedCheck = mapWorkflowStateToCheck({ state: directFailedState.state });

    expect(directFailedDecision.outcome).toBe('blocking');
    expect(directFailedState.state).toBe('incomplete');
    expect(directFailedCheck.checkConclusion).toBe('action_required');

    const scan = vi.fn().mockRejectedValue(new Error('synthetic scanner failure'));
    const review = vi.fn();
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory: defaultInventory,
      scan,
      review,
    });

    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};
    const startResult = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: { key: document.key, version: document.version, contentDigest: digest, records },
      nodeId: 'start',
      event: { type: 'pull_request', admitted: true },
      outputs,
      copyOutput,
      handlers,
    });
    expect(startResult).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    if (startResult.kind !== 'executed' || startResult.outcome !== 'succeeded') {
      throw new Error('start failed');
    }
    records.push(startResult.record);
    outputs.start = startResult.output;

    const scanResult = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: { key: document.key, version: document.version, contentDigest: digest, records },
      nodeId: 'scan',
      event: { type: 'pull_request', admitted: true },
      outputs,
      copyOutput,
      handlers,
    });
    expect(scanResult).toEqual({
      kind: 'executed',
      record: { nodeId: 'scan', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(scanResult).not.toHaveProperty('output');
    if (scanResult.kind !== 'executed') throw new Error('scan did not execute');
    records.push(scanResult.record);

    expect(JSON.stringify(records)).not.toContain('synthetic scanner failure');

    const replay = replayWorkflowGraph(document, digest, {
      key: document.key,
      version: document.version,
      contentDigest: digest,
      records,
    });
    expect(replay.ready).toEqual([]);
    expect(replay.prevented).toEqual(['finish', 'review']);

    await expect(
      dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: { key: document.key, version: document.version, contentDigest: digest, records },
        nodeId: 'review',
        event: { type: 'pull_request', admitted: true },
        outputs,
        copyOutput,
        handlers,
      }),
    ).rejects.toThrow('Workflow node is not ready');

    expect(scan).toHaveBeenCalledOnce();
    expect(review).not.toHaveBeenCalled();
  });

  it('serializes outputs and completion records midway and resumes without calling the scanner twice', async () => {
    const fixture = parityCases[1]!;
    const direct = evaluateReview(runSyntheticReview(runSyntheticScan(fixture)));

    const scan = vi.fn(() => runSyntheticScan(fixture));
    const review = vi.fn(({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) =>
      runSyntheticReview(dependencies.scan as ScanOutput),
    );
    const initialHandlers = createScannerSpecialistHandlers({
      head,
      inventory: defaultInventory,
      scan,
      review,
    });

    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};

    for (const nodeId of ['start', 'scan']) {
      const result = await dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: { key: document.key, version: document.version, contentDigest: digest, records },
        nodeId,
        event: { type: 'pull_request', admitted: true },
        outputs,
        copyOutput,
        handlers: initialHandlers,
      });
      expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
        throw new Error(`Node ${nodeId} failed`);
      }
      records.push(result.record);
      outputs[nodeId] = result.output;
    }

    // Persist midway as plain JSON and restore in a fresh resume context.
    const serializedRecords = JSON.stringify(records);
    const serializedOutputs = JSON.stringify(outputs);
    const resumedRecords = JSON.parse(serializedRecords) as WorkflowCompletionLedger['records'];
    const resumedOutputs = JSON.parse(serializedOutputs) as Record<string, unknown>;

    const resumedScan = vi.fn(() => {
      throw new Error('scanner must not be re-executed on resume');
    });
    const resumedReview = vi.fn(
      ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) =>
        runSyntheticReview(dependencies.scan as ScanOutput),
    );
    const resumedHandlers = createScannerSpecialistHandlers({
      head,
      inventory: defaultInventory,
      scan: resumedScan,
      review: resumedReview,
    });

    const resumeDispatch = (nodeId: string) =>
      dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: {
          key: document.key,
          version: document.version,
          contentDigest: digest,
          records: resumedRecords,
        },
        nodeId,
        event: { type: 'pull_request', admitted: true },
        outputs: resumedOutputs,
        copyOutput,
        handlers: {
          ...resumedHandlers,
          finish: ({ dependencies }) => evaluateReview(dependencies.review as ReviewOutput),
        },
      });

    expect(await resumeDispatch('scan')).toEqual({ kind: 'already_completed', nodeId: 'scan' });
    expect(resumedScan).not.toHaveBeenCalled();

    const reviewResult = await resumeDispatch('review');
    expect(reviewResult).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    if (reviewResult.kind !== 'executed' || reviewResult.outcome !== 'succeeded') {
      throw new Error('review failed on resume');
    }
    resumedRecords.push(reviewResult.record);
    resumedOutputs.review = reviewResult.output;

    const finishResult = await resumeDispatch('finish');
    expect(finishResult).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    if (finishResult.kind !== 'executed' || finishResult.outcome !== 'succeeded') {
      throw new Error('finish failed on resume');
    }
    expect(finishResult.output).toEqual(direct);
    expect(scan).toHaveBeenCalledOnce();
    expect(resumedScan).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
    expect(resumedReview).toHaveBeenCalledOnce();
  });

  it('refuses to reuse recorded work when the workflow pin changes', async () => {
    const records: WorkflowCompletionLedger['records'] = [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'scan', status: 'succeeded' },
    ];
    const outputs: Record<string, unknown> = {
      start: { type: 'pull_request', admitted: true },
      scan: runSyntheticScan(parityCases[0]!),
    };
    const scan = vi.fn();
    const review = vi.fn();
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory: defaultInventory,
      scan,
      review,
    });

    // Changed content digest cannot replay recorded completions.
    await expect(
      dispatchWorkflowNode({
        document,
        contentDigest: changedDigest,
        ledger: { key: document.key, version: document.version, contentDigest: digest, records },
        nodeId: 'review',
        event: { type: 'pull_request', admitted: true },
        outputs,
        copyOutput,
        handlers,
      }),
    ).rejects.toThrow('Workflow pin does not match completion ledger');

    // Changed workflow version cannot replay recorded completions.
    const nextVersionDoc = makeDocument(2);
    await expect(
      dispatchWorkflowNode({
        document: nextVersionDoc,
        contentDigest: digest,
        ledger: { key: document.key, version: document.version, contentDigest: digest, records },
        nodeId: 'review',
        event: { type: 'pull_request', admitted: true },
        outputs,
        copyOutput,
        handlers,
      }),
    ).rejects.toThrow('Workflow pin does not match completion ledger');

    // Changed specialist manifest version in the run inventory fails without invoking the agent.
    const driftedHandlers = createScannerSpecialistHandlers({
      head,
      inventory: {
        scanners: [{ key: scannerKey }],
        agents: [{ key: agentKey, manifestVersion: '2.0.0' }],
      },
      scan,
      review,
    });
    const driftedResult = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: { key: document.key, version: document.version, contentDigest: digest, records },
      nodeId: 'review',
      event: { type: 'pull_request', admitted: true },
      outputs,
      copyOutput,
      handlers: driftedHandlers,
    });
    expect(driftedResult).toEqual({
      kind: 'executed',
      record: { nodeId: 'review', status: 'failed' },
      outcome: 'handler_failed',
    });

    expect(scan).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
  });
});

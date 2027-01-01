import { describe, expect, it } from 'vitest';
import {
  computeAgentDecision,
  createShipReadySummary,
  ShipReadySummarySchema,
  WorkflowDocumentSchema,
  WorkflowStateDecisionSchema,
  type AgentDecision,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const HEAD_SHA = 'a'.repeat(40);
const DIGEST = 'b'.repeat(64);

function buildDocument() {
  return WorkflowDocumentSchema.parse({
    schemaVersion: 1,
    key: 'finish-readiness-presentation',
    version: 1,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      {
        id: 'required-a',
        type: 'specialist_agent',
        dependsOn: ['start'],
        config: {
          agent: 'alpha',
          manifestVersion: '1.0.0',
          timeoutMs: 10,
          maxCostMicrousd: 1,
        },
      },
      {
        id: 'required-b',
        type: 'specialist_agent',
        dependsOn: ['start'],
        config: {
          agent: 'beta',
          manifestVersion: '1.0.0',
          timeoutMs: 10,
          maxCostMicrousd: 1,
        },
      },
      {
        id: 'optional-c',
        type: 'specialist_agent',
        dependsOn: ['start'],
        config: {
          agent: 'gamma',
          manifestVersion: '1.0.0',
          timeoutMs: 10,
          maxCostMicrousd: 1,
        },
      },
      {
        id: 'finish',
        type: 'finish',
        dependsOn: ['required-a', 'required-b', 'optional-c'],
        config: {},
      },
    ],
  });
}

function buildLedger(key: string, version: number): WorkflowCompletionLedger {
  return {
    key,
    version,
    contentDigest: DIGEST,
    records: [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'required-a', status: 'succeeded' },
      { nodeId: 'required-b', status: 'succeeded' },
      { nodeId: 'optional-c', status: 'succeeded' },
    ],
  };
}

function reproducedBlocker(id: string) {
  return {
    id,
    fingerprint: `fp-${id}`,
    agentId: 'alpha',
    title: 'Reproduced blocker finding',
    body: 'Reproduced locally by synthetic fixture test.',
    severity: 'blocker' as const,
    evidenceLevel: 'test_reproduced' as const,
    confidence: 0.95,
    file: 'src/example.ts',
    line: 12,
    status: 'open' as const,
    headSha: HEAD_SHA,
  };
}

async function runFinishAndSummarize(params: {
  decision: AgentDecision;
  outputs: Record<string, unknown>;
  requiredSpecialists?: readonly string[];
  specialistOutputs?: readonly { nodeId: string; agentId: string; required?: boolean }[];
  humanReviewRequested?: boolean;
}) {
  const document = buildDocument();
  const requiredSpecialists = params.requiredSpecialists ?? ['alpha', 'beta'];
  const specialistOutputs = params.specialistOutputs ?? [
    { nodeId: 'required-a', agentId: requiredSpecialists[0]! },
    { nodeId: 'required-b', agentId: requiredSpecialists[1]! },
    { nodeId: 'optional-c', agentId: 'gamma', required: false },
  ];
  const result = await dispatchWorkflowNode({
    document,
    contentDigest: DIGEST,
    ledger: buildLedger(document.key, document.version),
    nodeId: 'finish',
    event: { type: 'pull_request', admitted: true },
    outputs: params.outputs,
    copyOutput: (value) => structuredClone(value),
    finish: {
      decision: params.decision,
      requiredSpecialists,
      specialistOutputs,
      ...(params.humanReviewRequested === undefined
        ? {}
        : { humanReviewRequested: params.humanReviewRequested }),
    },
  });
  if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
    throw new Error('Expected finish node dispatch to succeed');
  }
  const workflow = WorkflowStateDecisionSchema.parse(result.output);
  const before = structuredClone({ decision: params.decision, workflow });
  const summary = ShipReadySummarySchema.parse(
    createShipReadySummary({ decision: params.decision, workflow }),
  );
  expect({ decision: params.decision, workflow }).toEqual(before);
  return { workflow, summary };
}

describe('finish readiness presentation integration', () => {
  it('preserves approved state and required/optional specialist coverage from finish dispatch', async () => {
    const decision = computeAgentDecision({ findings: [] });
    const { workflow, summary } = await runFinishAndSummarize({
      decision,
      outputs: {
        'required-a': { agentId: 'alpha', status: 'completed' },
        'required-b': { agentId: 'beta', status: 'completed' },
        'optional-c': { agentId: 'gamma', status: 'skipped' },
      },
    });

    expect(summary.state).toBe(workflow.state);
    expect(summary.state).toBe('approved');
    expect(summary.blocking).toBe(false);
    expect(summary.requiresHuman).toBe(false);
    expect(summary.blockers).toEqual([]);
    expect(summary.incomplete).toEqual(['skipped optional specialist: gamma']);
    expect(summary.coverage).toEqual([
      { specialist: 'alpha', required: true, status: 'completed' },
      { specialist: 'beta', required: true, status: 'completed' },
      { specialist: 'gamma', required: false, status: 'skipped' },
    ]);
  });

  it('explains simultaneous failed required tool, missing required tool, and failed required specialist', async () => {
    const decision = computeAgentDecision({
      findings: [],
      mandatoryTools: [
        { tool: 'lint', status: 'failed' },
        { tool: 'ci', status: 'missing' },
        { tool: 'style', required: false, status: 'skipped' },
      ],
    });
    const { workflow, summary } = await runFinishAndSummarize({
      decision,
      outputs: {
        'required-a': { agentId: 'alpha', status: 'completed' },
        'required-b': { agentId: 'beta', status: 'failed' },
        'optional-c': { agentId: 'gamma', status: 'skipped' },
      },
    });

    expect(summary.state).toBe('failed');
    expect(summary.blocking).toBe(workflow.blocking);
    expect(summary.blocking).toBe(true);
    expect(summary.requiresHuman).toBe(workflow.requiresHuman);
    expect(summary.requiresHuman).toBe(false);
    expect(summary.narrative).toContain('Workflow state: failed.');
    expect(summary.narrative).toContain('failed required specialist: beta');
    expect(summary.blockers).toEqual(
      expect.arrayContaining([
        'failed required tool: lint',
        'missing required tool: ci',
        'failed required specialist: beta',
      ]),
    );
    expect(summary.incomplete).toEqual(
      expect.arrayContaining([
        'failed required tool: lint',
        'missing required tool: ci',
        'skipped optional tool: style',
        'failed required specialist: beta',
        'skipped optional specialist: gamma',
      ]),
    );
    expect(summary.coverage).toEqual([
      { specialist: 'alpha', required: true, status: 'completed' },
      { specialist: 'beta', required: true, status: 'failed' },
      { specialist: 'gamma', required: false, status: 'skipped' },
    ]);
  });

  it('preserves human-review flag and reports simultaneous missing specialist and missing tool gaps', async () => {
    const decision = computeAgentDecision({
      findings: [],
      mandatoryTools: [{ tool: 'typecheck', status: 'missing' }],
    });
    const { workflow, summary } = await runFinishAndSummarize({
      decision,
      specialistOutputs: [
        { nodeId: 'required-a', agentId: 'alpha' },
        { nodeId: 'optional-c', agentId: 'gamma', required: false },
      ],
      outputs: {
        'required-a': { agentId: 'alpha', status: 'completed' },
        'required-b': { agentId: 'beta', status: 'completed' },
        'optional-c': { agentId: 'gamma', status: 'completed' },
      },
    });

    expect(summary.state).toBe('incomplete');
    expect(summary.blocking).toBe(workflow.blocking);
    expect(summary.blocking).toBe(true);
    expect(summary.requiresHuman).toBe(workflow.requiresHuman);
    expect(summary.requiresHuman).toBe(true);
    expect(summary.narrative).toContain('missing required specialist: beta');
    expect(summary.blockers).toEqual(
      expect.arrayContaining([
        'missing required tool: typecheck',
        'missing required specialist: beta',
      ]),
    );
    expect(summary.incomplete).toEqual(
      expect.arrayContaining([
        'missing required tool: typecheck',
        'missing required specialist: beta',
      ]),
    );
  });

  it('retains a reproduced blocker and preserves blocking flag when required work is complete', async () => {
    const decision = computeAgentDecision({
      findings: [reproducedBlocker('repro-auth-bypass')],
    });
    const { workflow, summary } = await runFinishAndSummarize({
      decision,
      outputs: {
        'required-a': { agentId: 'alpha', status: 'completed' },
        'required-b': { agentId: 'beta', status: 'completed' },
        'optional-c': { agentId: 'gamma', status: 'skipped' },
      },
    });

    expect(summary.state).toBe('changes_requested');
    expect(summary.blocking).toBe(workflow.blocking);
    expect(summary.blocking).toBe(true);
    expect(summary.requiresHuman).toBe(workflow.requiresHuman);
    expect(summary.requiresHuman).toBe(false);
    expect(summary.narrative).toContain('Workflow state: changes_requested.');
    expect(summary.blockers).toContain('finding meets the blocking policy: repro-auth-bypass');
  });

  it('sanitizes synthetic untrusted display text while keeping reproduced blocker and tool/specialist gaps', async () => {
    const untrustedFindingId = 'repro-1 <img src=x> @person\n```ts';
    const untrustedTool = 'scan <script>alert(1)</script> @team';
    const untrustedSpecialist = 'sec-audit <script> @owner';
    const decision = computeAgentDecision({
      findings: [reproducedBlocker(untrustedFindingId)],
      mandatoryTools: [{ tool: untrustedTool, status: 'failed' }],
    });
    const { summary } = await runFinishAndSummarize({
      decision,
      requiredSpecialists: ['alpha', untrustedSpecialist],
      outputs: {
        'required-a': { agentId: 'alpha', status: 'completed' },
        'required-b': { agentId: untrustedSpecialist, status: 'skipped' },
        'optional-c': { agentId: 'gamma', status: 'completed' },
      },
    });

    expect(summary.state).toBe('incomplete');
    expect(summary.blocking).toBe(true);
    expect(summary.requiresHuman).toBe(true);
    expect(summary.blockers).toEqual(
      expect.arrayContaining([
        expect.stringContaining('finding meets the blocking policy: repro-1'),
        expect.stringContaining('failed required tool: scan'),
        expect.stringContaining('skipped required specialist: sec-audit'),
      ]),
    );
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('<script>');
    expect(serialized).not.toContain('<img');
    expect(serialized).not.toContain('@person');
    expect(serialized).not.toContain('@team');
    expect(serialized).not.toContain('@owner');
    expect(serialized).not.toContain('```');
  });

  it('preserves human_review state and flags when human review is requested', async () => {
    const decision = computeAgentDecision({ findings: [] });
    const { workflow, summary } = await runFinishAndSummarize({
      decision,
      humanReviewRequested: true,
      outputs: {
        'required-a': { agentId: 'alpha', status: 'completed' },
        'required-b': { agentId: 'beta', status: 'completed' },
        'optional-c': { agentId: 'gamma', status: 'completed' },
      },
    });

    expect(summary.state).toBe('human_review');
    expect(summary.blocking).toBe(workflow.blocking);
    expect(summary.blocking).toBe(true);
    expect(summary.requiresHuman).toBe(workflow.requiresHuman);
    expect(summary.requiresHuman).toBe(true);
    expect(summary.narrative).toContain('Workflow state: human_review.');
    expect(summary.narrative).toContain('human review requested');
  });

  it('rejects a mismatched specialist identity before finish can produce a reassuring narrative', async () => {
    const document = buildDocument();
    const decision = computeAgentDecision({ findings: [] });

    await expect(
      dispatchWorkflowNode({
        document,
        contentDigest: DIGEST,
        ledger: buildLedger(document.key, document.version),
        nodeId: 'finish',
        event: { type: 'pull_request', admitted: true },
        outputs: {
          'required-a': { agentId: 'beta', status: 'completed' },
          'required-b': { agentId: 'beta', status: 'completed' },
          'optional-c': { agentId: 'gamma', status: 'skipped' },
        },
        copyOutput: (value) => structuredClone(value),
        finish: {
          decision,
          requiredSpecialists: ['alpha', 'beta'],
          specialistOutputs: [
            { nodeId: 'required-a', agentId: 'alpha' },
            { nodeId: 'required-b', agentId: 'beta' },
            { nodeId: 'optional-c', agentId: 'gamma', required: false },
          ],
        },
      }),
    ).rejects.toThrow('Specialist result identity or status mismatch');
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  WorkflowDocumentSchema,
  evaluateWorkflowConsensus,
  type Finding,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { arbitrateOfflineFinding } from '@ctr/review';
import { createConsensusNodeHandler } from '../src/consensus-node-handler.js';
import { createArbitratorHandler } from '../src/workflow-arbitrator-dispatch.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const HEAD = 'a'.repeat(40);
const DIGEST = 'c'.repeat(64);
const EVENT = { type: 'pull_request' as const, admitted: true as const };
const roster = ['vote-a', 'vote-b', 'vote-c'].map((predecessorId, i) => ({
  predecessorId,
  agentId: `reviewer-${String.fromCharCode(97 + i)}`,
}));
const finding: Finding = {
  id: 'synthetic-blocker',
  fingerprint: 'fixture-fp',
  agentId: 'producer',
  title: 'Reproduced blocker',
  body: 'Synthetic independently reproduced defect.',
  severity: 'blocker',
  evidenceLevel: 'test_reproduced',
  confidence: 1,
  file: 'src/example.ts',
  line: 4,
  status: 'open',
  headSha: HEAD,
};
const cases = JSON.parse(
  readFileSync(new URL('./fixtures/consensus-arbitrator-cases.json', import.meta.url), 'utf8'),
) as {
  name: string;
  votes: ('agree' | 'disagree' | 'abstain')[];
  verifier: 'valid' | 'missing';
  consensus: 'accepted' | 'unresolved';
  arbitration: 'veto' | 'human_review';
  reason: string;
  dissenters: string[];
  evidenceRefs: string[];
}[];

const document = (withVerifier = true) =>
  WorkflowDocumentSchema.parse({
    schemaVersion: 1,
    key: 'consensus-arbitrator-equivalence',
    version: 1,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      ...roster.map(({ predecessorId, agentId }) => ({
        id: predecessorId,
        type: 'specialist_agent',
        dependsOn: ['start'],
        config: { agent: agentId, manifestVersion: '1.0.0', timeoutMs: 100, maxCostMicrousd: 1 },
      })),
      {
        id: 'producer',
        type: 'specialist_agent',
        dependsOn: ['start'],
        config: { agent: 'producer', manifestVersion: '1.0.0', timeoutMs: 100, maxCostMicrousd: 1 },
      },
      ...(withVerifier
        ? [
            {
              id: 'verifier',
              type: 'specialist_agent' as const,
              dependsOn: ['start'],
              config: {
                agent: 'independent-verifier',
                manifestVersion: '1.0.0',
                timeoutMs: 100,
                maxCostMicrousd: 1,
              },
            },
          ]
        : []),
      {
        id: 'consensus',
        type: 'consensus',
        dependsOn: roster.map((r) => r.predecessorId),
        config: { strategy: 'majority' },
      },
      {
        id: 'arbiter',
        type: 'arbitrator',
        dependsOn: [
          'producer',
          ...roster.map((r) => r.predecessorId),
          ...(withVerifier ? ['verifier'] : []),
        ],
        config: { agent: 'arbiter', manifestVersion: '1.0.0', timeoutMs: 100, maxCostMicrousd: 1 },
      },
      { id: 'finish', type: 'finish', dependsOn: ['consensus', 'arbiter'], config: {} },
    ],
  });

const baseRecords = (withVerifier: boolean): WorkflowCompletionLedger['records'] => [
  { nodeId: 'start', status: 'succeeded' },
  { nodeId: 'producer', status: 'succeeded' },
  ...roster.map(({ predecessorId }) => ({ nodeId: predecessorId, status: 'succeeded' as const })),
  ...(withVerifier ? [{ nodeId: 'verifier', status: 'succeeded' as const }] : []),
];

describe('worker consensus and offline arbitration equivalence', () => {
  it.each(cases)('$name', async (scenario) => {
    const hasVerifier = scenario.verifier === 'valid';
    const graph = document(hasVerifier);
    const votes = Object.fromEntries(
      roster.map((entry, i) => [
        entry.predecessorId,
        {
          agentId: entry.agentId,
          findingId: finding.id,
          vote: scenario.votes[i],
        },
      ]),
    );
    const outputs = {
      ...votes,
      producer: { producerVendor: 'producer-vendor', finding, evidenceRefs: ['fixture:finding'] },
      ...(hasVerifier
        ? {
            verifier: {
              verifier: {
                findingId: finding.id,
                headSha: HEAD,
                agentId: 'independent-verifier',
                vendor: 'verifier-vendor',
                tier: 'verifier',
                verdict: 'confirmed',
                evidenceLevel: 'test_reproduced',
                evidenceRef: 'fixture:verifier',
              },
            },
          }
        : {}),
    };
    const consensusNode = graph.nodes.find((n) => n.id === 'consensus');
    if (!consensusNode || consensusNode.type !== 'consensus')
      throw new Error('missing consensus node');
    const publicConsensus = evaluateWorkflowConsensus({
      node: consensusNode,
      roster,
      finding,
      votes: roster.map(({ predecessorId, agentId }, i) => ({
        predecessorId,
        agentId,
        findingId: finding.id,
        vote: scenario.votes[i]!,
      })),
    });
    const consensusDispatch = await dispatchWorkflowNode({
      document: graph,
      contentDigest: DIGEST,
      ledger: {
        key: graph.key,
        version: graph.version,
        contentDigest: DIGEST,
        records: baseRecords(hasVerifier),
      },
      nodeId: 'consensus',
      event: EVENT,
      outputs,
      copyOutput: structuredClone,
      handlers: {
        consensus: createConsensusNodeHandler({
          roster,
          finding,
          policy: {
            minimumEvidenceLevel: 'static_tool',
            minimumSeverity: 'high',
            minimumConfidence: 0.7,
          },
        }),
      },
    });
    expect(consensusDispatch).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { outcome: scenario.consensus },
    });
    expect(publicConsensus.outcome).toBe(scenario.consensus);
    expect(publicConsensus.reproducedBlocker).toBe(true);
    expect(publicConsensus.decision).toMatchObject({ blocking: true });

    const arbitrationInput = {
      finding,
      producerVendor: 'producer-vendor',
      votes: roster.map(({ agentId }, i) => ({
        agentId,
        findingId: finding.id,
        vote: scenario.votes[i]!,
      })),
      ...(hasVerifier ? { verifier: (outputs.verifier as { verifier: object }).verifier } : {}),
    };
    const publicArbitration = arbitrateOfflineFinding(arbitrationInput);
    const arbitrationOutputs = {
      ...Object.fromEntries(
        roster.map((entry) => [
          entry.predecessorId,
          {
            headSha: HEAD,
            vote: votes[entry.predecessorId],
            evidenceRefs: [`fixture:${entry.predecessorId}`],
          },
        ]),
      ),
      producer: outputs.producer,
      ...(hasVerifier ? { verifier: outputs.verifier } : {}),
    };
    const arbitrationDispatch = await dispatchWorkflowNode({
      document: graph,
      contentDigest: DIGEST,
      ledger: {
        key: graph.key,
        version: graph.version,
        contentDigest: DIGEST,
        records: baseRecords(hasVerifier),
      },
      nodeId: 'arbiter',
      event: EVENT,
      outputs: arbitrationOutputs,
      copyOutput: structuredClone,
      handlers: createArbitratorHandler({
        arbitrator: { agent: 'arbiter', manifestVersion: '1.0.0' },
        headSha: HEAD,
        sources: {
          findingNodeId: 'producer',
          voteNodeIds: roster.map((r) => r.predecessorId),
          ...(hasVerifier ? { verifierNodeId: 'verifier' } : {}),
        },
      }),
    });
    expect(arbitrationDispatch).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    if (arbitrationDispatch.kind !== 'executed' || arbitrationDispatch.outcome !== 'succeeded')
      throw new Error('arbitration dispatch failed');
    const output = arbitrationDispatch.output as {
      decision: typeof publicArbitration;
      evidenceRefs: string[];
      unresolvedHumanReview: boolean;
    };
    expect(output.decision).toEqual(publicArbitration);
    expect(publicArbitration).toMatchObject({
      outcome: scenario.arbitration,
      reason: scenario.reason,
      dissentingAgentIds: scenario.dissenters,
    });
    expect(output.evidenceRefs).toEqual(scenario.evidenceRefs);
    expect(output.unresolvedHumanReview).toBe(scenario.arbitration === 'human_review');
  });

  it('rejects a predecessor identity mismatch and a foreign pinned head independently', async () => {
    const graph = document(true);
    const outputs = Object.fromEntries(
      roster.map(({ predecessorId, agentId }) => [
        predecessorId,
        { agentId, findingId: finding.id, vote: 'agree' },
      ]),
    );
    const consensus = await dispatchWorkflowNode({
      document: graph,
      contentDigest: DIGEST,
      ledger: {
        key: graph.key,
        version: graph.version,
        contentDigest: DIGEST,
        records: baseRecords(true),
      },
      nodeId: 'consensus',
      event: EVENT,
      outputs: { ...outputs, 'vote-a': { ...outputs['vote-a'], agentId: 'foreign-agent' } },
      copyOutput: structuredClone,
      handlers: {
        consensus: createConsensusNodeHandler({
          roster,
          finding,
          policy: {
            minimumEvidenceLevel: 'static_tool',
            minimumSeverity: 'high',
            minimumConfidence: 0.7,
          },
        }),
      },
    });
    expect(consensus).toMatchObject({ kind: 'executed', outcome: 'handler_failed' });

    const arbitration = await dispatchWorkflowNode({
      document: graph,
      contentDigest: DIGEST,
      ledger: {
        key: graph.key,
        version: graph.version,
        contentDigest: DIGEST,
        records: baseRecords(true),
      },
      nodeId: 'arbiter',
      event: EVENT,
      outputs: {
        ...Object.fromEntries(
          roster.map((entry) => [
            entry.predecessorId,
            { headSha: HEAD, vote: outputs[entry.predecessorId] },
          ]),
        ),
        producer: {
          producerVendor: 'producer-vendor',
          finding: { ...finding, headSha: 'b'.repeat(40) },
        },
        verifier: {
          verifier: {
            findingId: finding.id,
            headSha: HEAD,
            agentId: 'independent-verifier',
            vendor: 'verifier-vendor',
            tier: 'verifier',
            verdict: 'confirmed',
            evidenceLevel: 'test_reproduced',
            evidenceRef: 'fixture:verifier',
          },
        },
      },
      copyOutput: structuredClone,
      handlers: createArbitratorHandler({
        arbitrator: { agent: 'arbiter', manifestVersion: '1.0.0' },
        headSha: HEAD,
        sources: {
          findingNodeId: 'producer',
          voteNodeIds: roster.map((r) => r.predecessorId),
          verifierNodeId: 'verifier',
        },
      }),
    });
    expect(arbitration).toMatchObject({ kind: 'executed', outcome: 'handler_failed' });
  });
});

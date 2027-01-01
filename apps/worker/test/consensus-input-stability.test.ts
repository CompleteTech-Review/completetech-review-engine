import { describe, expect, it } from 'vitest';
import {
  WorkflowDocumentSchema,
  type BlockingPolicy,
  type Finding,
  type WorkflowConsensusRosterEntry,
} from '@ctr/core';
import { createConsensusNodeHandler } from '../src/consensus-node-handler.js';

const finding: Finding = {
  id: 'critical-finding',
  fingerprint: 'unsafe-default',
  agentId: 'agent-a',
  title: 'Unsafe default',
  body: 'A reproduced fixture exposes an unsafe default.',
  severity: 'blocker',
  evidenceLevel: 'test_reproduced',
  confidence: 1,
  file: 'src/config.ts',
  line: 3,
  status: 'open',
  headSha: 'a'.repeat(40),
};
const roster: WorkflowConsensusRosterEntry[] = [
  { predecessorId: 'vote-a', agentId: 'agent-a' },
  { predecessorId: 'vote-b', agentId: 'agent-b' },
  { predecessorId: 'vote-c', agentId: 'agent-c' },
];
const policy: BlockingPolicy = {
  minimumEvidenceLevel: 'static_tool',
  minimumSeverity: 'high',
  minimumConfidence: 0.7,
};
const node = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'consensus-input-stability',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    ...['vote-a', 'vote-b', 'vote-c'].map((id) => ({
      id,
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: { agent: id, manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    })),
    {
      id: 'consensus',
      type: 'consensus',
      dependsOn: ['vote-a', 'vote-b', 'vote-c'],
      config: { strategy: 'majority' },
    },
    { id: 'finish', type: 'finish', dependsOn: ['consensus'], config: {} },
  ],
}).nodes.find((candidate) => candidate.type === 'consensus');
if (!node || node.type !== 'consensus') throw new Error('consensus node missing');

function output(agentId: string, choice: 'agree' | 'disagree' | 'abstain') {
  return { agentId, findingId: finding.id, vote: choice };
}

describe('consensus handler input stability', () => {
  it('pins roster and finding evidence when constructed while votes finish', () => {
    const suppliedRoster = structuredClone(roster);
    const suppliedFinding = structuredClone(finding);
    const suppliedPolicy = structuredClone(policy);
    const handler = createConsensusNodeHandler({
      roster: suppliedRoster,
      finding: suppliedFinding,
      policy: suppliedPolicy,
    });

    suppliedRoster[0]!.predecessorId = 'changed-predecessor';
    suppliedRoster[0]!.agentId = 'changed-agent';
    suppliedFinding.body = 'Changed evidence after the branches started.';
    suppliedFinding.evidenceLevel = 'model_inferred';
    suppliedFinding.severity = 'low';
    suppliedPolicy.minimumSeverity = 'blocker';

    const result = handler({
      node,
      dependencies: {
        'vote-a': output('agent-a', 'agree'),
        'vote-b': output('agent-b', 'agree'),
        'vote-c': output('agent-c', 'disagree'),
      },
    });

    expect(result).toMatchObject({
      outcome: 'accepted',
      reproducedBlocker: true,
      decision: { blocking: true },
      counts: { agree: 2, disagree: 1, total: 3 },
    });
  });

  it('keeps missing votes unresolved and earlier results detached from later calls', () => {
    const suppliedRoster = structuredClone(roster);
    const handler = createConsensusNodeHandler({
      roster: suppliedRoster,
      finding,
      policy,
    });
    const dependencies: Record<string, unknown> = {
      'vote-a': output('agent-a', 'agree'),
      'vote-b': undefined,
      'vote-c': output('agent-c', 'abstain'),
    };

    const earlier = handler({ node, dependencies });
    suppliedRoster[1]!.predecessorId = 'later-change';
    dependencies['vote-b'] = output('agent-b', 'agree');
    const later = handler({ node, dependencies });

    expect(earlier).toMatchObject({
      outcome: 'unresolved',
      missingPredecessors: ['vote-b'],
      counts: { agree: 1, abstain: 1, total: 2 },
    });
    expect(later).toMatchObject({
      outcome: 'accepted',
      missingPredecessors: [],
      counts: { agree: 2, abstain: 1, total: 3 },
    });
    expect(earlier).toMatchObject({ missingPredecessors: ['vote-b'] });
  });

  it('validates and counts the same single read of each vote field', () => {
    let reads = 0;
    const unstableVote = {
      agentId: 'agent-a',
      findingId: finding.id,
      get vote() {
        reads += 1;
        return reads === 1 ? 'agree' : 'disagree';
      },
    };
    const handler = createConsensusNodeHandler({ roster, finding, policy });
    const result = handler({
      node,
      dependencies: {
        'vote-a': unstableVote,
        'vote-b': output('agent-b', 'agree'),
        'vote-c': output('agent-c', 'disagree'),
      },
    });

    expect(reads).toBe(1);
    expect(result).toMatchObject({
      outcome: 'accepted',
      counts: { agree: 2, disagree: 1, total: 3 },
    });
  });
});

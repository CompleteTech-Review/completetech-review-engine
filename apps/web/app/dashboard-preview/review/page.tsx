import { AgentStages, type AgentStagesData } from './agent-stages';
import { FusionMemberCards, type FusionMemberRecordView } from './fusion-member-cards';
import { ReviewOutcomes, reviewOutcomesFixture } from './review-outcomes';
import { ReviewSummary } from './review-summary';
import { StageGraph } from './stage-graph';
import { projectReviewStages } from './stage-projection';
import type { WorkflowCompletionLedger, WorkflowDocument } from '@ctr/core';
import styles from './stage-graph.module.css';

const workflow: WorkflowDocument = {
  schemaVersion: 1,
  key: 'fictional-review',
  version: 1,
  nodes: [
    { id: 'trigger', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'security', type: 'routing', dependsOn: ['trigger'], config: { preset: 'standard' } },
    { id: 'quality', type: 'routing', dependsOn: ['trigger'], config: { preset: 'standard' } },
    {
      id: 'verify',
      type: 'consensus',
      dependsOn: ['security', 'quality'],
      config: { strategy: 'all' },
    },
    {
      id: 'publish',
      type: 'publisher',
      dependsOn: ['verify'],
      config: { channel: 'github', mode: 'dry_run', timeoutMs: 1000 },
    },
    { id: 'finish', type: 'finish', dependsOn: ['publish'], config: {} },
  ],
};
const workflowDigest = 'c'.repeat(64);
const ledger: WorkflowCompletionLedger = {
  key: workflow.key,
  version: workflow.version,
  contentDigest: workflowDigest,
  records: [
    { nodeId: 'trigger', status: 'succeeded' },
    { nodeId: 'security', status: 'failed' },
  ],
};
const stageProjection = projectReviewStages(workflow, workflowDigest, ledger, [
  {
    nodeId: 'quality',
    key: workflow.key,
    version: workflow.version,
    contentDigest: workflowDigest,
    status: 'running',
  },
]);

const agents: AgentStagesData[] = [
  {
    name: 'Security (security)',
    status: 'running',
    findingCount: 1,
    unresolvedCount: 1,
    severityCounts: { blocker: 0, high: 1, medium: 0, low: 0, info: 0 },
    steps: [
      { id: 'security-model', model: 'Security model', contextMode: 'Focused', findingCount: 1 },
    ],
  },
  {
    name: 'Quality (quality)',
    status: 'completed',
    findingCount: 1,
    unresolvedCount: 1,
    severityCounts: { blocker: 0, high: 0, medium: 0, low: 1, info: 0 },
    steps: [
      {
        id: 'quality-model',
        model: 'Quality model',
        contextMode: 'Full',
        findingCount: 1,
        vote: 'Comment',
        elapsedMs: 1200,
        costUsd: 0.32,
      },
    ],
  },
];

const fusionMembers: FusionMemberRecordView[] = [
  {
    agentId: 'security',
    status: 'success',
    findings: [
      { file: 'src/auth.ts', line: 42 },
      { file: 'src/auth.ts', line: 42 },
    ],
    count: 2,
  },
  { agentId: 'quality', status: 'success', findings: [], count: 0 },
  { agentId: 'accessibility', status: 'failed', findings: [], count: 0 },
  { agentId: 'performance', status: 'missing', findings: [], count: 0 },
];

export default function ReviewPage() {
  return (
    <main className={`shell ${styles.review}`}>
      <h1>Pull request review preview</h1>
      <p>Example data only. This preview does not connect to GitHub or represent your access.</p>
      <ReviewSummary />
      <StageGraph stages={stageProjection.stages} available={stageProjection.available} />
      <section aria-label="Agent timelines">
        <h2>Agent timelines</h2>
        {agents.map((agent) => (
          <AgentStages key={agent.name} agent={agent} />
        ))}
      </section>
      <FusionMemberCards records={fusionMembers} />
      <ReviewOutcomes data={{ ...reviewOutcomesFixture, actualMicros: null }} />
    </main>
  );
}

import { AgentStages, type AgentStagesData } from './agent-stages';
import { FusionMemberCards, type FusionMemberRecordView } from './fusion-member-cards';
import { ReviewOutcomes, reviewOutcomesFixture } from './review-outcomes';
import { ReviewSummary } from './review-summary';
import { StageGraph, type Stage } from './stage-graph';
import styles from './stage-graph.module.css';

const stages: Stage[] = [
  { id: 'trigger', name: 'Trigger', dependsOn: [], status: 'completed' },
  { id: 'security', name: 'Security', dependsOn: ['trigger'], status: 'running' },
  { id: 'quality', name: 'Quality', dependsOn: ['trigger'], status: 'completed' },
  { id: 'verify', name: 'Verify', dependsOn: ['security', 'quality'], status: 'blocked' },
  { id: 'publish', name: 'Publish', dependsOn: ['verify'], status: 'pending' },
];

const agents: AgentStagesData[] = [
  {
    name: 'Security (security)',
    status: 'running',
    findingCount: 1,
    unresolvedCount: 1,
    severityCounts: { blocker: 0, high: 1, medium: 0, low: 0, info: 0 },
    ciAvailability: { state: 'unknown' },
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
    ciAvailability: { state: 'none' },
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
  {
    name: 'Supply chain (supply-chain)',
    status: 'completed',
    findingCount: 0,
    unresolvedCount: 0,
    severityCounts: { blocker: 0, high: 0, medium: 0, low: 0, info: 0 },
    ciAvailability: { state: 'available' },
    steps: [
      {
        id: 'supply-chain-model',
        model: 'Supply chain model',
        contextMode: 'Focused',
        findingCount: 0,
        vote: 'Approve',
        elapsedMs: 850,
        costUsd: 0.14,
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
      <ReviewSummary agents={agents} />
      <StageGraph stages={stages} />
      <section aria-label="Agent timelines">
        <h2>Agent timelines</h2>
        {agents.map((agent) => (
          <AgentStages key={agent.id ?? agent.name} agent={agent} />
        ))}
      </section>
      <FusionMemberCards records={fusionMembers} />
      <ReviewOutcomes data={{ ...reviewOutcomesFixture, actualMicros: null }} />
    </main>
  );
}

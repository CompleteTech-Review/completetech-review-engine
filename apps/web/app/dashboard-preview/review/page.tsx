import { AgentStages, type AgentStagesData } from './agent-stages';
import { ReviewOutcomes, reviewOutcomesFixture } from './review-outcomes';
import { ReviewHeads, StageGraph, type Stage } from './stage-graph';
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

export default function ReviewPage() {
  return (
    <main className={`shell ${styles.review}`}>
      <h1>Pull request review preview</h1>
      <p>Example data only. This preview does not connect to GitHub or represent your access.</p>
      <div className={styles.summary}>
        <ReviewHeads current="abc1234" reviewed="def5678" />
        <section className={styles.panel} aria-labelledby="review-status">
          <h2 id="review-status">Review status</h2>
          <p>
            <strong>Blocked</strong>
          </p>
          <p>Queued → Running → Verifying → Blocked</p>
        </section>
      </div>
      <p>All sections below show partial results for the reviewed head above.</p>
      <StageGraph stages={stages} />
      <section aria-label="Agent timelines">
        <h2>Agent timelines</h2>
        {agents.map((agent) => (
          <AgentStages key={agent.name} agent={agent} />
        ))}
      </section>
      <ReviewOutcomes data={{ ...reviewOutcomesFixture, actualMicros: null }} />
    </main>
  );
}

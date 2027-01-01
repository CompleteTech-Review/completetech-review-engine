import type { AgentStagesData } from './agent-stages';
import { CiAvailabilitySummary } from './ci-availability';
import { ReviewHeads } from './stage-graph';
import styles from './stage-graph.module.css';

export function ReviewSummary({ agents = [] }: { agents?: readonly AgentStagesData[] }) {
  return (
    <>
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
      <CiAvailabilitySummary agents={agents} />
    </>
  );
}

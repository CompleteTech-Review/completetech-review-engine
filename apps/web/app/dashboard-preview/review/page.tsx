import { ReviewHeads, StageGraph, type Stage } from './stage-graph';
import styles from './stage-graph.module.css';

const stages: Stage[] = [
  { id: 'trigger', name: 'Trigger', dependsOn: [], status: 'completed' },
  { id: 'security', name: 'Security', dependsOn: ['trigger'], status: 'running' },
  { id: 'quality', name: 'Quality', dependsOn: ['trigger'], status: 'completed' },
  { id: 'verify', name: 'Verify', dependsOn: ['security', 'quality'], status: 'blocked' },
  { id: 'publish', name: 'Publish', dependsOn: ['verify'], status: 'pending' },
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
      <StageGraph stages={stages} />
    </main>
  );
}

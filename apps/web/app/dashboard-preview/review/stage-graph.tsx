import { TimelineStatus } from './agent-stages';
import styles from './stage-graph.module.css';

export type Stage = {
  id: string;
  name: string;
  dependsOn: readonly string[];
  status?:
    | 'pending'
    | 'queued'
    | 'running'
    | 'verifying'
    | 'awaiting developer'
    | 'completed'
    | 'skipped'
    | 'failed'
    | 'blocked';
};

export function ReviewHeads({ current, reviewed }: { current: string; reviewed: string }) {
  const stale = current !== reviewed;
  return (
    <div className={styles.panel}>
      <h2>Review 42</h2>
      <p>
        Current head: <code>{current}</code>
      </p>
      <p>
        Reviewed head: <code>{reviewed}</code>
      </p>
      <p>
        <strong>{stale ? 'Stale results' : 'Results match current head'}</strong>
      </p>
      {stale && <p>These results are for a previous head and do not reflect the current head.</p>}
    </div>
  );
}

function statusLabel({ status }: Stage) {
  return status ? status.charAt(0).toUpperCase() + status.slice(1) : 'No result';
}

export function StageGraph({ stages }: { stages: readonly Stage[] }) {
  const names = new Map(stages.map((stage) => [stage.id, stage.name]));
  return (
    <section aria-labelledby="workflow-stages" className={styles.panel}>
      <h2 id="workflow-stages">Workflow stages</h2>
      <TimelineStatus
        entries={stages.map((stage) => ({
          id: stage.id,
          label: `${stage.name} (${stage.id})`,
          results: [statusLabel(stage)],
        }))}
      />
      {stages.length === 0 ? (
        <p>No workflow stages in this example.</p>
      ) : (
        <ol className={styles.stages}>
          {stages.map((stage) => (
            <li className={styles.stage} key={stage.id}>
              <h3>
                {stage.name} <span className={styles.id}>({stage.id})</span>
              </h3>
              <p>
                Status: <strong>{statusLabel(stage)}</strong>
              </p>
              <p>
                {stage.dependsOn.length
                  ? `Depends on: ${stage.dependsOn.map((id) => `${names.get(id) ?? 'Unknown stage'} (${id})`).join(', ')}`
                  : 'No dependencies'}
              </p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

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
    | 'blocked'
    | 'prevented'
    | 'waiting'
    | 'ready';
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

export function StageGraph({
  stages,
  available = true,
}: {
  stages: readonly Stage[];
  available?: boolean;
}) {
  const names = new Map(stages.map((stage) => [stage.id, stage.name]));
  return (
    <section aria-labelledby="workflow-stages" className={styles.panel}>
      <h2 id="workflow-stages">Workflow stages</h2>
      {!available ? (
        <p role="status">
          Workflow stage results unavailable because the pinned history is invalid.
        </p>
      ) : stages.length === 0 ? (
        <p>No workflow stages in this example.</p>
      ) : (
        <ol className={styles.stages}>
          {stages.map((stage) => (
            <li className={styles.stage} key={stage.id}>
              <h3>
                {stage.name} <span className={styles.id}>({stage.id})</span>
              </h3>
              <p>
                Status:{' '}
                <strong>
                  {stage.status
                    ? stage.status.charAt(0).toUpperCase() + stage.status.slice(1)
                    : 'No result'}
                </strong>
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

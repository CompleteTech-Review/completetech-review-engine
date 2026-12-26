import styles from './agent-stages.module.css';

export type AgentStatus =
  | 'pending'
  | 'queued'
  | 'running'
  | 'verifying'
  | 'awaiting_developer'
  | 'completed'
  | 'skipped'
  | 'failed'
  | 'blocked';

const statusLabels: Record<AgentStatus, string> = {
  pending: 'Pending',
  queued: 'Queued',
  running: 'Running',
  verifying: 'Verifying',
  awaiting_developer: 'Awaiting developer',
  completed: 'Completed',
  skipped: 'Skipped',
  failed: 'Failed',
  blocked: 'Blocked',
};

const severities = ['blocker', 'high', 'medium', 'low', 'info'] as const;
type Severity = (typeof severities)[number];

type ModelStep = {
  id: string;
  model: string;
  contextMode?: string | null;
  findingCount?: number | null;
  vote?: string | null;
  elapsedMs?: number | null;
  costUsd?: number | null;
};

export type AgentStagesData = {
  name: string;
  status: AgentStatus;
  findingCount?: number | null;
  unresolvedCount?: number | null;
  severityCounts?: Partial<Record<Severity, number | null>> | null;
  steps: readonly ModelStep[];
};

function valueOrUnavailable(value: string | number | null | undefined) {
  return value === null || value === undefined || value === '' ? 'Not available' : value;
}

/** Present supplied data only. The caller owns data access and updates. */
export function AgentStages({ agent }: { agent: AgentStagesData }) {
  return (
    <article className={styles.card}>
      <h2>{agent.name}</h2>
      <p role="status" aria-atomic="true" className={styles.status}>
        {agent.name}: {statusLabels[agent.status]}
      </p>
      <dl className={styles.metrics}>
        <div>
          <dt>Findings</dt>
          <dd>{valueOrUnavailable(agent.findingCount)}</dd>
        </div>
        <div>
          <dt>Unresolved</dt>
          <dd>{valueOrUnavailable(agent.unresolvedCount)}</dd>
        </div>
      </dl>
      <h3>Severity breakdown</h3>
      {agent.severityCounts === null || agent.severityCounts === undefined ? (
        <p>Severity counts not available.</p>
      ) : (
        <dl className={styles.metrics}>
          {severities.map((severity) => (
            <div key={severity}>
              <dt>{severity.charAt(0).toUpperCase() + severity.slice(1)}</dt>
              <dd>{valueOrUnavailable(agent.severityCounts?.[severity])}</dd>
            </div>
          ))}
        </dl>
      )}
      <h3>Model steps</h3>
      {agent.steps.length === 0 ? (
        <p>No model steps yet.</p>
      ) : (
        <ol className={styles.timeline}>
          {agent.steps.map((step) => (
            <li key={step.id}>
              <h4>{step.model}</h4>
              <dl className={styles.metrics}>
                <div>
                  <dt>Context mode</dt>
                  <dd>{valueOrUnavailable(step.contextMode)}</dd>
                </div>
                <div>
                  <dt>Findings</dt>
                  <dd>{valueOrUnavailable(step.findingCount)}</dd>
                </div>
                <div>
                  <dt>Vote</dt>
                  <dd>{valueOrUnavailable(step.vote)}</dd>
                </div>
                <div>
                  <dt>Elapsed</dt>
                  <dd>
                    {step.elapsedMs === null || step.elapsedMs === undefined
                      ? 'Not available'
                      : `${step.elapsedMs} ms`}
                  </dd>
                </div>
                <div>
                  <dt>Cost</dt>
                  <dd>
                    {step.costUsd === null || step.costUsd === undefined
                      ? 'Not available'
                      : new Intl.NumberFormat('en-US', {
                          style: 'currency',
                          currency: 'USD',
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 20,
                        }).format(step.costUsd)}
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}

import styles from './agent-stages.module.css';

export type CiAvailabilityState = 'available' | 'none' | 'unknown';

export type CiAvailabilityObservation = {
  /** Collection state for customer CI evidence at the reviewed head. */
  state: CiAvailabilityState;
};

export const CI_AVAILABILITY_LABELS: Record<CiAvailabilityState, string> = {
  available: 'Available',
  none: 'None in completed inventory',
  unknown: 'Unknown (incomplete collection)',
};

export const CI_AVAILABILITY_TEXT: Record<CiAvailabilityState, string> = {
  available:
    'Customer CI evidence is available for the reviewed head. Evidence availability does not establish test execution or finding reproduction.',
  none: 'No customer CI evidence exists in the completed inventory for the reviewed head. This review did not run customer tests.',
  unknown:
    'Customer CI evidence availability is unknown because collection is incomplete for the reviewed head. Do not treat this as absence.',
};

export function resolveCiAvailabilityState(
  observation: CiAvailabilityObservation | null | undefined,
): CiAvailabilityState {
  return observation?.state ?? 'unknown';
}

export type CiAvailabilitySummaryEntry = {
  /** Supply a stable ID when multiple cards share a display name. */
  id?: string | undefined;
  name: string;
  ciAvailability?: CiAvailabilityObservation | null | undefined;
};

/** Present one agent card's customer CI evidence availability using fixed text. */
export function CiAvailabilityNotice({
  observation,
}: {
  observation?: CiAvailabilityObservation | null | undefined;
}) {
  const state = resolveCiAvailabilityState(observation);
  return (
    <div>
      <h3>Customer CI evidence</h3>
      <p>
        <strong>{CI_AVAILABILITY_LABELS[state]}</strong> — {CI_AVAILABILITY_TEXT[state]}
      </p>
    </div>
  );
}

/** Present per-agent customer CI evidence availability inside the review summary. */
export function CiAvailabilitySummary({
  agents,
}: {
  agents: readonly CiAvailabilitySummaryEntry[];
}) {
  if (agents.length === 0) return null;

  return (
    <section aria-labelledby="customer-ci-availability">
      <h2 id="customer-ci-availability">Customer CI evidence</h2>
      <dl className={styles.metrics}>
        {agents.map((agent) => {
          const state = resolveCiAvailabilityState(agent.ciAvailability);
          const key = agent.id ?? agent.name;
          const label = agent.id ? `${agent.name} (${agent.id})` : agent.name;
          return (
            <div key={key}>
              <dt>{label}</dt>
              <dd>
                <strong>{CI_AVAILABILITY_LABELS[state]}</strong> — {CI_AVAILABILITY_TEXT[state]}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

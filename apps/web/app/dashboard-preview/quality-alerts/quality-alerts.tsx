// This fixture shape mirrors the evaluation package's FeedbackPrecisionSeriesPoint and
// AcceptanceDropCandidate. The preview consumes supplied examples, not the detector.
type Observation = {
  readonly agentId: string;
  readonly asOf: string;
  readonly preset: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly modelRevision: string | null;
  readonly findings: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly undetermined: number;
  readonly precision: number | null;
};

type Candidate = {
  readonly previous: Observation;
  readonly current: Observation;
  readonly drop: number;
  readonly findingIds: readonly string[];
};

type PreviewData = {
  readonly alerts: readonly Candidate[];
  readonly incomplete: readonly Observation[];
};

const security = {
  agentId: 'security',
  preset: 'default',
  provider: 'example-provider',
  model: 'example-model',
  modelRevision: 'v1',
};
const quality = {
  agentId: 'quality',
  preset: 'thorough',
  provider: 'example-provider',
  model: 'example-model',
  modelRevision: 'v2',
};

export const qualityAlertsFixture: PreviewData = {
  alerts: [
    {
      previous: {
        ...security,
        asOf: '2026-01-01T00:00:00Z',
        findings: 12,
        accepted: 8,
        rejected: 2,
        undetermined: 2,
        precision: 0.8,
      },
      current: {
        ...security,
        asOf: '2026-02-01T00:00:00Z',
        findings: 12,
        accepted: 5,
        rejected: 5,
        undetermined: 2,
        precision: 0.5,
      },
      drop: 0.3,
      findingIds: ['example-1'],
    },
    {
      previous: {
        ...quality,
        asOf: '2026-01-01T00:00:00Z',
        findings: 10,
        accepted: 9,
        rejected: 1,
        undetermined: 0,
        precision: 0.9,
      },
      current: {
        ...quality,
        asOf: '2026-02-01T00:00:00Z',
        findings: 10,
        accepted: 7,
        rejected: 3,
        undetermined: 0,
        precision: 0.7,
      },
      drop: 0.2,
      findingIds: ['example-2'],
    },
  ],
  incomplete: [
    {
      agentId: 'performance',
      asOf: '2026-02-01T00:00:00Z',
      preset: null,
      provider: null,
      model: null,
      modelRevision: null,
      findings: 3,
      accepted: 0,
      rejected: 0,
      undetermined: 3,
      precision: null,
    },
  ],
};

function fragment(agentId: string) {
  return `agent-${encodeURIComponent(agentId)}`;
}

function ObservationDetails({ label, point }: { label: string; point: Observation }) {
  return (
    <div>
      <h4>{label}</h4>
      <p>
        As of <time dateTime={point.asOf}>{point.asOf}</time>
      </p>
      <p>
        Precision:{' '}
        {point.precision === null ? 'Unavailable' : `${(point.precision * 100).toFixed(1)}%`}
      </p>
      <p>
        {point.findings} findings: {point.accepted} accepted, {point.rejected} rejected,{' '}
        {point.undetermined} undetermined
      </p>
      <p>
        Preset: {point.preset ?? 'Unavailable'}; Provider: {point.provider ?? 'Unavailable'}; Model:{' '}
        {point.model ?? 'Unavailable'}; Revision: {point.modelRevision ?? 'Unavailable'}
      </p>
    </div>
  );
}

export function QualityAlerts({ data = qualityAlertsFixture }: { data?: PreviewData }) {
  const agents = [...new Set(data.alerts.map((alert) => alert.current.agentId))];
  return (
    <>
      <section aria-labelledby="alerts-heading">
        <h2 id="alerts-heading">Acceptance-drop alerts</h2>
        <p>
          Examples compare snapshots as of the times shown; precision is accepted decisions divided
          by accepted and rejected decisions.
        </p>
        {data.alerts.length === 0 ? (
          <p>No example alerts.</p>
        ) : (
          <ul>
            {data.alerts.map((alert, index) => (
              <li key={`${alert.current.agentId}-${index}`}>
                <h3>
                  <a href={`#${fragment(alert.current.agentId)}`}>
                    {alert.current.agentId} agent details
                  </a>
                </h3>
                <p>Drop: {(alert.drop * 100).toFixed(1)} percentage points</p>
                <ObservationDetails label="Prior snapshot" point={alert.previous} />
                <ObservationDetails label="Current snapshot" point={alert.current} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="agents-heading">
        <h2 id="agents-heading">Affected agents</h2>
        {agents.length === 0 ? (
          <p>No affected agents in these examples.</p>
        ) : (
          agents.map((agent) => (
            <section key={agent} id={fragment(agent)}>
              <h3>{agent} agent</h3>
              {data.alerts
                .filter((alert) => alert.current.agentId === agent)
                .map((alert, index) => (
                  <div key={index}>
                    <p>
                      Preset: {alert.current.preset ?? 'Unavailable'}; Model:{' '}
                      {alert.current.model ?? 'Unavailable'}; Drop: {(alert.drop * 100).toFixed(1)}{' '}
                      percentage points
                    </p>
                    <p>
                      Example finding IDs:{' '}
                      {alert.findingIds.length ? alert.findingIds.join(', ') : 'None supplied'}
                    </p>
                  </div>
                ))}
            </section>
          ))
        )}
      </section>
      <section aria-labelledby="incomplete-heading">
        <h2 id="incomplete-heading">Incomplete observations</h2>
        <p>These observations cannot establish an acceptance drop on their own.</p>
        {data.incomplete.length === 0 ? (
          <p>No incomplete examples.</p>
        ) : (
          data.incomplete.map((point, index) => (
            <section key={`${point.agentId}-${index}`}>
              <h3>Incomplete observation: {point.agentId}</h3>
              <ObservationDetails label="Available snapshot" point={point} />
            </section>
          ))
        )}
      </section>
    </>
  );
}

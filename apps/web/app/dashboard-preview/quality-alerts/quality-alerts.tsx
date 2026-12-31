// This fixture shape mirrors the evaluation package's FeedbackPrecisionSeriesPoint and
// AcceptanceDropCandidate. The preview consumes supplied examples, not the detector.
import {
  agentObservationId,
  seriesObservations,
  uniqueSeriesObservation,
  type SeriesObservation,
} from '../quality/series-reference';

export type Observation = SeriesObservation;

export type Candidate = {
  readonly previous: Observation;
  readonly current: Observation;
  readonly drop: number;
  readonly findingIds: readonly string[];
};

export type FindingDetail = {
  readonly findingId: string;
  readonly agentId: string;
  readonly asOf: string;
  readonly preset: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly modelRevision: string | null;
  readonly title: string;
  readonly outcome: 'accepted' | 'rejected' | 'undetermined';
  readonly summary: string;
};

export type PreviewData = {
  readonly alerts: readonly Candidate[];
  readonly incomplete: readonly Observation[];
  readonly findings?: readonly FindingDetail[];
};

const security = seriesObservations.find(
  (point) =>
    point.agentId === 'security' &&
    point.model === 'example-model' &&
    point.asOf.endsWith('02-01T00:00:00Z'),
)!;
const securityPlus = seriesObservations.find(
  (point) => point.agentId === 'security' && point.model === 'example-model-plus',
)!;
const quality = seriesObservations.find(
  (point) => point.agentId === 'quality' && point.asOf.endsWith('02-01T00:00:00Z'),
)!;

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
        ...securityPlus,
        asOf: '2026-01-01T00:00:00Z',
        findings: 10,
        accepted: 8,
        rejected: 1,
        undetermined: 1,
        precision: 8 / 9,
      },
      current: securityPlus,
      drop: 8 / 9 - securityPlus.precision!,
      findingIds: [],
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
  findings: [
    {
      ...security,
      asOf: '2026-02-01T00:00:00Z',
      findingId: 'example-1',
      title: 'Fictional missing boundary check',
      outcome: 'rejected',
      summary: 'Synthetic example record for the security default series snapshot.',
    },
    {
      ...quality,
      asOf: '2026-02-01T00:00:00Z',
      findingId: 'example-2',
      title: 'Fictional unused fallback branch',
      outcome: 'rejected',
      summary: 'Synthetic example record for the quality thorough series snapshot.',
    },
  ],
};

type SeriesKeyFields = {
  readonly agentId: string;
  readonly preset: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly modelRevision: string | null;
  readonly asOf: string;
};

type ResolvedFinding = {
  readonly key: string;
  readonly id: string;
  readonly detail: FindingDetail;
};

function hasCompleteSeries(record: SeriesKeyFields): boolean {
  return (
    record.preset !== null &&
    record.provider !== null &&
    record.model !== null &&
    record.modelRevision !== null
  );
}

function findingKey(record: SeriesKeyFields, findingId: string): string {
  return JSON.stringify([
    record.agentId,
    record.preset,
    record.provider,
    record.model,
    record.modelRevision,
    record.asOf,
    findingId,
  ]);
}

function safeSegment(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'item';
}

function fnv1aHex(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function allocateId(base: string, usedIds: Set<string>): string {
  let candidate = base;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

function fragment(agentId: string) {
  return `agent-${encodeURIComponent(agentId)}`;
}

function resolveFindings(
  alerts: readonly Candidate[],
  findings: readonly FindingDetail[],
  agents: readonly string[],
) {
  const candidatesByKey = new Map<string, FindingDetail[]>();
  for (const detail of findings) {
    if (!hasCompleteSeries(detail)) {
      continue;
    }
    const key = findingKey(detail, detail.findingId);
    const list = candidatesByKey.get(key) ?? [];
    list.push(detail);
    candidatesByKey.set(key, list);
  }

  const usedIds = new Set<string>([
    'alerts-heading',
    'agents-heading',
    'findings-heading',
    'incomplete-heading',
    ...agents.map((agent) => fragment(agent)),
  ]);
  const resolvedByKey = new Map<string, ResolvedFinding>();
  const resolvedList: ResolvedFinding[] = [];

  for (const alert of alerts) {
    if (!hasCompleteSeries(alert.current)) {
      continue;
    }
    for (const findingId of alert.findingIds) {
      const key = findingKey(alert.current, findingId);
      if (resolvedByKey.has(key)) {
        continue;
      }
      const matches = candidatesByKey.get(key);
      if (!matches || matches.length !== 1) {
        continue;
      }
      const detail = matches[0]!;
      const base = `finding-${safeSegment(detail.agentId)}-${safeSegment(detail.findingId)}-${fnv1aHex(key)}`;
      const id = allocateId(base, usedIds);
      const entry = { key, id, detail };
      resolvedByKey.set(key, entry);
      resolvedList.push(entry);
    }
  }

  return { resolvedByKey, resolvedList };
}

function FindingLinks({
  observation,
  findingIds,
  resolvedByKey,
}: {
  observation: Observation;
  findingIds: readonly string[];
  resolvedByKey: ReadonlyMap<string, ResolvedFinding>;
}) {
  if (findingIds.length === 0) {
    return <>None supplied</>;
  }
  const complete = hasCompleteSeries(observation);
  return (
    <>
      {findingIds.map((findingId, index) => {
        const entry = complete ? resolvedByKey.get(findingKey(observation, findingId)) : undefined;
        return (
          <span key={`${findingId}-${index}`}>
            {index > 0 ? ', ' : null}
            {entry ? (
              <a href={`#${entry.id}`}>Finding {findingId}</a>
            ) : (
              `${findingId} (details unavailable)`
            )}
          </span>
        );
      })}
    </>
  );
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

function TrendLink({
  observation,
  series,
}: {
  observation: Observation;
  series: readonly Observation[];
}) {
  const match = uniqueSeriesObservation(series, observation);
  if (!match) return null;
  return (
    <p>
      Per-agent trend:{' '}
      <a href={`/dashboard-preview/quality#${agentObservationId(match)}`}>
        View {match.agentId} {match.preset} {match.provider} {match.model} revision{' '}
        {match.modelRevision} observation from {match.asOf}
      </a>
    </p>
  );
}

export function QualityAlerts({
  data = qualityAlertsFixture,
  series = seriesObservations,
}: {
  data?: PreviewData;
  series?: readonly Observation[];
}) {
  const agents = [...new Set(data.alerts.map((alert) => alert.current.agentId))];
  const { resolvedByKey, resolvedList } = resolveFindings(data.alerts, data.findings ?? [], agents);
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
                <p>
                  Affected findings:{' '}
                  <FindingLinks
                    observation={alert.current}
                    findingIds={alert.findingIds}
                    resolvedByKey={resolvedByKey}
                  />
                </p>
                <ObservationDetails label="Prior snapshot" point={alert.previous} />
                <ObservationDetails label="Current snapshot" point={alert.current} />
                <TrendLink observation={alert.current} series={series} />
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
                      {alert.current.model ?? 'Unavailable'}; Revision:{' '}
                      {alert.current.modelRevision ?? 'Unavailable'}; Drop:{' '}
                      {(alert.drop * 100).toFixed(1)} percentage points
                    </p>
                    <p>
                      Example finding IDs:{' '}
                      <FindingLinks
                        observation={alert.current}
                        findingIds={alert.findingIds}
                        resolvedByKey={resolvedByKey}
                      />
                    </p>
                  </div>
                ))}
            </section>
          ))
        )}
      </section>
      <section aria-labelledby="findings-heading">
        <h2 id="findings-heading">Example finding details</h2>
        {resolvedList.length === 0 ? (
          <p>No matched finding details in these examples.</p>
        ) : (
          resolvedList.map(({ id, detail }) => (
            <article key={id} id={id} aria-labelledby={`${id}-heading`}>
              <h3 id={`${id}-heading`}>
                Finding {detail.findingId}: {detail.title}
              </h3>
              <p>
                Agent: {detail.agentId}; Outcome: {detail.outcome}; As of{' '}
                <time dateTime={detail.asOf}>{detail.asOf}</time>
              </p>
              <p>
                Preset: {detail.preset ?? 'Unavailable'}; Provider:{' '}
                {detail.provider ?? 'Unavailable'}; Model: {detail.model ?? 'Unavailable'};
                Revision: {detail.modelRevision ?? 'Unavailable'}
              </p>
              <p>{detail.summary}</p>
            </article>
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

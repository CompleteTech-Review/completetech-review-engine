import { agentObservationId, seriesObservations } from './series-reference';

type FeedbackPrecisionSeriesPoint = {
  asOf: string;
  agentId: string;
  preset: string | null;
  provider: string | null;
  model: string | null;
  modelRevision: string | null;
  findings: number;
  accepted: number;
  rejected: number;
  undetermined: number;
  precision: number | null;
};

// Local fictional examples matching the evaluation scorer's series point shape.
const examplePoints: FeedbackPrecisionSeriesPoint[] = [
  {
    asOf: '2026-03-01T00:00:00Z',
    agentId: 'security-reviewer',
    preset: 'Standard',
    provider: 'Northstar',
    model: 'Atlas',
    modelRevision: '2',
    findings: 3,
    accepted: 2,
    rejected: 1,
    undetermined: 0,
    precision: 2 / 3,
  },
  {
    asOf: '2026-01-01T00:00:00Z',
    agentId: 'quality-reviewer',
    preset: 'Standard',
    provider: 'Northstar',
    model: 'Atlas',
    modelRevision: '1',
    findings: 4,
    accepted: 2,
    rejected: 1,
    undetermined: 1,
    precision: 2 / 3,
  },
  {
    asOf: '2026-02-01T00:00:00Z',
    agentId: 'security-reviewer',
    preset: 'Standard',
    provider: 'Northstar',
    model: 'Atlas',
    modelRevision: '1',
    findings: 2,
    accepted: 0,
    rejected: 0,
    undetermined: 2,
    precision: null,
  },
  {
    asOf: '2026-02-01T00:00:00Z',
    agentId: 'quality-reviewer',
    preset: 'Standard',
    provider: 'Northstar',
    model: 'Atlas',
    modelRevision: '1',
    findings: 5,
    accepted: 3,
    rejected: 1,
    undetermined: 1,
    precision: 3 / 4,
  },
  {
    asOf: '2026-01-15T00:00:00Z',
    agentId: 'security-reviewer',
    preset: null,
    provider: null,
    model: 'Atlas',
    modelRevision: null,
    findings: 1,
    accepted: 0,
    rejected: 0,
    undetermined: 1,
    precision: null,
  },
];

const dimension = (value: string | null) => value ?? 'Unavailable';
const precision = (value: number | null) =>
  value === null ? 'Unavailable' : `${(value * 100).toFixed(1)}%`;

const RFC3339_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

function parseTimestamp(value: string): { seconds: number; fraction: string } {
  const match = RFC3339_TIMESTAMP.exec(value);
  const seconds = match === null ? Number.NaN : Date.parse(`${match[1]}${match[3]}`);
  if (!Number.isFinite(seconds)) {
    throw new Error(`Invalid RFC 3339 timestamp: ${value}`);
  }
  return {
    seconds,
    fraction: (match![2] ?? '').replace(/0+$/, ''),
  };
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareAsOf(left: string, right: string): number {
  const leftInstant = parseTimestamp(left);
  const rightInstant = parseTimestamp(right);
  return (
    leftInstant.seconds - rightInstant.seconds ||
    compareCodeUnits(leftInstant.fraction, rightInstant.fraction)
  );
}

function groupKey(point: FeedbackPrecisionSeriesPoint) {
  return JSON.stringify([
    point.agentId,
    point.preset,
    point.provider,
    point.model,
    point.modelRevision,
  ]);
}

export function AgentSeries({
  points = [...examplePoints, ...seriesObservations],
}: {
  readonly points?: readonly FeedbackPrecisionSeriesPoint[];
}) {
  const groups = new Map<string, FeedbackPrecisionSeriesPoint[]>();
  for (const point of points) {
    const key = groupKey(point);
    groups.set(key, [...(groups.get(key) ?? []), point]);
  }

  const orderedGroups = [...groups.values()].sort((left, right) =>
    groupKey(left[0]!).localeCompare(groupKey(right[0]!)),
  );

  return (
    <section aria-labelledby="agent-series">
      <h2 id="agent-series">Per-agent precision series</h2>
      <p>Fictional scorer examples, grouped by agent, preset, provider, model, and revision.</p>
      {orderedGroups.map((observations) => {
        const first = observations[0]!;
        const label = [
          `Agent ${first.agentId}`,
          `Preset ${dimension(first.preset)}`,
          `Provider ${dimension(first.provider)}`,
          `Model ${dimension(first.model)}`,
          `Revision ${dimension(first.modelRevision)}`,
        ].join(', ');

        return (
          <table key={groupKey(first)}>
            <caption>{label}</caption>
            <thead>
              <tr>
                <th scope="col">Observation date</th>
                <th scope="col">Accepted</th>
                <th scope="col">Rejected</th>
                <th scope="col">Undetermined</th>
                <th scope="col">Precision</th>
              </tr>
            </thead>
            <tbody>
              {[...observations]
                .sort((left, right) => compareAsOf(left.asOf, right.asOf))
                .map((point) => (
                  <tr key={point.asOf} id={agentObservationId(point)}>
                    <th scope="row">
                      <time dateTime={point.asOf}>{point.asOf}</time>
                    </th>
                    <td>{point.accepted}</td>
                    <td>{point.rejected}</td>
                    <td>{point.undetermined}</td>
                    <td>{precision(point.precision)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        );
      })}
    </section>
  );
}

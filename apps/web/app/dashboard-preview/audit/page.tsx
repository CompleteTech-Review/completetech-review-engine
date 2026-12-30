import Link from 'next/link';

type Query = Record<string, string | string[] | undefined>;

type DeliveryReference = {
  appId: string;
  deliveryId: string;
  redeliveryId?: string;
};

type Event = {
  id: string;
  actor: string;
  action: string;
  repository: string;
  time: string;
  delivery?: DeliveryReference;
  runId?: string;
  payload?: string;
  actorSecret?: string;
  exceptionText?: string;
};

type DeliveryDetail = DeliveryReference & {
  status: string;
  repository: string;
};

type RunDetail = {
  runId: string;
  status: string;
  repository: string;
};

// Fictional allowlisted summaries only. Never add payload, credential, actor-secret, or exception text.
const events: Event[] = [
  {
    id: 'event-example-1',
    actor: 'alex',
    action: 'delivery.failed',
    repository: 'orchard',
    time: '2026-01-02T10:00:00.000Z',
    delivery: { appId: 'app-orchard', deliveryId: 'delivery-example-101' },
    runId: 'run-example-201',
    payload: 'RAW_PAYLOAD_SENTINEL',
    actorSecret: 'RAW_ACTOR_SECRET_SENTINEL',
    exceptionText: 'RAW_EXCEPTION_SENTINEL',
  },
  {
    id: 'event-example-2',
    actor: 'sam',
    action: 'delivery.redelivered',
    repository: 'harbor',
    time: '2026-01-02T11:00:00.000Z',
    delivery: {
      appId: 'app-harbor',
      deliveryId: 'delivery-example-101',
      redeliveryId: 'redelivery-example-1',
    },
  },
  {
    id: 'event-example-3',
    actor: 'alex',
    action: 'delivery.failed',
    repository: 'harbor',
    time: '2026-01-02T12:00:00.000Z',
    delivery: { appId: 'app-harbor', deliveryId: 'delivery-example-101' },
  },
  {
    id: 'event-example-4',
    actor: 'sam',
    action: 'review.failed',
    repository: 'orchard',
    time: '2026-01-02T13:00:00.000Z',
    runId: 'run-example-203',
  },
  {
    id: 'event-example-5',
    actor: 'alex',
    action: 'secret.access.attempted',
    repository: 'orchard',
    time: '2026-01-02T14:00:00.000Z',
  },
];

const deliveries: DeliveryDetail[] = [
  {
    appId: 'app-orchard',
    deliveryId: 'delivery-example-101',
    status: 'Delivery failed',
    repository: 'orchard',
  },
  {
    appId: 'app-harbor',
    deliveryId: 'delivery-example-101',
    status: 'Delivery accepted',
    repository: 'harbor',
  },
  {
    appId: 'app-harbor',
    deliveryId: 'delivery-example-101',
    redeliveryId: 'redelivery-example-1',
    status: 'Redelivery accepted',
    repository: 'harbor',
  },
];

const runs: RunDetail[] = [
  { runId: 'run-example-201', status: 'Review blocked', repository: 'orchard' },
  { runId: 'run-example-203', status: 'Review failed', repository: 'orchard' },
];

const choices = {
  actor: [...new Set(events.map((event) => event.actor))],
  action: [...new Set(events.map((event) => event.action))],
  repository: [...new Set(events.map((event) => event.repository))],
} as const;

function timestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function deliveryKey(ref: DeliveryReference): string {
  return `delivery-${ref.appId}-${ref.deliveryId}-${ref.redeliveryId ?? 'original'}`;
}

export default async function AuditPage({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams;
  const keys = ['actor', 'action', 'repository', 'from', 'to'] as const;
  const invalid =
    keys.some((key) => Array.isArray(query[key])) ||
    (Object.keys(choices) as (keyof typeof choices)[]).some((key) => {
      const value = query[key];
      return (
        typeof value === 'string' &&
        value !== '' &&
        !(choices[key] as readonly string[]).includes(value)
      );
    }) ||
    ['from', 'to'].some(
      (key) => typeof query[key] === 'string' && query[key] !== '' && !timestamp(query[key]),
    ) ||
    (typeof query.from === 'string' &&
      typeof query.to === 'string' &&
      query.from !== '' &&
      query.to !== '' &&
      query.from >= query.to);
  const matches = invalid
    ? []
    : events.filter(
        (event) =>
          (!query.actor || event.actor === query.actor) &&
          (!query.action || event.action === query.action) &&
          (!query.repository || event.repository === query.repository) &&
          (!query.from || event.time >= query.from) &&
          (!query.to || event.time < query.to),
      );
  const selected = (key: string) => (typeof query[key] === 'string' ? query[key] : '');
  const matchedDeliveryKeys = new Set(
    matches.flatMap((event) => (event.delivery ? [deliveryKey(event.delivery)] : [])),
  );
  const matchedRunIds = new Set(matches.flatMap((event) => (event.runId ? [event.runId] : [])));
  const matchedDeliveries = deliveries.filter((delivery) =>
    matchedDeliveryKeys.has(deliveryKey(delivery)),
  );
  const matchedRuns = runs.filter((run) => matchedRunIds.has(run.runId));

  return (
    <main className="shell">
      <h1>Audit and diagnostics preview</h1>
      <p>
        Example data only. This read-only preview does not represent your access or connect to live
        systems.
      </p>
      <section aria-labelledby="filters-heading">
        <h2 id="filters-heading">Filter example events</h2>
        <form method="get">
          {(Object.keys(choices) as (keyof typeof choices)[]).map((key) => (
            <p key={key}>
              <label htmlFor={key}>{key[0]!.toUpperCase() + key.slice(1)} </label>
              <select id={key} name={key} defaultValue={selected(key)}>
                <option value="">All</option>
                {choices[key].map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </select>
            </p>
          ))}
          <p>
            Use UTC timestamps in the form YYYY-MM-DDTHH:mm:ss.sssZ. Start is inclusive; end is
            exclusive.
          </p>
          <p>
            <label htmlFor="from">From </label>
            <input id="from" name="from" defaultValue={selected('from')} />
          </p>
          <p>
            <label htmlFor="to">To </label>
            <input id="to" name="to" defaultValue={selected('to')} />
          </p>
          <button type="submit">Apply filters</button>
        </form>
      </section>
      <section aria-labelledby="events-heading">
        <h2 id="events-heading">Example audit events</h2>
        {invalid ? (
          <p>
            Invalid filters. Select a single known value for each filter and a valid time window.
          </p>
        ) : matches.length === 0 ? (
          <p>No example events match these filters.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th scope="col">Time (UTC)</th>
                <th scope="col">Actor</th>
                <th scope="col">Action</th>
                <th scope="col">Repository</th>
                <th scope="col">Delivery</th>
                <th scope="col">Run</th>
              </tr>
            </thead>
            <tbody>
              {matches.map((event) => {
                const delivery = event.delivery
                  ? deliveries.find((item) => deliveryKey(item) === deliveryKey(event.delivery!))
                  : undefined;
                const run = event.runId
                  ? runs.find((item) => item.runId === event.runId)
                  : undefined;
                return (
                  <tr key={event.id}>
                    <td>
                      <time dateTime={event.time}>{event.time}</time>
                    </td>
                    <td>{event.actor}</td>
                    <td>{event.action}</td>
                    <td>{event.repository}</td>
                    <td>
                      {delivery && event.delivery ? (
                        <a href={`#${deliveryKey(event.delivery)}`}>
                          {event.delivery.deliveryId} ({event.delivery.appId}
                          {event.delivery.redeliveryId ? ', redelivery' : ''})
                        </a>
                      ) : (
                        'Unavailable'
                      )}
                    </td>
                    <td>{run ? <a href={`#run-${run.runId}`}>{run.runId}</a> : 'Unavailable'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      {matches.length > 0 && (matchedDeliveries.length > 0 || matchedRuns.length > 0) && (
        <section aria-labelledby="diagnostics-heading">
          <h2 id="diagnostics-heading">Example diagnostics</h2>
          {matchedDeliveries.map((delivery) => (
            <section key={deliveryKey(delivery)} id={deliveryKey(delivery)}>
              <h3>
                {delivery.redeliveryId ? 'Redelivery' : 'Delivery'} {delivery.deliveryId} (
                {delivery.appId})
              </h3>
              <p>{delivery.status}</p>
              <p>Repository: {delivery.repository}</p>
            </section>
          ))}
          {matchedRuns.map((run) => (
            <section key={run.runId} id={`run-${run.runId}`}>
              <h3>Run {run.runId}</h3>
              <p>{run.status}</p>
              <p>Repository: {run.repository}</p>
            </section>
          ))}
        </section>
      )}
      <p>
        <Link href="/dashboard-preview">Return to dashboard preview</Link>
      </p>
    </main>
  );
}

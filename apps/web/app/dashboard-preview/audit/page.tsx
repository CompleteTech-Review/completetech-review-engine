import Link from 'next/link';

type Query = Record<string, string | string[] | undefined>;

// These fixtures are deliberately self-contained; only the fields rendered below are displayed.
const events = [
  {
    id: 'event-example-1',
    actor: 'alex',
    action: 'delivery.failed',
    repository: 'orchard',
    time: '2026-01-02T10:00:00.000Z',
    delivery: 'delivery-example-101',
    run: 'run-example-201',
    deliveryStatus: 'Delivery failed',
    runStatus: 'Review blocked',
    details: 'RAW_DETAILS_SENTINEL',
    payload: 'RAW_PAYLOAD_SENTINEL',
  },
  {
    id: 'event-example-2',
    actor: 'sam',
    action: 'review.completed',
    repository: 'harbor',
    time: '2026-01-02T11:00:00.000Z',
    delivery: 'delivery-example-102',
    run: 'run-example-202',
    deliveryStatus: 'Delivery accepted',
    runStatus: 'Review completed',
    details: 'RAW_DETAILS_SENTINEL',
    payload: 'RAW_PAYLOAD_SENTINEL',
  },
] as const;

const choices = {
  actor: ['alex', 'sam'],
  action: ['delivery.failed', 'review.completed'],
  repository: ['orchard', 'harbor'],
} as const;

function timestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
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
              {matches.map((event) => (
                <tr key={event.id}>
                  <td>
                    <time dateTime={event.time}>{event.time}</time>
                  </td>
                  <td>{event.actor}</td>
                  <td>{event.action}</td>
                  <td>{event.repository}</td>
                  <td>
                    <a href={`#${event.delivery}`}>{event.delivery}</a>
                  </td>
                  <td>
                    <a href={`#${event.run}`}>{event.run}</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {matches.length > 0 && (
        <section aria-labelledby="diagnostics-heading">
          <h2 id="diagnostics-heading">Example diagnostics</h2>
          {matches.map((event) => (
            <div key={event.id}>
              <section id={event.delivery}>
                <h3>Delivery {event.delivery}</h3>
                <p>{event.deliveryStatus}</p>
                <p>Repository: {event.repository}</p>
              </section>
              <section id={event.run}>
                <h3>Run {event.run}</h3>
                <p>{event.runStatus}</p>
                <p>Repository: {event.repository}</p>
              </section>
            </div>
          ))}
        </section>
      )}
      <p>
        <Link href="/dashboard-preview">Return to dashboard preview</Link>
      </p>
    </main>
  );
}

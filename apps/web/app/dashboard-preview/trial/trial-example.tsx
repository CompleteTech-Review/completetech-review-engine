export type TrialData = {
  name: string;
  start: string;
  end: string;
  now: string;
  status: 'active' | 'cancelled' | 'converted';
};

const day = 24 * 60 * 60 * 1000;

function utcInstant(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : null;
}

/** Renders a supplied fictional snapshot; does not infer or change an account state. */
export function TrialExample({ data }: { data: TrialData }) {
  const start = utcInstant(data.start);
  const end = utcInstant(data.end);
  const now = utcInstant(data.now);
  if (start === null || end === null || now === null || end - start !== 14 * day || now < start) {
    return (
      <section>
        <h2>{data.name}</h2>
        <p>Trial dates unavailable.</p>
      </section>
    );
  }

  const state = data.status === 'active' && now >= end ? 'expired' : data.status;
  const days = Math.ceil((end - now) / day);
  return (
    <section>
      <h2>{data.name}</h2>
      <p>
        Status: <strong>{state.charAt(0).toUpperCase() + state.slice(1)}</strong>
      </p>
      <p>
        Trial expires:{' '}
        <time dateTime={data.end}>
          {data.end.slice(0, 10)} {data.end.slice(11, 16)} UTC
        </time>
      </p>
      {state === 'active' && (
        <>
          <p>
            {days} {days === 1 ? 'day' : 'days'} remaining
          </p>
          <p>
            Conversion warning: this example trial may convert to a paid subscription when it ends.
          </p>
        </>
      )}
    </section>
  );
}

import styles from './preview.module.css';

type Mode = 'disabled' | 'stripe' | 'marketplace' | 'invoice';
type Example = {
  mode: Mode;
  plan: string;
  capacity: number;
  used: number | null;
  reserved: number | null;
  change: string;
  ledger: { date: string; description: string; units: string }[];
};

const destinations: Record<Mode, { label: string; guidance: string }> = {
  disabled: { label: 'Billing disabled', guidance: 'No billing management destination' },
  stripe: { label: 'Hosted checkout', guidance: 'Hosted billing portal (example destination)' },
  marketplace: {
    label: 'GitHub Marketplace',
    guidance: 'GitHub Marketplace subscription settings (example destination)',
  },
  invoice: {
    label: 'Enterprise invoice',
    guidance: 'Contact the enterprise billing team (example destination)',
  },
};

export const examples: Example[] = [
  {
    mode: 'disabled',
    plan: 'Example team',
    capacity: 100,
    used: 35,
    reserved: 15,
    change: 'No scheduled changes',
    ledger: [
      { date: '2027-01-15', description: 'Review usage', units: '−35' },
      { date: '2027-01-01', description: 'Example allocation', units: '+100' },
    ],
  },
  {
    mode: 'stripe',
    plan: 'Example team',
    capacity: 100,
    used: 80,
    reserved: 20,
    change: 'Downgrade to Example starter on 2027-02-01',
    ledger: [{ date: '2027-01-15', description: 'Review usage', units: '−80' }],
  },
  {
    mode: 'marketplace',
    plan: 'Example team',
    capacity: 100,
    used: null,
    reserved: null,
    change: 'No scheduled changes',
    ledger: [],
  },
  {
    mode: 'invoice',
    plan: 'Example team',
    capacity: 100,
    used: 20,
    reserved: 10,
    change: 'No scheduled changes',
    ledger: [{ date: '2027-01-15', description: 'Review usage', units: '−20' }],
  },
];

export function BillingExample({ example }: { example: Example }) {
  const destination = destinations[example.mode];
  const remaining =
    example.used === null || example.reserved === null
      ? null
      : Math.max(0, example.capacity - example.used - example.reserved);
  return (
    <section className={styles.example} aria-labelledby={`mode-${example.mode}`}>
      <h2 id={`mode-${example.mode}`}>{destination.label}</h2>
      <p>Management: {destination.guidance}. This is an inert example, not a link.</p>
      <h3>Current plan</h3>
      <p>{example.plan}</p>
      <h3>Current entitlements</h3>
      <p>{example.capacity} review units in the example period</p>
      <h3>Usage and capacity</h3>
      <dl>
        <dt>Used units</dt>
        <dd>{example.used === null ? 'Usage unavailable' : example.used}</dd>
        <dt>Reserved units</dt>
        <dd>{example.reserved === null ? 'Unavailable' : example.reserved}</dd>
        <dt>Remaining capacity</dt>
        <dd>
          {remaining === null ? 'Remaining capacity unavailable' : `${remaining} units remaining`}
        </dd>
      </dl>
      <h3>Scheduled changes</h3>
      <p>{example.change}</p>
      <h3>Usage ledger</h3>
      {example.ledger.length ? (
        <table>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Entry</th>
              <th scope="col">Units</th>
            </tr>
          </thead>
          <tbody>
            {example.ledger.map((entry) => (
              <tr key={`${entry.date}-${entry.description}`}>
                <td>
                  <time dateTime={entry.date}>{entry.date}</time>
                </td>
                <td>{entry.description}</td>
                <td>{entry.units}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>Ledger data unavailable.</p>
      )}
    </section>
  );
}

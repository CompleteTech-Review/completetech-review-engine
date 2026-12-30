import styles from './preview.module.css';

type Mode = 'disabled' | 'stripe' | 'marketplace' | 'invoice';
type MarketplaceState =
  | { kind: 'payment-missing'; transaction: 'purchase' | 'change' }
  | {
      kind: 'scheduled' | 'effective';
      currentAllowance: number;
      targetPlan: string;
      targetAllowance: number;
      effectiveAt: string;
    }
  | { kind: 'cancelled'; currentAllowance: number }
  | { kind: 'conflict' };

type Example = {
  id: string;
  mode: Mode;
  plan: string;
  capacity: number;
  used: number | null;
  reserved: number | null;
  change: string;
  ledger: { date: string; description: string; units: string }[];
  marketplaceState?: MarketplaceState;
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

const marketplaceBase = {
  mode: 'marketplace' as const,
  plan: 'Example team',
  capacity: 100,
  used: null,
  reserved: null,
  change: 'No scheduled changes',
  ledger: [],
};

function formatUtcDate(value: string): string {
  return `${value.slice(0, 10)} ${value.slice(11, 16)} UTC`;
}

export const examples: Example[] = [
  {
    id: 'disabled',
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
    id: 'stripe',
    mode: 'stripe',
    plan: 'Example team',
    capacity: 100,
    used: 80,
    reserved: 20,
    change: 'Downgrade to Example starter on 2027-02-01',
    ledger: [{ date: '2027-01-15', description: 'Review usage', units: '−80' }],
  },
  {
    id: 'marketplace',
    ...marketplaceBase,
  },
  {
    id: 'invoice',
    mode: 'invoice',
    plan: 'Example team',
    capacity: 100,
    used: 20,
    reserved: 10,
    change: 'No scheduled changes',
    ledger: [{ date: '2027-01-15', description: 'Review usage', units: '−20' }],
  },
  {
    id: 'marketplace-first-purchase-payment-missing',
    ...marketplaceBase,
    plan: 'No active subscription',
    marketplaceState: { kind: 'payment-missing', transaction: 'purchase' },
  },
  {
    id: 'marketplace-change-payment-missing',
    ...marketplaceBase,
    marketplaceState: { kind: 'payment-missing', transaction: 'change' },
  },
  {
    id: 'marketplace-downgrade-before',
    ...marketplaceBase,
    marketplaceState: {
      kind: 'scheduled',
      currentAllowance: 100,
      targetPlan: 'Example starter',
      targetAllowance: 50,
      effectiveAt: '2027-02-01T00:00:00Z',
    },
  },
  {
    id: 'marketplace-downgrade-at',
    ...marketplaceBase,
    plan: 'Example starter',
    capacity: 50,
    marketplaceState: {
      kind: 'effective',
      currentAllowance: 100,
      targetPlan: 'Example starter',
      targetAllowance: 50,
      effectiveAt: '2027-02-01T00:00:00Z',
    },
  },
  {
    id: 'marketplace-downgrade-cancelled',
    ...marketplaceBase,
    marketplaceState: { kind: 'cancelled', currentAllowance: 100 },
  },
  {
    id: 'marketplace-conflicting-snapshots',
    ...marketplaceBase,
    marketplaceState: { kind: 'conflict' },
  },
];

function MarketplaceGuidance({ state }: { state: MarketplaceState }) {
  switch (state.kind) {
    case 'payment-missing':
      return (
        <>
          <h3>
            {state.transaction === 'purchase'
              ? 'First Marketplace purchase'
              : 'Marketplace subscription change'}
          </h3>
          <p>Payment details are missing.</p>
          <p>
            Add payment details on GitHub to complete this{' '}
            {state.transaction === 'purchase' ? 'purchase' : 'plan change'}.
          </p>
        </>
      );
    case 'scheduled':
      return (
        <>
          <h3>Before scheduled downgrade</h3>
          <p>Current allowance: {state.currentAllowance} review units.</p>
          <p>
            Scheduled target: {state.targetPlan}, {state.targetAllowance} review units.
          </p>
          <p>
            Effective date:{' '}
            <time dateTime={state.effectiveAt}>{formatUtcDate(state.effectiveAt)}</time>
          </p>
          <p>The current allowance remains in effect until this date.</p>
        </>
      );
    case 'effective':
      return (
        <>
          <h3>At scheduled downgrade</h3>
          <p>Effective plan: {state.targetPlan}.</p>
          <p>Current allowance: {state.targetAllowance} review units.</p>
          <p>
            Effective date:{' '}
            <time dateTime={state.effectiveAt}>{formatUtcDate(state.effectiveAt)}</time>
          </p>
        </>
      );
    case 'cancelled':
      return (
        <>
          <h3>Cancelled scheduled downgrade</h3>
          <p>No scheduled changes</p>
          <p>Current allowance remains {state.currentAllowance} review units.</p>
        </>
      );
    case 'conflict':
      return (
        <>
          <h3>Marketplace snapshots conflict</h3>
          <p>Scheduled change information unavailable.</p>
        </>
      );
  }
}

export function BillingExample({ example }: { example: Example }) {
  const destination = destinations[example.mode];
  const scenarioName =
    example.marketplaceState?.kind === 'payment-missing'
      ? example.marketplaceState.transaction === 'purchase'
        ? 'first purchase payment missing'
        : 'subscription change payment missing'
      : example.marketplaceState?.kind === 'scheduled'
        ? 'before scheduled downgrade'
        : example.marketplaceState?.kind === 'effective'
          ? 'at scheduled downgrade'
          : example.marketplaceState?.kind === 'cancelled'
            ? 'cancelled scheduled downgrade'
            : example.marketplaceState?.kind === 'conflict'
              ? 'conflicting snapshots'
              : null;
  const remaining =
    example.used === null || example.reserved === null
      ? null
      : Math.max(0, example.capacity - example.used - example.reserved);
  return (
    <section className={styles.example} aria-labelledby={`mode-${example.id}`}>
      <h2 id={`mode-${example.id}`}>
        {destination.label}
        {scenarioName ? `: ${scenarioName}` : ''}
      </h2>
      <p>Management: {destination.guidance}. This is an inert example, not a link.</p>
      {example.marketplaceState && <MarketplaceGuidance state={example.marketplaceState} />}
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
      <p>
        {example.marketplaceState?.kind === 'cancelled' ? 'No scheduled changes' : example.change}
      </p>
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

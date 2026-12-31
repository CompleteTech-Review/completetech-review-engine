import { useId } from 'react';
import { exampleOverviewData, type OverviewData } from './overview-data';

function usd(micros: number): string {
  // Split the integer digits so even large totals retain the last microdollar.
  const digits = String(micros).padStart(7, '0');
  const fraction = digits.slice(-6);
  return `$${digits.slice(0, -6)}.${fraction.endsWith('0000') ? fraction.slice(0, 2) : fraction}`;
}

const healthLabels = { healthy: 'Healthy', degraded: 'Degraded', unhealthy: 'Unhealthy' };

export function OverviewPanels({ data }: { data: OverviewData }) {
  const id = useId();
  const { spend, providers, models } = data;
  return (
    <>
      <section aria-labelledby={`${id}-spend`}>
        <h3 id={`${id}-spend`}>Spend</h3>
        {spend === null ? (
          <p>Spend data is unavailable.</p>
        ) : (
          <>
            <dl>
              <dt>Committed</dt>
              <dd>{usd(spend.committedMicros)}</dd>
              <dt>Reserved</dt>
              <dd>{usd(spend.reservedMicros)}</dd>
              <dt>Actual</dt>
              <dd>{usd(spend.actualMicros)}</dd>
            </dl>
            <p>
              Committed is the requested cost admitted. Reserved is the amount still open. Actual is
              recorded usage. These values overlap and should not be added together.
            </p>
          </>
        )}
      </section>
      <section aria-labelledby={`${id}-providers`}>
        <h3 id={`${id}-providers`}>Provider health</h3>
        {providers.length === 0 ? (
          <p>No provider health observations.</p>
        ) : (
          <ul>
            {providers.map(({ provider, health }) => (
              <li key={provider}>
                {provider}: {health === null ? 'Not observed' : healthLabels[health]}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby={`${id}-models`}>
        <h3 id={`${id}-models`}>Model coverage</h3>
        {models.length === 0 ? (
          <p>No model coverage observations.</p>
        ) : (
          <ul>
            {models.map(({ provider, model, modelRevision, available }) => (
              <li key={JSON.stringify([provider, model, modelRevision])}>
                {provider} · {model} ({modelRevision}):{' '}
                {available === null ? 'Not observed' : available ? 'Available' : 'Unavailable'}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function ExampleOverviewPanels() {
  return (
    <section aria-labelledby="example-overview">
      <h2 id="example-overview">Organization overview</h2>
      <p>Fictional example · USD · example reporting period</p>
      <OverviewPanels data={exampleOverviewData()} />
    </section>
  );
}

export function UnavailableOverviewPanels() {
  return (
    <section aria-labelledby="overview-panels">
      <h2 id="overview-panels">Organization overview</h2>
      <h3>Spend</h3>
      <p>Spend data is unavailable.</p>
      <h3>Provider health and model coverage</h3>
      <p>Provider health and model coverage data is unavailable.</p>
    </section>
  );
}

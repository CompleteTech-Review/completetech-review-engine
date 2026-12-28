import { SEVERITY_RANK, type Severity } from '@ctr/core';
import Link from 'next/link';

export type ReviewOutcomesData = {
  findings: readonly { id: string; title: string; severity: Severity; blocking: boolean }[];
  reviewUnits: number;
  currency: string;
  estimatedMicros: number;
  actualMicros: number | null;
};

/** Fictional data for the review preview; no review or billing service is called. */
export const reviewOutcomesFixture: ReviewOutcomesData = {
  findings: [
    { id: 'example-1', title: 'Check an authorization boundary', severity: 'high', blocking: true },
    { id: 'example-2', title: 'Consider clearer naming', severity: 'low', blocking: false },
  ],
  reviewUnits: 42,
  currency: 'USD',
  estimatedMicros: 1250000,
  actualMicros: 980000,
};

function money(micros: number, currency: string) {
  if (!Number.isSafeInteger(micros) || micros < 0) {
    throw new RangeError('Monetary amounts must be nonnegative safe integer micros');
  }
  const amount = BigInt(micros);
  const whole = (amount / 1000000n).toLocaleString('en-US');
  const fraction = (amount % 1000000n).toString().padStart(6, '0');
  return `${currency} ${whole}.${fraction}`;
}

/** Displays already classified findings and supplied amounts, without billing or mutations. */
export function ReviewOutcomes({ data = reviewOutcomesFixture }: { data?: ReviewOutcomesData }) {
  const findings = data.findings
    .map((finding, index) => ({ finding, index }))
    .sort(
      (a, b) =>
        Number(b.finding.blocking) - Number(a.finding.blocking) ||
        SEVERITY_RANK[b.finding.severity] - SEVERITY_RANK[a.finding.severity] ||
        a.index - b.index,
    );

  return (
    <section aria-label="Review outcomes">
      <h2>Review outcomes</h2>
      <h3>Findings</h3>
      {findings.length === 0 ? (
        <p>No findings.</p>
      ) : (
        <ol>
          {findings.map(({ finding }) => (
            <li key={finding.id}>
              <strong>
                <Link href={`/dashboard-preview/finding?id=${encodeURIComponent(finding.id)}`}>
                  {finding.title}
                </Link>
              </strong>{' '}
              — {finding.severity} — {finding.blocking ? 'Blocking' : 'Nonblocking'}
            </li>
          ))}
        </ol>
      )}
      <h3>Review-unit quote</h3>
      <p>{data.reviewUnits} review units</p>
      <h3>Monetary cost</h3>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2rem' }}>
        <div>
          <h4>Estimated cost</h4>
          <p>{money(data.estimatedMicros, data.currency)}</p>
        </div>
        <div>
          <h4>Actual cost</h4>
          <p>
            {data.actualMicros === null ? 'Unavailable' : money(data.actualMicros, data.currency)}
          </p>
        </div>
      </div>
    </section>
  );
}

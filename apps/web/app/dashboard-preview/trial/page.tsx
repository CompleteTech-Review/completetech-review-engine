import Link from 'next/link';
import { TrialExample, type TrialData } from './trial-example';

const base = {
  start: '2026-01-01T00:00:00.000Z',
  end: '2026-01-15T00:00:00.000Z',
};

const examples: TrialData[] = [
  { ...base, name: 'Active example', now: '2026-01-12T12:00:00.000Z', status: 'active' },
  { ...base, name: 'Expired example', now: '2026-01-15T00:00:00.000Z', status: 'active' },
  { ...base, name: 'Cancelled example', now: '2026-01-12T12:00:00.000Z', status: 'cancelled' },
  { ...base, name: 'Converted example', now: '2026-01-15T00:00:00.000Z', status: 'converted' },
];

export default function TrialPage() {
  return (
    <main className="shell">
      <h1>Marketplace trial preview</h1>
      <p>
        Example data only. These fictional snapshots do not represent your account or connect to
        GitHub.
      </p>
      <p>Each example uses a fixed current time, so its countdown does not update.</p>
      {examples.map((example) => (
        <TrialExample key={example.name} data={example} />
      ))}
      <p>
        <Link href="/dashboard-preview">Return to dashboard preview</Link>
      </p>
    </main>
  );
}

import Link from 'next/link';
import { QualityAlerts } from './quality-alerts';

export default function QualityAlertsPage() {
  return (
    <main className="shell">
      <h1>Quality alerts preview</h1>
      <p>
        Example data only. These fictional alerts do not reflect real reviews or configured
        thresholds.
      </p>
      <QualityAlerts />
      <p>
        <Link href="/dashboard-preview">Return to dashboard preview</Link>
      </p>
    </main>
  );
}

import Link from 'next/link';
import { BillingExample, examples } from './examples';
import styles from './preview.module.css';

export default function BillingPage() {
  return (
    <main className={`shell ${styles.preview}`}>
      <h1>Billing and usage preview</h1>
      <p>
        Example data only. These fictional scenarios do not represent your account or billing
        status.
      </p>
      <p>
        All management destinations are illustrative and inactive. No payment or billing action is
        available.
      </p>
      {examples.map((example) => (
        <BillingExample key={example.mode} example={example} />
      ))}
      <p>
        <Link href="/dashboard-preview">Return to dashboard preview</Link>
      </p>
    </main>
  );
}

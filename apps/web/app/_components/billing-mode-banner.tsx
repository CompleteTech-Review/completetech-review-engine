import { parseBillingMode, type BillingMode } from '@ctr/config';
import { connection } from 'next/server';
import type { ReactElement } from 'react';
import 'server-only';

/**
 * Read the billing mode for the current request.
 *
 * `connection()` opts the route into dynamic rendering, so the value comes from
 * the server environment at run time. It must run and be awaited before the
 * environment is read: without it, `next build` prerenders the page and freezes
 * whatever BILLING_MODE the build machine had. Only the resolved mode leaves
 * this module; the raw environment is never sent to the client.
 */
export async function readBillingMode(): Promise<BillingMode> {
  await connection();
  return parseBillingMode(process.env['BILLING_MODE']);
}

/** Visible, labelled notice that the build runs with billing disabled. */
export function TestModeBanner(): ReactElement {
  return (
    <aside className="test-mode-banner" aria-label="Test mode">
      <p>
        <strong className="test-mode-banner__label">Test mode</strong>{' '}
        <span>Billing is disabled. No payment or card details are needed to use this build.</span>
      </p>
    </aside>
  );
}

/** The banner for the current request, or nothing for any enabled billing mode. */
export async function billingModeBanner(): Promise<ReactElement | null> {
  const mode = await readBillingMode();
  return mode === 'disabled' ? <TestModeBanner /> : null;
}

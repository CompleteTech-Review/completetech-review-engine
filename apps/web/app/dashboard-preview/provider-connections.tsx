'use client';

import { useState } from 'react';

// Only fixed text may cross from a test result into the display.
export function testMessage(result: unknown): string {
  return result !== null &&
    typeof result === 'object' &&
    'status' in result &&
    result.status === 'passed'
    ? 'Connection test passed.'
    : 'Connection test unavailable.';
}

export default function ProviderConnectionsPreview() {
  const [tested, setTested] = useState(false);
  return (
    <section aria-labelledby="example-connections-heading">
      <h2 id="example-connections-heading">Example provider connection</h2>
      <p>Example data only. No connection is changed or tested; this is a simulation.</p>
      <p>Example connection · Credentials are not shown</p>
      <button type="button" onClick={() => setTested(true)}>
        Simulate connection test
      </button>
      {tested && <p role="status">Simulated result: {testMessage({ status: 'passed' })}</p>}
    </section>
  );
}

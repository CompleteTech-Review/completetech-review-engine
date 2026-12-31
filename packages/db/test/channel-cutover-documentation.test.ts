import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('cutover rehearsal documentation', () => {
  it('instructs withdrawal to delete Marketplace before reopening Stripe', () => {
    const doc = readFileSync(
      new URL('../../../docs/architecture/channel-cutover-rehearsal.md', import.meta.url),
      'utf8',
    );
    const withdrawal = doc.split('## Withdrawal and races')[1]?.split('## What this proves')[0];
    expect(withdrawal).toMatch(
      /deletes the scheduled Marketplace row first,\s+then restores\s+the Stripe row to an open interval in the same transaction/,
    );
    expect(withdrawal).toContain('billing_channels_one_open_authoritative_idx');
  });
});

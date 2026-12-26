import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const guidance = readFileSync(
  new URL('../../../docs/architecture/model-probe-receipts.md', import.meta.url),
  'utf8',
).replace(/\s+/g, ' ');

describe('Anthropic probe operator guidance', () => {
  it('distinguishes no-write cases from revocation and an ambiguous commit', () => {
    expect(guidance).toContain('initial admission denial and cancellation during a vendor request');
    expect(guidance).toContain('mid-probe revocation can record a failed receipt');
    expect(guidance).toContain('An ambiguous commit must be investigated by reading receipts');
  });

  it('requires authorization and budget for all four operations', () => {
    expect(guidance).toContain('two potentially billable requests are expected');
    expect(guidance).toContain('authorize and budget for all four adapter operations');
  });
});

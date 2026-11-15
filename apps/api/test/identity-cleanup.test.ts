import { describe, expect, it } from 'vitest';
import { identityCleanupArguments } from '../src/identity-cleanup.js';

const tenant = '10000000-0000-4000-8000-000000000001';
describe('identity cleanup operator arguments', () => {
  it('accepts a single tenant, private bundle path and a bounded batch', () => {
    for (const limit of ['1', '100']) {
      expect(
        identityCleanupArguments([
          '--configuration',
          '/private/bundle',
          '--tenant',
          tenant,
          '--limit',
          limit,
        ]),
      ).toEqual({ configuration: '/private/bundle', tenant, limit: Number(limit) });
    }
  });
  it('rejects missing, malformed and unbounded inputs without echoing them', () => {
    for (const args of [
      [],
      ['--configuration', '/private/secret', '--tenant', tenant, '--limit', '0'],
      ['--configuration', '/private/secret', '--tenant', tenant, '--limit', '101'],
      ['--configuration', '/private/secret', '--tenant', tenant.slice(1), '--limit', '1'],
      ['--configuration', '/private/secret', '--tenant', tenant, '--limit', '01'],
      ['--configuration', '/private/secret', '--tenant', tenant, '--limit', '1', '--extra'],
    ]) {
      expect(() => identityCleanupArguments(args)).toThrow(/^Identity cleanup unavailable$/);
    }
  });
});

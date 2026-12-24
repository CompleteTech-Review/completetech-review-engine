import { describe, expect, it } from 'vitest';
import { runPersistedMockReview } from '../src/execute-mock.js';
import type { BaseConfigClient } from '@ctr/github-app';
import type { KeyService } from '@ctr/evidence';

const args = ['00000000-0000-4000-8000-000000000002', 'a'.repeat(40), 'org/repo', '1', '--mock'];
const environment = {
  CTR_REVIEW_EXECUTION_MODE: 'mock',
  CTR_MOCK_TENANT_ID: '00000000-0000-4000-8000-000000000001',
  CTR_MOCK_TENANT_DATABASE_URL: 'postgres://localhost/fixture',
};
const client = {} as Pick<BaseConfigClient, 'read'>;

describe('persisted operator instruction profile', () => {
  it('rejects the opt-in without shared context before opening the database', async () => {
    await expect(
      runPersistedMockReview(args, environment, undefined, undefined, { baseConfigClient: client }),
    ).rejects.toThrow('Invalid mock instruction profile');
  });

  it('rejects the observed profile before opening the database', async () => {
    await expect(
      runPersistedMockReview(
        args,
        {
          ...environment,
          CTR_MOCK_OBSERVED_MODE: 'enabled',
          CTR_MOCK_OBSERVED_MANIFEST_ID: '00000000-0000-4000-8000-000000000003',
          CTR_MOCK_OBSERVED_MANIFEST_CHECKSUM: 'b'.repeat(64),
          CTR_MOCK_OBSERVED_CATALOG_USER: 'fixture',
          CTR_MOCK_OBSERVED_CATALOG_PASSWORD: 'unused',
        },
        undefined,
        { keys: {} as KeyService, expiresAt: '2099-01-01T00:00:00.000Z' },
        { baseConfigClient: client },
      ),
    ).rejects.toThrow('Invalid mock instruction profile');
  });
});

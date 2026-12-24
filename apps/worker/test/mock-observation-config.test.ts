import { describe, expect, it } from 'vitest';
import { readMockObservationConfiguration } from '../src/mock-observation-config.js';

const valid = {
  CTR_MOCK_OBSERVED_MODE: 'enabled',
  CTR_MOCK_OBSERVED_MANIFEST_ID: '8dff4eaa-6d14-433a-9f2c-123456789abc',
  CTR_MOCK_OBSERVED_MANIFEST_CHECKSUM: 'a'.repeat(64),
  CTR_MOCK_OBSERVED_CATALOG_USER: 'catalog_reader',
  CTR_MOCK_OBSERVED_CATALOG_PASSWORD: 'secret',
};

describe('trusted observed mock configuration', () => {
  it('defaults to disabled and accepts the complete explicit configuration', () => {
    expect(readMockObservationConfiguration({})).toBeUndefined();
    expect(readMockObservationConfiguration(valid)).toEqual({
      pin: {
        id: valid.CTR_MOCK_OBSERVED_MANIFEST_ID,
        checksum: valid.CTR_MOCK_OBSERVED_MANIFEST_CHECKSUM,
      },
      observer: { user: 'catalog_reader', password: 'secret' },
    });
  });
  it('rejects every partial configuration and malformed identity without revealing secrets', () => {
    for (const key of Object.keys(valid)) {
      const partial: NodeJS.ProcessEnv = { ...valid };
      delete partial[key];
      expect(() => readMockObservationConfiguration(partial)).toThrow(
        'Invalid explicit observed mock configuration',
      );
    }
    for (const [key, value] of [
      ['CTR_MOCK_OBSERVED_MODE', 'true'],
      ['CTR_MOCK_OBSERVED_MANIFEST_ID', 'invalid'],
      ['CTR_MOCK_OBSERVED_MANIFEST_CHECKSUM', 'invalid'],
      ['CTR_MOCK_OBSERVED_CATALOG_USER', ''],
      ['CTR_MOCK_OBSERVED_CATALOG_PASSWORD', ''],
    ]) {
      expect(() => readMockObservationConfiguration({ ...valid, [key!]: value })).toThrow(
        'Invalid explicit observed mock configuration',
      );
    }
  });
});

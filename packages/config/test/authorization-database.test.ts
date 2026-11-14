import { describe, expect, it } from 'vitest';
import { parseConfig, redactConfig } from '../src/index.js';

const tenant = 'postgresql://tenant:PRIVATE-TENANT@localhost/postgres';
const security = 'postgresql://security:PRIVATE-SECURITY@localhost/postgres';

describe('separate authorization database configuration', () => {
  it('does not derive authorization credentials from migration/default DATABASE_URL', () => {
    const config = parseConfig({ DATABASE_URL: tenant });
    expect(config.AUTHORIZATION_TENANT_DATABASE_URL).toBeUndefined();
    expect(config.AUTHORIZATION_SECURITY_DATABASE_URL).toBeUndefined();
    expect(config.AUTHORIZATION_DATABASE_SCHEMA).toBe('public');
  });
  it.each([
    { AUTHORIZATION_TENANT_DATABASE_URL: tenant },
    { AUTHORIZATION_SECURITY_DATABASE_URL: security },
  ])('rejects half-configured credential pairs', (env) => {
    expect(() => parseConfig(env)).toThrow('requires both authorization database credentials');
  });
  it('uses one trusted schema and redacts both credential values', () => {
    const config = parseConfig({
      AUTHORIZATION_TENANT_DATABASE_URL: tenant,
      AUTHORIZATION_SECURITY_DATABASE_URL: security,
      AUTHORIZATION_DATABASE_SCHEMA: 'app_data',
    });
    expect(config.AUTHORIZATION_DATABASE_SCHEMA).toBe('app_data');
    const redacted = redactConfig(config);
    expect(redacted.AUTHORIZATION_TENANT_DATABASE_URL).toBe('[redacted]');
    expect(redacted.AUTHORIZATION_SECURITY_DATABASE_URL).toBe('[redacted]');
    expect(JSON.stringify(redacted)).not.toContain('PRIVATE-');
  });
  it('rejects a schema injection string without echoing credentials', () => {
    expect(() => parseConfig({ AUTHORIZATION_DATABASE_SCHEMA: 'public,other' })).toThrow();
  });
});

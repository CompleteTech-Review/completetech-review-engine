import { describe, expect, it } from 'vitest';
import {
  BILLING_MODES,
  ConfigError,
  parseBillingMode,
  parseConfig,
  redactConfig,
} from '../src/index.js';

describe('parseBillingMode', () => {
  it('defaults to disabled when the value is unset or blank', () => {
    expect(parseBillingMode(undefined)).toBe('disabled');
    expect(parseBillingMode('')).toBe('disabled');
  });

  it('returns each supported mode unchanged', () => {
    for (const mode of BILLING_MODES) {
      expect(parseBillingMode(mode)).toBe(mode);
    }
    expect(BILLING_MODES).toEqual(['disabled', 'marketplace', 'stripe', 'invoice']);
  });

  it('rejects unrecognized values instead of ignoring them', () => {
    for (const value of ['Disabled', ' disabled', 'DISABLED', 'stripe-live', 'off', 'true']) {
      expect(() => parseBillingMode(value)).toThrow(ConfigError);
    }
  });

  it('names the variable and the allowed values in the error', () => {
    expect(() => parseBillingMode('bogus')).toThrow(
      'Invalid configuration: BILLING_MODE must be one of disabled, marketplace, stripe, invoice',
    );
  });

  it('agrees with parseConfig on the default and on rejection', () => {
    expect(parseConfig({}).BILLING_MODE).toBe(parseBillingMode(undefined));
    expect(parseConfig({ BILLING_MODE: '' }).BILLING_MODE).toBe(parseBillingMode(''));
    expect(() => parseConfig({ BILLING_MODE: 'bogus' })).toThrow(ConfigError);
  });
});

describe('parseConfig', () => {
  it('applies safe development defaults', () => {
    const config = parseConfig({});
    expect(config.NODE_ENV).toBe('development');
    expect(config.PORT).toBe(3000);
    expect(config.BILLING_MODE).toBe('disabled');
    expect(config.PLANNER_WRITES).toBe(false);
    expect(config.TRUST_PROXY).toBe(false);
    expect(config.S3_REGION).toBe('us-east-1');
    expect(config.S3_BUCKET).toBe('ctr-evidence');
  });

  it('coerces port and boolean values', () => {
    const config = parseConfig({ PORT: '8080', PLANNER_WRITES: 'true', TRUST_PROXY: '1' });
    expect(config.PORT).toBe(8080);
    expect(config.PLANNER_WRITES).toBe(true);
    expect(config.TRUST_PROXY).toBe(true);
  });

  it('rejects an out-of-range port with a readable error', () => {
    expect(() => parseConfig({ PORT: '70000' })).toThrow(ConfigError);
  });

  it('rejects a short webhook secret', () => {
    expect(() => parseConfig({ GITHUB_WEBHOOK_SECRET: 'short' })).toThrow(ConfigError);
  });

  it('treats blank optional values as unset', () => {
    const config = parseConfig({
      GITHUB_APP_ID: '',
      GITHUB_PRIVATE_KEY: '',
      GITHUB_WEBHOOK_SECRET: '',
      DATABASE_URL: '',
    });
    expect(config.GITHUB_APP_ID).toBeUndefined();
    expect(config.GITHUB_PRIVATE_KEY).toBeUndefined();
    expect(config.GITHUB_WEBHOOK_SECRET).toBeUndefined();
    expect(config.DATABASE_URL).toBeUndefined();
  });

  it('never exposes secrets through the redacted view', () => {
    const config = parseConfig({
      GITHUB_PRIVATE_KEY: 'super-secret-key',
      GITHUB_WEBHOOK_SECRET: 'a-very-long-webhook-secret',
      DATABASE_URL: 'postgres://user:pass@localhost:5432/ctr',
      AWS_ACCESS_KEY_ID: 'test-access-key',
      AWS_SECRET_ACCESS_KEY: 'test-secret-key',
    });
    const view = redactConfig(config);
    expect(view['GITHUB_PRIVATE_KEY']).toBe('[redacted]');
    expect(view['GITHUB_WEBHOOK_SECRET']).toBe('[redacted]');
    expect(view['DATABASE_URL']).toBe('[redacted]');
    expect(view['AWS_ACCESS_KEY_ID']).toBe('[redacted]');
    expect(view['AWS_SECRET_ACCESS_KEY']).toBe('[redacted]');
    expect(JSON.stringify(view)).not.toContain('super-secret-key');
    expect(JSON.stringify(view)).not.toContain('test-secret-key');
  });

  it('redacts Stripe secrets and requires the current Stripe secret for a previous one', () => {
    const view = redactConfig(
      parseConfig({
        STRIPE_WEBHOOK_SECRET: 'whsec_current-stripe-secret',
        STRIPE_WEBHOOK_SECRET_PREVIOUS: 'whsec_previous-stripe-secret',
        PAYMENT_EVENTS_DATABASE_URL: 'postgres://ingest:pass@localhost:5432/ctr',
      }),
    );
    expect(view['STRIPE_WEBHOOK_SECRET']).toBe('[redacted]');
    expect(view['STRIPE_WEBHOOK_SECRET_PREVIOUS']).toBe('[redacted]');
    expect(view['PAYMENT_EVENTS_DATABASE_URL']).toBe('[redacted]');
    expect(JSON.stringify(view)).not.toContain('stripe-secret');
    expect(() =>
      parseConfig({ STRIPE_WEBHOOK_SECRET_PREVIOUS: 'whsec_previous-stripe-secret' }),
    ).toThrow(/STRIPE_WEBHOOK_SECRET_PREVIOUS: requires STRIPE_WEBHOOK_SECRET to be set/);
    expect(() => parseConfig({ STRIPE_WEBHOOK_SECRET: 'short' })).toThrow(ConfigError);
  });
});

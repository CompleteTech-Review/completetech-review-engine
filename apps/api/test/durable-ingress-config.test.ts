import { describe, expect, it } from 'vitest';
import {
  METADATA_COMMIT_ACK_GRACE_MS,
  METADATA_POST_COMMIT_RESET_TIMEOUT_MS,
  TENANT_COMMIT_ACK_GRACE_MS,
  TENANT_POST_COMMIT_RESET_TIMEOUT_MS,
} from '@ctr/db';
import {
  createDurableIngress,
  durableIngressOptionsFromEnv,
  LOCAL_REFERENCE_DATABASE_OPTIONS,
  LOCAL_REFERENCE_DISPATCH_OPTIONS,
  LOCAL_REFERENCE_INGRESS_LIMITS,
  validateLocalIngressDatabaseUrl,
} from '../src/durable-ingress.js';
const configured = {
  INGRESS_MODE: 'local-reference',
  INGRESS_TENANT_DATABASE_URL: 'postgresql://tenant:synthetic@127.0.0.1:5432/owned',
  INGRESS_METADATA_DATABASE_URL: 'postgresql://metadata:synthetic@127.0.0.1:5432/owned',
  INGRESS_REVIEW_APP_ID: '100',
  INGRESS_PLANNER_APP_ID: '200',
  INGRESS_QUEUE_URL: 'http://127.0.0.1:4566/000000000000/owned',
  INGRESS_QUEUE_REGION: 'us-east-1',
  INGRESS_LOCAL_ENDPOINT: 'http://127.0.0.1:4566',
};
describe('ingress runtime configuration (no network)', () => {
  it.each([
    'postgresql://tenant:synthetic@localhost/owned',
    'postgresql://tenant:synthetic@127.0.0.1/owned',
    'postgresql://tenant:synthetic@localhost/owned?host=127.0.0.1',
    'postgresql://tenant:synthetic@[::1]/owned',
    'postgresql://tenant:synthetic@localhost/owned?host=%2Frun%2Fuser%2F1000%2Fowned',
    'postgresql:///owned?host=%2Frun%2Fuser%2F1000%2Fowned',
  ])('admits only explicit loopback or absolute Unix-socket targets: %s', (connection) => {
    expect(() => validateLocalIngressDatabaseUrl(connection)).not.toThrow();
  });
  it.each([
    'postgresql://tenant:secret@production.example/owned',
    'postgresql://tenant:secret@production.example/owned?host=%2Frun%2Fowned',
    'postgresql://tenant:secret@localhost/owned?host=production.example',
    'postgresql://tenant:secret@localhost/owned?host=%2Frun%2Fowned&host=production.example',
    'postgresql://tenant:secret@localhost/owned?host=%2Frun%00owned',
    'postgresql://tenant:secret@localhost/owned?hostaddr=203.0.113.1',
    'postgresql://tenant:secret@localhost/owned?connectionString=postgresql%3A%2F%2Fproduction.example%2Fowned',
    'postgresql://tenant:secret@localhost/owned?service=production',
    'https://localhost/owned',
  ])('rejects remote or ambiguous connection overrides with fixed diagnostics', (connection) => {
    expect(() => validateLocalIngressDatabaseUrl(connection)).toThrow(
      /^Invalid ingress configuration$/,
    );
  });

  it('aligns reference dispatch and shared-peer admission without enlarging the global body cap', () => {
    expect(LOCAL_REFERENCE_INGRESS_LIMITS.requestBounds).toMatchObject({
      capacity: 8,
      perPeer: 8,
      deadlineMs: 9500,
    });
    expect(LOCAL_REFERENCE_INGRESS_LIMITS.admissionQueue).toEqual({
      capacity: 64,
      perPeer: 64,
      timeoutMs: 4000,
    });
    expect(LOCAL_REFERENCE_DISPATCH_OPTIONS.concurrency).toBe(
      LOCAL_REFERENCE_INGRESS_LIMITS.requestBounds.capacity,
    );
    expect(LOCAL_REFERENCE_DISPATCH_OPTIONS.batchSize).toBe(
      LOCAL_REFERENCE_INGRESS_LIMITS.requestBounds.capacity,
    );
    expect(LOCAL_REFERENCE_DATABASE_OPTIONS.maxConnections).toBe(
      LOCAL_REFERENCE_INGRESS_LIMITS.requestBounds.capacity,
    );
    expect(LOCAL_REFERENCE_DATABASE_OPTIONS.transactionTimeoutMs).toBeGreaterThan(4000);
    expect(
      LOCAL_REFERENCE_DATABASE_OPTIONS.transactionTimeoutMs +
        TENANT_COMMIT_ACK_GRACE_MS +
        TENANT_POST_COMMIT_RESET_TIMEOUT_MS,
    ).toBeLessThan(LOCAL_REFERENCE_DISPATCH_OPTIONS.deadlineMs);
    expect(LOCAL_REFERENCE_DATABASE_OPTIONS.metadataQueryTimeoutMs).toBeGreaterThan(4000);
    expect(
      LOCAL_REFERENCE_DATABASE_OPTIONS.metadataQueryTimeoutMs +
        METADATA_COMMIT_ACK_GRACE_MS +
        METADATA_POST_COMMIT_RESET_TIMEOUT_MS,
    ).toBeLessThan(LOCAL_REFERENCE_DISPATCH_OPTIONS.deadlineMs);
  });
  it('keeps unconfigured environments unavailable without credential fallback', () => {
    expect(
      durableIngressOptionsFromEnv({ DATABASE_URL: 'postgresql://owner@localhost/db' }),
    ).toBeUndefined();
    expect(() =>
      durableIngressOptionsFromEnv({
        INGRESS_MODE: 'local-reference',
        DATABASE_URL: 'postgresql://owner@localhost/db',
      }),
    ).toThrow('Incomplete ingress configuration');
  });
  it('uses explicit separated URLs and numeric server-owned app identities', () => {
    expect(durableIngressOptionsFromEnv(configured)).toMatchObject({
      mode: 'local-reference',
      tenantDatabaseUrl: configured.INGRESS_TENANT_DATABASE_URL,
      metadataDatabaseUrl: configured.INGRESS_METADATA_DATABASE_URL,
      appIds: { review: '100', planner: '200' },
    });
  });
  it('refuses production activation until actual deployment workload qualification', () => {
    const options = durableIngressOptionsFromEnv({ ...configured, INGRESS_MODE: 'aws' })!;
    expect(() => createDurableIngress(options)).toThrow('Ingress deployment is not qualified');
  });
  it.each([{ INGRESS_MODE: 'pretend-qualified' }, { INGRESS_QUEUE_URL: undefined }])(
    'rejects unsupported/incomplete configuration with fixed diagnostics',
    (override) => {
      expect(() => durableIngressOptionsFromEnv({ ...configured, ...override })).toThrow(
        /ingress configuration/,
      );
    },
  );
  it('validates app IDs before constructing runtime resources', () => {
    const options = durableIngressOptionsFromEnv(configured)!;
    expect(() =>
      createDurableIngress({ ...options, appIds: { review: '0', planner: '200' } }),
    ).toThrow('Invalid webhook App ID');
  });
});

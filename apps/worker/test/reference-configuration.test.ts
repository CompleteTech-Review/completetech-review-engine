import { describe, expect, it } from 'vitest';
import { readReferenceConfiguration } from '../src/reference-configuration.js';

function environment(): NodeJS.ProcessEnv {
  return {
    CTR_QUEUE_REFERENCE_MODE: 'local-synthetic',
    BILLING_MODE: 'disabled',
    CTR_SNAPSHOT_TENANT_ID: '11111111-1111-4111-8111-111111111111',
    CTR_SNAPSHOT_TENANT_DATABASE_URL: 'postgres://tenant:synthetic@127.0.0.1:5432/reference',
    CTR_QUEUE_METADATA_DATABASE_URL: 'postgres://routing:synthetic@127.0.0.1:5432/reference',
    CTR_QUEUE_TEMPORAL_ADDRESS: '127.0.0.1:17233',
    CTR_QUEUE_TEMPORAL_NAMESPACE: 'ctr-reference-test',
    CTR_QUEUE_SQS_ENDPOINT: 'http://127.0.0.1:14566',
    CTR_QUEUE_URL: 'http://127.0.0.1:14566/000000000000/reference',
  };
}

describe('explicit local reference configuration', () => {
  it('binds separate checked credentials to one local database and two distinct queues', () => {
    const configured = readReferenceConfiguration(environment());
    expect(configured.tenantId).toBe('11111111-1111-4111-8111-111111111111');
    expect(configured.developerMock).toBe(false);
    expect(configured.orchestratorQueue).toBe('ctr-reference-orchestrator-v1');
    expect(configured.agentQueue).toBe('ctr-reference-agents-v1');
    expect(Object.isFrozen(configured)).toBe(true);
  });

  it('enables developer fixture admission only via explicit server configuration', () => {
    const env = environment();
    env['CTR_QUEUE_DEVELOPER_GRANT_MODE'] = 'fixture-v3';
    expect(readReferenceConfiguration(env).developerMock).toBe(true);
    env['BILLING_MODE'] = 'stripe';
    expect(() => readReferenceConfiguration(env)).toThrow(
      'Invalid explicit local reference configuration',
    );
  });

  it('accepts literal IPv6 loopback without a DNS or production endpoint fallback', () => {
    const env = environment();
    env['CTR_SNAPSHOT_TENANT_DATABASE_URL'] = 'postgres://tenant:test@[::1]:5432/reference';
    env['CTR_QUEUE_METADATA_DATABASE_URL'] = 'postgres://routing:test@[::1]:5432/reference';
    env['CTR_QUEUE_TEMPORAL_ADDRESS'] = '[::1]:17233';
    env['CTR_QUEUE_SQS_ENDPOINT'] = 'http://[::1]:14566';
    env['CTR_QUEUE_URL'] = 'http://[::1]:14566/000000000000/reference';
    expect(readReferenceConfiguration(env).temporalAddress).toBe('[::1]:17233');
  });

  it.each([
    ['CTR_QUEUE_REFERENCE_MODE', undefined],
    ['CTR_QUEUE_REFERENCE_MODE', 'production'],
    ['CTR_QUEUE_DEVELOPER_GRANT_MODE', 'true'],
    ['CTR_QUEUE_DEVELOPER_GRANT_MODE', ''],
    ['BILLING_MODE', undefined],
    ['BILLING_MODE', 'enabled'],
    ['CTR_SNAPSHOT_TENANT_ID', undefined],
    ['CTR_SNAPSHOT_TENANT_ID', 'request-tenant'],
    ['CTR_SNAPSHOT_DATABASE_SCHEMA', 'public;RESET ROLE'],
    ['CTR_SNAPSHOT_TENANT_DATABASE_URL', undefined],
    ['CTR_SNAPSHOT_TENANT_DATABASE_URL', 'postgres://user:secret@database.example:5432/reference'],
    ['CTR_SNAPSHOT_TENANT_DATABASE_URL', 'postgres://user:secret@127.0.0.1:5432/other'],
    ['CTR_SNAPSHOT_TENANT_DATABASE_URL', 'postgres://user:secret@127.0.0.1/reference?host=evil'],
    ['CTR_SNAPSHOT_TENANT_DATABASE_URL', 'postgres://user:secret@127.0.0.1/reference#secret'],
    ['CTR_QUEUE_METADATA_DATABASE_URL', 'postgres://user:secret@127.0.0.1:5432/other'],
    ['CTR_QUEUE_METADATA_DATABASE_URL', undefined],
    ['CTR_QUEUE_TEMPORAL_ADDRESS', undefined],
    ['CTR_QUEUE_TEMPORAL_ADDRESS', 'cloud.tmprl.cloud:7233'],
    ['CTR_QUEUE_TEMPORAL_ADDRESS', 'localhost:7233'],
    ['CTR_QUEUE_TEMPORAL_ADDRESS', '127.0.0.1:7233/extra'],
    ['CTR_QUEUE_TEMPORAL_ADDRESS', 'user:secret@127.0.0.1:7233'],
    ['CTR_QUEUE_TEMPORAL_ADDRESS', '127.0.0.1:7233?target=evil'],
    ['CTR_QUEUE_TEMPORAL_ADDRESS', '127.0.0.1:81'],
    ['CTR_QUEUE_TEMPORAL_NAMESPACE', undefined],
    ['CTR_QUEUE_TEMPORAL_NAMESPACE', 'default'],
    ['CTR_QUEUE_TEMPORAL_NAMESPACE', 'production'],
    ['CTR_QUEUE_ORCHESTRATOR_TASK_QUEUE', 'bad queue'],
    ['CTR_QUEUE_ORCHESTRATOR_TASK_QUEUE', '_leading-underscore'],
    ['CTR_QUEUE_AGENT_TASK_QUEUE', '-leading-hyphen'],
    ['CTR_QUEUE_AGENT_TASK_QUEUE', 'ctr-reference-orchestrator-v1'],
    ['CTR_QUEUE_SQS_ENDPOINT', 'http://evil.example:4566'],
    ['CTR_QUEUE_SQS_ENDPOINT', 'http://127.0.0.1:14566/path'],
    ['CTR_QUEUE_SQS_ENDPOINT', 'http://127.0.0.1:14566?key=secret'],
    ['CTR_QUEUE_URL', 'http://evil.example:14566/000000000000/reference'],
    ['CTR_QUEUE_URL', 'http://127.0.0.1:14567/000000000000/reference'],
    ['CTR_QUEUE_URL', 'http://user:secret@127.0.0.1:14566/000000000000/reference'],
    ['CTR_QUEUE_URL', 'http://127.0.0.1:14566/000000000000/reference?key=secret'],
    ['CTR_QUEUE_URL', 'http://127.0.0.1:14566/000000000000/reference.fifo'],
    ['CTR_QUEUE_REGION', 'an arbitrary endpoint'],
  ] as const)('refuses invalid %s without echoing its value', (key, value) => {
    const env = environment();
    if (value === undefined) delete env[key];
    else env[key] = value;
    expect(() => readReferenceConfiguration(env)).toThrow(
      'Invalid explicit local reference configuration',
    );
  });

  it('never falls back to generic migration/Temporal/queue settings', () => {
    expect(() =>
      readReferenceConfiguration({
        DATABASE_URL: 'postgres://owner:secret@127.0.0.1/reference',
        TEMPORAL_ADDRESS: '127.0.0.1:7233',
        SQS_QUEUE_URL: 'http://127.0.0.1:4566/000000000000/reference',
      }),
    ).toThrow('Invalid explicit local reference configuration');
  });

  it('snapshots configuration instead of retaining mutable environment objects', () => {
    const env = environment();
    const configured = readReferenceConfiguration(env);
    env['CTR_QUEUE_TEMPORAL_NAMESPACE'] = 'production';
    env['CTR_QUEUE_URL'] = 'http://evil.example/queue';
    expect(configured.namespace).toBe('ctr-reference-test');
    expect(configured.queueUrl).toBe('http://127.0.0.1:14566/000000000000/reference');
  });
});

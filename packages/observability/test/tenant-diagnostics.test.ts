import { describe, expect, it } from 'vitest';
import { projectTenantDiagnostics } from '../src/index.js';

const start = '2026-01-01T00:00:00.000Z';
const end = '2026-01-02T00:00:00.000Z';
const window = { tenantId: 'tenant-a', start, end };

describe('tenant diagnostic projection', () => {
  it('keeps app-qualified deliveries separate and excludes other tenants and times', () => {
    const events = [
      {
        tenantId: 'tenant-a',
        kind: 'webhook_delivery',
        occurredAt: start,
        appId: 'app-1',
        deliveryId: 'same',
      },
      {
        tenantId: 'tenant-a',
        kind: 'webhook_redelivery',
        occurredAt: start,
        appId: 'app-2',
        deliveryId: 'same',
      },
      {
        tenantId: 'tenant-b',
        kind: 'webhook_delivery',
        occurredAt: start,
        appId: 'app-1',
        deliveryId: 'same',
      },
      {
        tenantId: 'tenant-a',
        kind: 'webhook_delivery',
        occurredAt: end,
        appId: 'app-1',
        deliveryId: 'late',
      },
      {
        tenantId: 'tenant-a',
        kind: 'webhook_delivery',
        occurredAt: 'invalid',
        appId: 'app-1',
        deliveryId: 'bad',
      },
    ];
    expect(projectTenantDiagnostics(events, window)).toEqual([
      {
        kind: 'webhook_delivery',
        occurredAt: start,
        link: { type: 'delivery', appId: 'app-1', deliveryId: 'same' },
      },
      {
        kind: 'webhook_redelivery',
        occurredAt: start,
        link: { type: 'delivery', appId: 'app-2', deliveryId: 'same' },
      },
    ]);
  });

  it('retains explicit run links and never infers missing links or copies other fields', () => {
    const events = [
      {
        tenantId: 'tenant-a',
        kind: 'review_failure',
        occurredAt: start,
        runId: 'run-1',
        payload: 'private body',
        credentials: 'private credential',
      },
      {
        tenantId: 'tenant-a',
        kind: 'secret_access',
        occurredAt: start,
        actor: 'run-1',
        payload: 'private body',
      },
      {
        tenantId: 'tenant-a',
        kind: 'webhook_redelivery',
        occurredAt: start,
        deliveryId: 'same',
        actor: 'app-1',
      },
      { tenantId: 'tenant-a', kind: 'review_failure', occurredAt: start, runId: 'bad id' },
    ];
    expect(projectTenantDiagnostics(events, window)).toEqual([
      { kind: 'review_failure', occurredAt: start, link: { type: 'run', runId: 'run-1' } },
      { kind: 'secret_access', occurredAt: start, link: { type: 'unavailable' } },
      { kind: 'webhook_redelivery', occurredAt: start, link: { type: 'unavailable' } },
      { kind: 'review_failure', occurredAt: start, link: { type: 'unavailable' } },
    ]);
  });

  it('rejects invalid query bounds and tenant without modifying the input', () => {
    const events = [
      { tenantId: 'tenant-a', kind: 'review_failure', occurredAt: start, runId: 'run-1' },
    ];
    const before = structuredClone(events);
    for (const query of [
      { ...window, tenantId: '' },
      { ...window, start: end },
      { ...window, end: '2026-01-99T00:00:00.000Z' },
    ])
      expect(() => projectTenantDiagnostics(events, query)).toThrow('Invalid diagnostic filter');
    expect(events).toEqual(before);
  });

  it('discards unrecognized classifications and noncanonical timestamps', () => {
    expect(
      projectTenantDiagnostics(
        [
          { tenantId: 'tenant-a', kind: 'other', occurredAt: start },
          { tenantId: 'tenant-a', kind: 'review_failure', occurredAt: '2026-01-01' },
        ],
        window,
      ),
    ).toEqual([]);
  });
});

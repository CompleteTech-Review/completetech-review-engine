import { describe, expect, it } from 'vitest';
import { projectTenantDiagnosticHistory } from '../src/index.js';

const start = '2026-01-01T00:00:00.000Z';
const split = '2026-01-02T00:00:00.000Z';
const end = '2026-01-03T00:00:00.000Z';

describe('tenant diagnostic history', () => {
  it('groups by the full app and delivery pair and exact run reference', () => {
    const history = projectTenantDiagnosticHistory(
      [
        {
          tenantId: 't1',
          kind: 'webhook_delivery',
          occurredAt: start,
          appId: 'a1',
          deliveryId: 'd1',
        },
        {
          tenantId: 't1',
          kind: 'webhook_redelivery',
          occurredAt: split,
          appId: 'a1',
          deliveryId: 'd1',
        },
        {
          tenantId: 't1',
          kind: 'webhook_delivery',
          occurredAt: start,
          appId: 'a2',
          deliveryId: 'd1',
        },
        { tenantId: 't1', kind: 'review_failure', occurredAt: split, runId: 'r1' },
        { tenantId: 't1', kind: 'secret_access', occurredAt: start, runId: 'r1' },
      ],
      { tenantId: 't1', start, end },
      'complete',
    );

    expect(history.deliveries).toEqual([
      {
        appId: 'a1',
        deliveryId: 'd1',
        occurrences: [
          { kind: 'webhook_delivery', occurredAt: start },
          { kind: 'webhook_redelivery', occurredAt: split },
        ],
      },
      {
        appId: 'a2',
        deliveryId: 'd1',
        occurrences: [{ kind: 'webhook_delivery', occurredAt: start }],
      },
    ]);
    expect(history.runs).toEqual([
      {
        runId: 'r1',
        occurrences: [
          { kind: 'secret_access', occurredAt: start },
          { kind: 'review_failure', occurredAt: split },
        ],
      },
    ]);
    expect(history.coverage).toBe('complete');
  });

  it('keeps equal-time attempts and separates adjacent half-open tenant windows', () => {
    const events = [
      { tenantId: 't1', kind: 'webhook_delivery', occurredAt: split, appId: 'a', deliveryId: 'd' },
      {
        tenantId: 't1',
        kind: 'webhook_redelivery',
        occurredAt: split,
        appId: 'a',
        deliveryId: 'd',
      },
    ];
    const before = projectTenantDiagnosticHistory(
      events,
      { tenantId: 't1', start, end: split },
      'partial',
    );
    const after = projectTenantDiagnosticHistory(
      events,
      { tenantId: 't1', start: split, end },
      'complete',
    );

    expect(before.deliveries).toEqual([]);
    expect(before.coverage).toBe('partial');
    expect(after.deliveries[0]?.occurrences).toEqual([
      { kind: 'webhook_delivery', occurredAt: split },
      { kind: 'webhook_redelivery', occurredAt: split },
    ]);
  });

  it('leaves unavailable links uncorrelated and serializes only projected metadata', () => {
    const result = projectTenantDiagnosticHistory(
      [
        {
          tenantId: 't1',
          kind: 'review_failure',
          occurredAt: split,
          runId: 'r1',
          payload: 'private body',
          token: 'private token',
        },
        {
          tenantId: 't1',
          kind: 'secret_access',
          occurredAt: split,
          actor: 'r1',
          payload: 'private body',
        },
        {
          tenantId: 't1',
          kind: 'webhook_delivery',
          occurredAt: split,
          appId: 'a1',
          deliveryId: 'd1',
          secret: { value: 'private' },
        },
      ],
      { tenantId: 't1', start, end },
      'partial',
    );
    const serialized = JSON.stringify(result);

    expect(result.uncorrelated).toEqual([{ kind: 'secret_access', occurredAt: split }]);
    expect(serialized).not.toContain('private');
    for (const field of ['actor', 'payload', 'token', 'secret']) {
      expect(serialized).not.toContain(`"${field}":`);
    }
  });
});

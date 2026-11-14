import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createWebhookInbox } from '../src/webhook-inbox.js';
import type { TenantDatabase } from '../src/tenant-database.js';
import type { DueCursor, IngressMetadata } from '../src/ingress-metadata.js';
const dispatcherModule = fileURLToPath(
  new URL('../../queue/src/outbox-dispatcher.ts', import.meta.url),
);
const { OutboxDispatcher } = await import(dispatcherModule);

describe('tenant claim isolation', () => {
  it('rotates bounded discovery past a permanently failing first route', async () => {
    const ids = ['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002'];
    const metadata = {
      due: async (limit: number, _reference?: string, _signal?: AbortSignal, after?: DueCursor) =>
        ids
          .filter((id) => !after || id > after.referenceId)
          .slice(0, limit)
          .map((id) => ({
            tenantId: id,
            referenceId: id,
            dueAt: '2026-01-01 00:00:00.000001+00',
            cycleUntil: '2026-01-02 00:00:00.000001+00',
          })),
    } as IngressMetadata;
    const database = {
      transaction: async (tenant: string, operation: (q: unknown) => Promise<unknown>) => {
        if (tenant === ids[0]) throw new Error('unavailable');
        return operation({
          query: async (sql: string) =>
            sql.startsWith('UPDATE')
              ? { rows: [{ id: tenant, lease_epoch: '1', attempts: 1 }] }
              : { rows: [] },
        });
      },
    } as unknown as TenantDatabase;
    const inbox = createWebhookInbox(database, metadata);
    const options = { owner: '00000000-0000-0000-0000-000000000000', limit: 1, leaseMs: 30000 };
    const first = await inbox.claim(options);
    expect(first.unavailable).toBe(true);
    expect((await inbox.claim(options)).map((lease) => lease.reference.id)).toEqual([ids[1]]);
  });
  it('cycles partial pages and keeps microsecond cursor precision under mutations', async () => {
    const seen: Array<DueCursor | undefined> = [];
    const rows = [
      {
        tenantId: 'a',
        referenceId: 'a',
        dueAt: '2026-01-01 00:00:00.000001+00',
        cycleUntil: '2026-01-02 00:00:00.000001+00',
      },
      {
        tenantId: 'b',
        referenceId: 'b',
        dueAt: '2026-01-01 00:00:00.000002+00',
        cycleUntil: '2026-01-02 00:00:00.000001+00',
      },
      {
        tenantId: 'c',
        referenceId: 'c',
        dueAt: '2026-01-01 00:00:00.000003+00',
        cycleUntil: '2026-01-02 00:00:00.000001+00',
      },
    ];
    const metadata = {
      due: async (limit: number, _ref?: string, _signal?: AbortSignal, after?: DueCursor) => {
        seen.push(after);
        return rows
          .filter(
            (r) =>
              !after ||
              r.dueAt > after.dueAt ||
              (r.dueAt === after.dueAt && r.referenceId > after.referenceId),
          )
          .slice(0, limit);
      },
    } as IngressMetadata;
    const database = {
      transaction: async () => {
        throw new Error('blocked');
      },
    } as unknown as TenantDatabase;
    const inbox = createWebhookInbox(database, metadata);
    const options = { owner: '00000000-0000-0000-0000-000000000000', limit: 2, leaseMs: 30000 };
    await inbox.claim(options);
    rows.shift();
    await inbox.claim(options);
    await inbox.claim(options);
    expect(seen).toEqual([
      undefined,
      {
        dueAt: '2026-01-01 00:00:00.000002+00',
        referenceId: 'b',
        cycleUntil: '2026-01-02 00:00:00.000001+00',
      },
      undefined,
    ]);
  });

  it('revisits a failed old route despite continuous newer arrivals, independently of targeted claims', async () => {
    const stamp = (n: number) => `2026-01-01 00:00:00.${String(n).padStart(6, '0')}+00`;
    const rows = [1, 2, 3].map((n) => ({
      tenantId: String(n),
      referenceId: String(n),
      dueAt: stamp(n),
    }));
    let now = 3;
    const cursors: Array<DueCursor | undefined> = [];
    const metadata = {
      due: async (limit: number, reference?: string, _signal?: AbortSignal, after?: DueCursor) => {
        if (!reference) cursors.push(after);
        const cycleUntil = after?.cycleUntil ?? stamp(now);
        return rows
          .filter(
            (row) =>
              (!reference || row.referenceId === reference) &&
              row.dueAt <= cycleUntil &&
              (!after ||
                row.dueAt > after.dueAt ||
                (row.dueAt === after.dueAt && row.referenceId > after.referenceId)),
          )
          .slice(0, limit)
          .map((row) => ({ ...row, cycleUntil }));
      },
    } as IngressMetadata;
    let oldAttempts = 0;
    let oldAvailable = false;
    const database = {
      transaction: async (tenant: string, operation: (q: unknown) => Promise<unknown>) => {
        if (tenant === '1') {
          oldAttempts++;
          if (!oldAvailable) throw new Error('unavailable');
        }
        return operation({
          query: async (sql: string) =>
            sql.startsWith('UPDATE')
              ? { rows: [{ id: tenant, lease_epoch: '1', attempts: 1 }] }
              : { rows: [] },
        });
      },
    } as unknown as TenantDatabase;
    const inbox = createWebhookInbox(database, metadata);
    const options = { owner: '00000000-0000-0000-0000-000000000000', limit: 1, leaseMs: 30000 };
    const poll = async () => {
      const result = await inbox.claim(options);
      now++;
      rows.push({ tenantId: String(now), referenceId: String(now), dueAt: stamp(now) });
      return result;
    };
    expect((await poll()).unavailable).toBe(true);
    await inbox.claim({ ...options, reference: { version: 1, id: '3' } });
    expect((await poll())[0]?.reference.id).toBe('2');
    expect(cursors[1]).toEqual({ dueAt: stamp(1), referenceId: '1', cycleUntil: stamp(3) });
    expect((await poll())[0]?.reference.id).toBe('3');
    expect(await poll()).toHaveLength(0);
    oldAvailable = true;
    expect((await poll())[0]?.reference.id).toBe('1');
    expect(oldAttempts).toBe(2);
  });

  it('dispatches committed leases around a failed route and recovers it later', async () => {
    const ids = [
      '00000000-0000-0000-0000-000000000001',
      '00000000-0000-0000-0000-000000000002',
      '00000000-0000-0000-0000-000000000003',
    ];
    const pending = new Set(ids);
    let blocked = true;
    const metadata = {
      due: async (limit: number, reference?: string, _signal?: AbortSignal, after?: DueCursor) =>
        ids
          .filter(
            (id) =>
              pending.has(id) &&
              (!reference || id === reference) &&
              (!after || id > after.referenceId),
          )
          .slice(0, limit)
          .map((id) => ({
            tenantId: id,
            referenceId: id,
            dueAt: '2026-01-01 00:00:00.000001+00',
            cycleUntil: '2026-01-02 00:00:00.000001+00',
          })),
    } as IngressMetadata;
    const database = {
      transaction: async (tenant: string, operation: (q: unknown) => Promise<unknown>) => {
        if (tenant === ids[1] && blocked) throw new Error('private driver details');
        return operation({
          query: async (sql: string, values?: unknown[]) => {
            if (sql.startsWith('UPDATE webhook_outbox SET lease_owner'))
              return { rows: [{ id: tenant, lease_epoch: '1', attempts: 1 }] };
            if (sql.startsWith("UPDATE webhook_outbox SET state='queued'")) {
              pending.delete(String(values?.[0]));
              return { rowCount: 1 };
            }
            return { rows: [] };
          },
        });
      },
    } as unknown as TenantDatabase;
    const sent: string[] = [];
    const events: string[] = [];
    const dispatcher = new OutboxDispatcher(
      createWebhookInbox(database, metadata),
      {
        send: async (ref: { id: string }) => {
          sent.push(ref.id);
        },
      },
      {
        batchSize: 3,
        onEvent: (event: { phase: string; outcome: string }) =>
          events.push(`${event.phase}:${event.outcome}`),
      },
    );
    expect(await dispatcher.dispatchOnce()).toMatchObject({
      claimed: 2,
      queued: 2,
      recoverable: 0,
      unavailable: true,
    });
    expect(sent.sort()).toEqual([ids[0], ids[2]]);
    expect(events).toContain('claim:unavailable');
    blocked = false;
    expect(await dispatcher.dispatchOnce({ reference: { version: 1, id: ids[1]! } })).toMatchObject(
      { claimed: 1, queued: 1, unavailable: false },
    );
    expect(pending.size).toBe(0);
  });

  it('reports committed leases as recoverable when cancellation follows a partial claim', async () => {
    const controller = new AbortController();
    const metadata = {
      due: async () => [
        { tenantId: 'a', referenceId: 'a' },
        { tenantId: 'b', referenceId: 'b' },
      ],
    } as unknown as IngressMetadata;
    const database = {
      transaction: async (tenant: string, operation: (q: unknown) => Promise<unknown>) => {
        if (tenant === 'b') {
          controller.abort();
          throw new Error('cancelled');
        }
        return operation({
          query: async (sql: string) =>
            sql.startsWith('UPDATE')
              ? { rows: [{ id: 'a', lease_epoch: '1', attempts: 1 }] }
              : { rows: [] },
        });
      },
    } as unknown as TenantDatabase;
    let sends = 0;
    const dispatcher = new OutboxDispatcher(createWebhookInbox(database, metadata), {
      send: async () => {
        sends++;
      },
    });
    expect(await dispatcher.dispatchOnce({ signal: controller.signal })).toMatchObject({
      claimed: 1,
      queued: 0,
      recoverable: 1,
      unavailable: true,
    });
    expect(sends).toBe(0);
  });
});

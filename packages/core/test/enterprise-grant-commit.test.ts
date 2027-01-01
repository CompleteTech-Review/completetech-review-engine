import { describe, expect, it } from 'vitest';

import {
  commitEnterpriseGrant,
  type EnterpriseGrantAuthority,
  type EnterpriseGrantCommitRecord,
  type EnterpriseGrantStorage,
  type EnterpriseGrantTransaction,
} from '../src/enterprise-grant-commit.js';
import { selectEntitlementAt, type EntitlementInterval } from '../src/entitlement-interval.js';

const request = (requestId: string, effectiveFrom = 100, effectiveTo = 200) => ({
  requestId,
  tenantId: 'tenant-a',
  key: 'reviews',
  actorId: 'admin-a',
  approvalReference: 'approval-1',
  limits: { reviewUnits: 100 },
  effectiveFrom,
  effectiveTo,
});

class LocalStorage implements EnterpriseGrantStorage {
  authority: EnterpriseGrantAuthority = {
    tenantId: 'tenant-a',
    billingMode: 'invoice',
    approval: { tenantId: 'tenant-a', reference: 'approval-1', approved: true },
    decision: { allowed: true, tenantId: 'tenant-a', actorId: 'admin-a' },
    intervals: [],
  };
  grants: EntitlementInterval<Readonly<Record<string, number>>>[] = [];
  audits: EnterpriseGrantCommitRecord['audit'][] = [];
  fingerprints = new Map<string, string>();
  records = new Map<string, EnterpriseGrantCommitRecord>();
  failCommit = false;
  private tail: Promise<void> = Promise.resolve();

  async transact<T>(
    tenantId: string,
    operation: (transaction: EnterpriseGrantTransaction) => Promise<T>,
  ): Promise<T> {
    let release!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const transaction: EnterpriseGrantTransaction = {
        readAuthority: async () => ({
          ...this.authority,
          intervals: [...this.authority.intervals],
        }),
        findRequest: async (id) => this.records.get(id),
        findClaimsFingerprint: async (id) => this.fingerprints.get(id),
        commit: async (record, claimsFingerprint) => {
          if (this.failCommit) throw new Error('audit storage failed');
          if (record.grant.tenantId !== tenantId || record.audit.tenantId !== tenantId)
            throw new Error('tenant mismatch');
          this.grants.push(record.grant);
          this.audits.push(record.audit);
          this.authority = {
            ...this.authority,
            intervals: [...this.authority.intervals, record.grant],
          };
          this.fingerprints.set(record.requestId, claimsFingerprint);
          this.records.set(record.requestId, record);
        },
      };
      return await operation(transaction);
    } finally {
      release();
    }
  }
}

const at = (store: LocalStorage, time = 150) =>
  selectEntitlementAt(store.grants, 'tenant-a', 'reviews', time);

describe('enterprise grant commit', () => {
  it('serializes concurrent overlapping proposals so only one grant and audit commit', async () => {
    const storage = new LocalStorage();
    const results = await Promise.allSettled([
      commitEnterpriseGrant(request('one'), storage, () => 50),
      commitEnterpriseGrant(request('two', 150, 250), storage, () => 50),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(storage.grants).toHaveLength(1);
    expect(storage.audits).toHaveLength(1);
    expect(at(storage)).toBeDefined();
  });

  it('allows adjacent renewals', async () => {
    const storage = new LocalStorage();
    await commitEnterpriseGrant(request('first', 100, 200), storage, () => 50);
    const result = await commitEnterpriseGrant(request('renewal', 200, 300), storage, () => 150);
    expect(result.grant.effectiveFrom).toBe(200);
    expect(storage.grants).toHaveLength(2);
    expect(selectEntitlementAt(storage.grants, 'tenant-a', 'reviews', 200)).toEqual(result.grant);
  });

  it('rechecks revocation immediately before commit', async () => {
    const storage = new LocalStorage();
    storage.authority = {
      ...storage.authority,
      decision: { ...storage.authority.decision, allowed: false },
    };
    await expect(commitEnterpriseGrant(request('revoked'), storage, () => 50)).rejects.toThrow();
    expect(at(storage)).toBeUndefined();
    expect(storage.audits).toHaveLength(0);
  });

  it('rejects a grant that expires before the transaction clock sample', async () => {
    const storage = new LocalStorage();
    await expect(
      commitEnterpriseGrant(request('expired', 100, 200), storage, () => 200),
    ).rejects.toThrow();
    expect(at(storage)).toBeUndefined();
  });

  it('leaves no visible grant when paired audit persistence fails', async () => {
    const storage = new LocalStorage();
    storage.failCommit = true;
    await expect(
      commitEnterpriseGrant(request('audit-failure'), storage, () => 50),
    ).rejects.toThrow('audit storage failed');
    expect(at(storage)).toBeUndefined();
    expect(storage.grants).toHaveLength(0);
    expect(storage.audits).toHaveLength(0);
  });

  it('replays an exact request after a lost acknowledgement and rejects changed claims', async () => {
    const storage = new LocalStorage();
    const first = await commitEnterpriseGrant(request('retry'), storage, () => 50);
    const replay = await commitEnterpriseGrant(request('retry'), storage, () => 500);
    expect(replay.replayed).toBe(true);
    expect(replay.grant).toEqual(first.grant);
    expect(storage.grants).toHaveLength(1);
    expect(storage.audits).toHaveLength(1);
    await expect(
      commitEnterpriseGrant(
        { ...request('retry'), limits: { reviewUnits: 101 } },
        storage,
        () => 50,
      ),
    ).rejects.toThrow('different claims');
  });
});

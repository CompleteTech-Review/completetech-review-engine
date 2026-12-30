import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  commitMarketplaceDelivery,
  type MarketplaceAtomicStore,
  type MarketplaceCommit,
  type MarketplaceCommitResult,
  type MarketplaceScope,
  type MarketplaceSnapshot,
} from '../src/marketplace-delivery-commit.js';
import type { MarketplaceObservation } from '../src/marketplace-entitlement-change.js';

interface FixtureStep {
  readonly id: string;
  readonly expectedOperation: 'set' | 'schedule' | 'cancel_schedule' | 'end';
  readonly observation: MarketplaceObservation;
}
interface Fixture {
  readonly synthetic: true;
  readonly scope: MarketplaceScope;
  readonly planMappings: Readonly<Record<string, string>>;
  readonly steps: readonly FixtureStep[];
}
const fixture = (): Fixture =>
  JSON.parse(
    readFileSync(new URL('./fixtures/marketplace-actions.json', import.meta.url), 'utf8'),
  ) as Fixture;

class LocalStore implements MarketplaceAtomicStore {
  constructor(private readonly boundScope: MarketplaceScope) {}
  snapshot: MarketplaceSnapshot = {
    revision: 0,
    state: { current: null, pending: null, status: null },
    deliveries: {},
  };
  failNext = false;
  loseNextAck = false;
  beforeCommit?: (input: MarketplaceCommit) => Promise<void>;
  commits = 0;

  async read(_scope: MarketplaceScope): Promise<MarketplaceSnapshot> {
    this.assertScope(_scope);
    return structuredClone(this.snapshot);
  }

  async commit(input: MarketplaceCommit): Promise<MarketplaceCommitResult> {
    this.assertScope(input.scope);
    await this.beforeCommit?.(input);
    if (this.failNext) {
      this.failNext = false;
      throw new Error('simulated commit failure');
    }
    if (input.expectedRevision !== this.snapshot.revision) return { kind: 'conflict' };
    for (const [id, identity] of Object.entries(this.snapshot.deliveries)) {
      if (input.snapshot.deliveries[id] !== identity) return { kind: 'claim_mismatch' };
    }
    const added = Object.keys(input.snapshot.deliveries).filter(
      (id) => this.snapshot.deliveries[id] === undefined,
    );
    if (added.length !== 1) return { kind: 'claim_mismatch' };
    this.snapshot = { revision: this.snapshot.revision + 1, ...structuredClone(input.snapshot) };
    this.commits += 1;
    if (this.loseNextAck) {
      this.loseNextAck = false;
      throw new Error('simulated lost acknowledgement');
    }
    return { kind: 'committed', revision: this.snapshot.revision };
  }

  private assertScope(scope: MarketplaceScope): void {
    if (
      scope.tenantId !== this.boundScope.tenantId ||
      scope.billingAccountId !== this.boundScope.billingAccountId ||
      scope.subscriptionId !== this.boundScope.subscriptionId
    )
      throw new Error('local store scope mismatch');
  }
}

const deliver = (
  store: MarketplaceAtomicStore,
  f: Fixture,
  observation: MarketplaceObservation,
  maxRevisionConflicts?: number,
) =>
  commitMarketplaceDelivery({
    store,
    scope: f.scope,
    observation,
    planMappings: f.planMappings,
    ...(maxRevisionConflicts === undefined ? {} : { maxRevisionConflicts }),
  });

describe('atomic Marketplace delivery commit', () => {
  it('commits all five synthetic actions with their immutable delivery claims', async () => {
    const f = fixture();
    expect(f.synthetic).toBe(true);
    const store = new LocalStore(f.scope);
    for (const step of f.steps) {
      await expect(deliver(store, f, step.observation)).resolves.toMatchObject({ kind: 'applied' });
      expect(store.snapshot.deliveries[step.observation.deliveryId]).toContain(
        step.observation.action,
      );
    }
    expect(store.snapshot.revision).toBe(5);
    expect(store.snapshot.state).toEqual({
      current: {
        plan: 'starter',
        effectiveFrom:
          f.steps[3]!.observation.action === 'changed' ? f.steps[3]!.observation.effectiveAt : -1,
      },
      pending: null,
      status: 'cancelled',
    });
  });

  it('coalesces simultaneous identical redelivery into one state change', async () => {
    const f = fixture();
    const store = new LocalStore(f.scope);
    const [first, second] = await Promise.all([
      deliver(store, f, f.steps[0]!.observation),
      deliver(store, f, f.steps[0]!.observation),
    ]);
    expect([first.kind, second.kind].sort()).toEqual(['applied', 'replay']);
    expect(store.snapshot.revision).toBe(1);
    expect(store.commits).toBe(1);
  });

  it('rejects a changed claim under the same delivery ID without writing', async () => {
    const f = fixture();
    const store = new LocalStore(f.scope);
    const source = f.steps[0]!.observation;
    if (source.action !== 'purchased') throw new Error('fixture action mismatch');
    const original = source;
    await deliver(store, f, original);
    const before = structuredClone(store.snapshot);
    await expect(
      deliver(store, f, { ...original, action: 'purchased', planId: 'other-plan' }),
    ).rejects.toThrow('claim mismatch');
    expect(store.snapshot).toEqual(before);
  });

  it('rejects a subscription outside the independently supplied scope before storage access', async () => {
    const f = fixture();
    const store = new LocalStore(f.scope);
    const source = f.steps[0]!.observation;
    if (source.action !== 'purchased') throw new Error('fixture action mismatch');
    const observation = { ...source, subscriptionId: 'synthetic-other-sub' };
    await expect(deliver(store, f, observation)).rejects.toThrow('scope mismatch');
    expect(store.snapshot.revision).toBe(0);
  });

  it('leaves state untouched when commit fails before persistence', async () => {
    const f = fixture();
    const store = new LocalStore(f.scope);
    store.failNext = true;
    await expect(deliver(store, f, f.steps[0]!.observation)).rejects.toThrow(
      'simulated commit failure',
    );
    expect(store.snapshot.revision).toBe(0);
    expect(store.snapshot.deliveries).toEqual({});
  });

  it('recognizes an applied commit after its acknowledgement is lost', async () => {
    const f = fixture();
    const store = new LocalStore(f.scope);
    store.loseNextAck = true;
    await expect(deliver(store, f, f.steps[0]!.observation)).resolves.toMatchObject({
      kind: 'replay',
      revision: 1,
    });
    expect(store.commits).toBe(1);
  });

  it('recomputes after a revision conflict and rejects competing pending changes', async () => {
    const f = fixture();
    const store = new LocalStore(f.scope);
    await deliver(store, f, f.steps[0]!.observation);
    const pending = f.steps[1]!.observation;
    if (pending.action !== 'pending_change') throw new Error('fixture action mismatch');
    let raced = false;
    store.beforeCommit = async () => {
      if (raced) return;
      raced = true;
      const other = {
        ...pending,
        deliveryId: 'synthetic-competing-pending',
        changeId: 'synthetic-change-02',
      };
      await deliver(store, f, other);
    };
    await expect(deliver(store, f, pending)).rejects.toThrow('Invalid pending change');
    expect(store.snapshot.state.pending?.changeId).toBe('synthetic-change-02');
    expect(store.snapshot.deliveries[pending.deliveryId]).toBeUndefined();
  });

  it('stops after the configured number of revision conflicts', async () => {
    const f = fixture();
    const store = new LocalStore(f.scope);
    store.beforeCommit = async () => {
      store.snapshot = { ...store.snapshot, revision: store.snapshot.revision + 1 };
    };
    await expect(deliver(store, f, f.steps[0]!.observation, 1)).rejects.toThrow(
      'conflict limit exceeded',
    );
    expect(store.snapshot.deliveries).toEqual({});
  });
});

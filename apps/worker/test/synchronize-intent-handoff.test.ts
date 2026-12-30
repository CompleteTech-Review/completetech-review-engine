import { describe, expect, it } from 'vitest';
import {
  SynchronizeIntentHandoff,
  type SynchronizeAdmission,
  type SynchronizeIntentStore,
  type SynchronizeIntentTransaction,
} from '../src/synchronize-intent-handoff.js';
import type { SynchronizeRunIntent } from '../src/synchronize-recovery.js';
import type { SynchronizeObservation, SynchronizeState } from '../src/synchronize-window.js';

type Scope = Pick<SynchronizeObservation, 'tenant' | 'repository' | 'pullRequest'>;
type Row = { state?: SynchronizeState; intents: Map<string, SynchronizeRunIntent> };

function scopeKey(scope: Scope): string {
  return JSON.stringify([scope.tenant, scope.repository, scope.pullRequest]);
}

class TransactionFixture implements SynchronizeIntentStore {
  private readonly rows = new Map<string, Row>();

  seed(state: SynchronizeState, ...intents: SynchronizeRunIntent[]): void {
    const key = scopeKey(state.observation);
    const row: Row = this.rows.get(key) ?? { intents: new Map() };
    row.state = structuredClone(state);
    for (const intent of intents) row.intents.set(intent.key, structuredClone(intent));
    this.rows.set(key, row);
  }

  setState(state: SynchronizeState): void {
    const row = this.rows.get(scopeKey(state.observation));
    if (!row) throw new Error('fixture row missing');
    row.state = structuredClone(state);
  }

  async listIntents(): Promise<SynchronizeRunIntent[]> {
    return [...this.rows.values()].flatMap((row) =>
      [...row.intents.values()].map((intent) => structuredClone(intent)),
    );
  }

  async transact<T>(scope: Scope, operation: (tx: SynchronizeIntentTransaction) => T): Promise<T> {
    const row = this.rows.get(scopeKey(scope));
    return operation({
      getState: () => (row?.state ? structuredClone(row.state) : undefined),
      getIntent: (key) => {
        const intent = row?.intents.get(key);
        return intent ? structuredClone(intent) : undefined;
      },
    });
  }
}

class IdempotentAdmission implements SynchronizeAdmission {
  readonly accepted = new Map<string, SynchronizeObservation>();
  loseNextAcknowledgement = false;

  async admit(
    observation: SynchronizeObservation,
    idempotencyKey: string,
  ): Promise<'admitted' | 'reused'> {
    if (this.accepted.has(idempotencyKey)) return 'reused';
    this.accepted.set(idempotencyKey, structuredClone(observation));
    if (this.loseNextAcknowledgement) {
      this.loseNextAcknowledgement = false;
      throw new Error('acknowledgement lost');
    }
    return 'admitted';
  }
}

const observation = (
  pullRequest = 7,
  order = 11,
  head = 'head-a',
  tenant = 'tenant-a',
): SynchronizeObservation => ({ tenant, repository: 'repo-a', pullRequest, order, head });

function intentFor(value: SynchronizeObservation): SynchronizeRunIntent {
  return {
    key: JSON.stringify([
      value.tenant,
      value.repository,
      value.pullRequest,
      value.order,
      value.head,
    ]),
    observation: structuredClone(value),
    releasedAt: 100,
  };
}

function released(value: SynchronizeObservation): SynchronizeState {
  return { observation: structuredClone(value), deadline: 100, released: true };
}

describe('synchronize intent handoff', () => {
  it('admits duplicate drains once and reports confirmed reuse', async () => {
    const store = new TransactionFixture();
    const admission = new IdempotentAdmission();
    const value = observation();
    store.seed(released(value), intentFor(value));
    const firstDrain = new SynchronizeIntentHandoff(store, admission);
    const secondDrain = new SynchronizeIntentHandoff(store, admission);

    const results = await Promise.all([firstDrain.drain(), secondDrain.drain()]);

    expect(
      results
        .flat()
        .map(({ status }) => status)
        .sort(),
    ).toEqual(['admitted', 'reused']);
    expect(admission.accepted.size).toBe(1);
    expect([...admission.accepted.values()]).toEqual([value]);
  });

  it('recovers an acknowledgment lost after admission acceptance after restart', async () => {
    const store = new TransactionFixture();
    const admission = new IdempotentAdmission();
    const value = observation();
    store.seed(released(value), intentFor(value));
    admission.loseNextAcknowledgement = true;

    await expect(new SynchronizeIntentHandoff(store, admission).drain()).rejects.toThrow(
      'acknowledgement lost',
    );
    expect(await new SynchronizeIntentHandoff(store, admission).drain()).toEqual([
      { key: intentFor(value).key, status: 'reused' },
    ]);
  });

  it('does not admit an intent superseded before its atomic current-state check', async () => {
    const store = new TransactionFixture();
    const admission = new IdempotentAdmission();
    const old = observation(7, 11, 'old-head');
    const newer = observation(7, 12, 'new-head');
    store.seed(released(newer), intentFor(old));

    expect(await new SynchronizeIntentHandoff(store, admission).drain()).toEqual([
      { key: intentFor(old).key, status: 'stale' },
    ]);
    expect(admission.accepted.size).toBe(0);
  });

  it('rejects an intent stored under a different tenant or pull request scope', async () => {
    const store = new TransactionFixture();
    const admission = new IdempotentAdmission();
    const wrongTenant = observation(7, 11, 'head-a', 'tenant-b');
    const wrongPr = observation(8, 11, 'head-a');
    const actual = observation();
    store.seed(released(actual), intentFor(wrongTenant), intentFor(wrongPr));

    expect(await new SynchronizeIntentHandoff(store, admission).drain()).toEqual([
      { key: intentFor(wrongTenant).key, status: 'stale' },
      { key: intentFor(wrongPr).key, status: 'stale' },
    ]);
    expect(admission.accepted.size).toBe(0);
  });

  it('requires the exact stored intent key and a released current state', async () => {
    const store = new TransactionFixture();
    const admission = new IdempotentAdmission();
    const value = observation();
    const malformed = { ...intentFor(value), key: 'wrong-key' };
    store.seed({ ...released(value), released: false }, malformed);

    expect(await new SynchronizeIntentHandoff(store, admission).drain()).toEqual([
      { key: 'wrong-key', status: 'stale' },
    ]);
    expect(admission.accepted.size).toBe(0);
  });
});

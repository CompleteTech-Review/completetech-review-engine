import { describe, expect, it } from 'vitest';
import {
  compareLedgerReplay,
  createLedgerPosting,
  reconcileLedgerPostings,
  type LedgerLeg,
  type LedgerMovement,
} from '@ctr/core';
import { planReviewRetry, type ReviewWriteReceipt } from '../src/review-retry-plan.js';

interface Operation {
  readonly id: string;
  readonly tenantId: string;
  readonly key: string;
  readonly amount: bigint;
  readonly reviewKey: string;
  readonly writeKey: string;
  readonly reviewId: number;
}

type Delivery =
  | { readonly kind: 'webhook'; readonly id: string }
  | { readonly kind: 'provider-completion'; readonly id: string };

interface RetainedState {
  readonly receipts: Map<string, ReviewWriteReceipt>;
  readonly ledgerLegs: Map<string, LedgerLeg[]>;
}

const head = 'a'.repeat(40);
const keyOf = (tenantId: string, key: string) => `${tenantId}\0${key}`;

function movement(operation: Operation): LedgerMovement {
  return {
    tenantId: operation.tenantId,
    key: operation.key,
    debitAccount: 'review-units',
    creditAccount: 'provider-clearing',
    units: operation.amount,
  };
}

function retainMovement(ledgerLegs: Map<string, LedgerLeg[]>, requested: LedgerMovement): number {
  const ledgerKey = keyOf(requested.tenantId, requested.key);
  const retainedLegs = ledgerLegs.get(ledgerKey);
  if (retainedLegs) {
    if (!compareLedgerReplay(requested, retainedLegs))
      throw new Error(`Changed movement refused for ${ledgerKey}`);
    return 0;
  }
  const posting = createLedgerPosting(requested);
  ledgerLegs.set(ledgerKey, posting);
  return posting.filter((leg) => leg.units < 0n).length;
}

class ReplayProcess {
  reviewDispatches = 0;
  debitLegsCreated = 0;
  private readonly uncertainWrites = new Set<string>();

  constructor(
    private readonly retained: RetainedState,
    private readonly associations: ReadonlyMap<string, string>,
    private readonly operations: ReadonlyMap<string, Operation>,
    private readonly clock: () => number,
  ) {}

  deliver(delivery: Delivery): void {
    const operationId = this.associations.get(`${delivery.kind}:${delivery.id}`);
    if (!operationId)
      throw new Error(`No explicit operation association for ${delivery.kind}:${delivery.id}`);
    const operation = this.operations.get(operationId);
    if (!operation) throw new Error(`Unknown operation association: ${operationId}`);

    if (delivery.kind === 'webhook') this.handleWebhook(operation);
    else this.handleProviderCompletion(operation);
  }

  private handleWebhook(operation: Operation): void {
    const receiptKey = keyOf(operation.tenantId, operation.reviewKey);
    const retainedReceipt = this.retained.receipts.get(receiptKey);
    const idempotency = keyOf(operation.tenantId, operation.writeKey);
    const observation = retainedReceipt
      ? {
          kind: 'completed' as const,
          reviewKey: operation.reviewKey,
          writeKey: operation.writeKey,
          receipt: retainedReceipt,
        }
      : this.uncertainWrites.has(idempotency)
        ? { kind: 'unknown' as const, reviewKey: operation.reviewKey, writeKey: operation.writeKey }
        : {
            kind: 'absent' as const,
            reviewKey: operation.reviewKey,
            writeKey: operation.writeKey,
            retryAfter: operation.id === 'retry-after' ? 200 : 100,
          };

    const plan = planReviewRetry({
      reviewKey: operation.reviewKey,
      writeKey: operation.writeKey,
      headSha: head,
      currentHeadSha: head,
      authorized: true,
      observation,
      now: this.clock(),
    });
    if (!plan.dispatch) return;

    this.reviewDispatches += 1;
    if (operation.id === 'uncertain') this.uncertainWrites.add(idempotency);
    else this.retainReceipt(operation);
  }

  private handleProviderCompletion(operation: Operation): void {
    const receiptKey = keyOf(operation.tenantId, operation.reviewKey);
    if (!this.retained.receipts.has(receiptKey)) {
      const accepted = planReviewRetry({
        reviewKey: operation.reviewKey,
        writeKey: operation.writeKey,
        headSha: head,
        currentHeadSha: head,
        authorized: true,
        now: this.clock(),
        observation: {
          kind: 'accepted',
          reviewKey: operation.reviewKey,
          writeKey: operation.writeKey,
          reviewId: operation.reviewId,
          headSha: head,
          bodyDigest: `sha256:${operation.id}`,
        },
      });
      if (accepted.action !== 'return-receipt')
        throw new Error('Expected confirmed review receipt');
      this.retained.receipts.set(receiptKey, accepted.receipt);
    } else {
      const replay = planReviewRetry({
        reviewKey: operation.reviewKey,
        writeKey: operation.writeKey,
        headSha: head,
        currentHeadSha: head,
        authorized: true,
        now: this.clock(),
        observation: {
          kind: 'completed',
          reviewKey: operation.reviewKey,
          writeKey: operation.writeKey,
          receipt: this.retained.receipts.get(receiptKey)!,
        },
      });
      expect(replay.dispatch).toBe(false);
    }

    this.debitLegsCreated += retainMovement(this.retained.ledgerLegs, movement(operation));
  }

  private retainReceipt(operation: Operation): void {
    this.retained.receipts.set(keyOf(operation.tenantId, operation.reviewKey), {
      reviewKey: operation.reviewKey,
      writeKey: operation.writeKey,
      state: 'completed',
      reviewId: operation.reviewId,
      headSha: head,
      bodyDigest: `sha256:${operation.id}`,
    });
  }
}

describe('review and ledger event replay', () => {
  it('deduplicates reordered deliveries across process replacement with tenant-scoped keys', () => {
    const operations: Operation[] = [
      {
        id: 'uncertain',
        tenantId: 'tenant-a',
        key: 'same-key',
        amount: 12000n,
        reviewKey: 'review:same-key',
        writeKey: `ctr:1:${'a'.repeat(64)}`,
        reviewId: 41,
      },
      {
        id: 'retry-after',
        tenantId: 'tenant-b',
        key: 'same-key',
        amount: 7000n,
        reviewKey: 'review:same-key',
        writeKey: `ctr:1:${'b'.repeat(64)}`,
        reviewId: 42,
      },
    ];
    const byId = new Map(operations.map((operation) => [operation.id, operation]));
    const associations = new Map([
      ['webhook:hook-a', 'uncertain'],
      ['provider-completion:complete-a', 'uncertain'],
      ['webhook:hook-b', 'retry-after'],
      ['provider-completion:complete-b', 'retry-after'],
    ]);
    const retained: RetainedState = { receipts: new Map(), ledgerLegs: new Map() };
    let now = 100;
    const firstProcess = new ReplayProcess(retained, associations, byId, () => now);

    firstProcess.deliver({ kind: 'webhook', id: 'hook-a' });
    firstProcess.deliver({ kind: 'webhook', id: 'hook-a' });
    expect(firstProcess.reviewDispatches).toBe(1);
    firstProcess.deliver({ kind: 'provider-completion', id: 'complete-a' });
    firstProcess.deliver({ kind: 'webhook', id: 'hook-b' });
    expect(firstProcess.reviewDispatches).toBe(1);
    expect(firstProcess.debitLegsCreated).toBe(1);

    now = 200;
    firstProcess.deliver({ kind: 'webhook', id: 'hook-b' });
    expect(firstProcess.reviewDispatches).toBe(2);
    expect(firstProcess.debitLegsCreated).toBe(1);
    firstProcess.deliver({ kind: 'provider-completion', id: 'complete-b' });
    expect(firstProcess.debitLegsCreated).toBe(2);

    const replacement = new ReplayProcess(retained, associations, byId, () => now);
    replacement.deliver({ kind: 'provider-completion', id: 'complete-a' });
    replacement.deliver({ kind: 'webhook', id: 'hook-a' });
    replacement.deliver({ kind: 'webhook', id: 'hook-b' });
    replacement.deliver({ kind: 'provider-completion', id: 'complete-b' });
    expect(replacement.reviewDispatches).toBe(0);
    expect(replacement.debitLegsCreated).toBe(0);
    expect(firstProcess.reviewDispatches + replacement.reviewDispatches).toBe(2);
    expect(firstProcess.debitLegsCreated + replacement.debitLegsCreated).toBe(2);
    expect([...retained.receipts.keys()].sort()).toEqual([
      keyOf('tenant-a', 'review:same-key'),
      keyOf('tenant-b', 'review:same-key'),
    ]);
    expect([...retained.ledgerLegs.values()].flat().filter((leg) => leg.units < 0n)).toHaveLength(
      2,
    );
    expect(reconcileLedgerPostings([...retained.ledgerLegs.values()].flat())).toEqual([]);
    for (const operation of operations) {
      const legs = retained.ledgerLegs.get(keyOf(operation.tenantId, operation.key));
      expect(legs).toBeDefined();
      expect(compareLedgerReplay(movement(operation), legs!)).toBe(true);
    }
  });

  it('refuses a changed amount for a retained tenant and movement key', () => {
    const original: LedgerMovement = {
      tenantId: 'tenant-a',
      key: 'same-key',
      debitAccount: 'review-units',
      creditAccount: 'provider-clearing',
      units: 12000n,
    };
    const ledgerLegs = new Map<string, LedgerLeg[]>();
    expect(retainMovement(ledgerLegs, original)).toBe(1);
    expect(() => retainMovement(ledgerLegs, { ...original, units: 12001n })).toThrow(
      /Changed movement refused/,
    );
    const retained = ledgerLegs.get(keyOf(original.tenantId, original.key))!;
    expect(retained.filter((leg) => leg.units < 0n)).toHaveLength(1);
    expect(reconcileLedgerPostings(retained)).toEqual([]);
  });
});

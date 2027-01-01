import { describe, expect, it } from 'vitest';
import { assessLedgerMismatch } from '../src/ledger-mismatch-hold.js';
import { createLedgerPosting } from '../src/ledger-postings.js';
import {
  explainLedgerBalancedDiscrepancies,
  type LedgerBalancedDiscrepancyInput,
  type LedgerSnapshot,
} from '../src/ledger-balanced-discrepancies.js';

const movement = (key: string, debitAccount: string, creditAccount: string, units: bigint) =>
  createLedgerPosting({ tenantId: 'tenant-a', key, debitAccount, creditAccount, units });
const snapshot = (entries: readonly unknown[], complete = true): LedgerSnapshot => ({
  complete,
  entries,
});
const input = (
  ledger: readonly unknown[],
  source: readonly unknown[],
): LedgerBalancedDiscrepancyInput => ({
  tenantId: 'tenant-a',
  ledger: snapshot(ledger),
  source: snapshot(source),
});

function expectHoldAgreement(request: LedgerBalancedDiscrepancyInput): void {
  const explanation = explainLedgerBalancedDiscrepancies(request);
  const decision = assessLedgerMismatch({ ...request, previousHold: false });
  if (explanation.observation === 'unavailable') return;
  expect(explanation.observation).toBe(decision.observation);
  expect(decision.hold).toBe(explanation.observation === 'mismatch');
}

describe('balanced ledger discrepancy explanations', () => {
  it('reports clean matching snapshots regardless of row order and checks the hold decision', () => {
    const one = movement('one', 'reserve', 'customer', 10n);
    const two = movement('two', 'fees', 'platform', 20n);
    const request = input([...one, ...two], [...two].reverse().concat([...one].reverse()));
    expect(explainLedgerBalancedDiscrepancies(request)).toEqual({
      observation: 'clean',
      discrepancies: [],
    });
    expectHoldAgreement(request);
  });

  it('reports source-only and ledger-only movements', () => {
    const request = input(
      movement('ledger-only', 'a', 'b', 1n),
      movement('source-only', 'c', 'd', 2n),
    );
    expect(explainLedgerBalancedDiscrepancies(request)).toEqual({
      observation: 'mismatch',
      discrepancies: [
        {
          key: 'ledger-only',
          kinds: ['ledger_only'],
          ledger: { debitAccount: 'a', creditAccount: 'b', units: 1n },
          source: null,
        },
        {
          key: 'source-only',
          kinds: ['source_only'],
          ledger: null,
          source: { debitAccount: 'c', creditAccount: 'd', units: 2n },
        },
      ],
    });
    expectHoldAgreement(request);
  });

  it('retains account substitution and amount drift at once, with exact bigint values', () => {
    const request = input(
      movement('changed', 'old-debit', 'old-credit', 900719925474099312345n),
      movement('changed', 'new-debit', 'new-credit', 900719925474099312346n),
    );
    expect(explainLedgerBalancedDiscrepancies(request)).toEqual({
      observation: 'mismatch',
      discrepancies: [
        {
          key: 'changed',
          kinds: ['account_substitution', 'amount_drift'],
          ledger: {
            debitAccount: 'old-debit',
            creditAccount: 'old-credit',
            units: 900719925474099312345n,
          },
          source: {
            debitAccount: 'new-debit',
            creditAccount: 'new-credit',
            units: 900719925474099312346n,
          },
        },
      ],
    });
    expectHoldAgreement(request);
  });

  it('reports reversed direction independently from amount drift', () => {
    const request = input(
      movement('reversed', 'debit', 'credit', 8n),
      movement('reversed', 'credit', 'debit', 9n),
    );
    expect(explainLedgerBalancedDiscrepancies(request).discrepancies[0]?.kinds).toEqual([
      'reversed_direction',
      'amount_drift',
    ]);
    expectHoldAgreement(request);
  });

  it('keeps separate offsetting amount changes and catches net-zero substitutions', () => {
    const ledger = [...movement('a', 'x', 'y', 100n), ...movement('b', 'x', 'y', 200n)];
    const source = [...movement('a', 'x', 'y', 110n), ...movement('b', 'x', 'y', 190n)];
    const amountRequest = input(ledger, source);
    expect(
      explainLedgerBalancedDiscrepancies(amountRequest).discrepancies.map((item) => [
        item.key,
        item.kinds,
      ]),
    ).toEqual([
      ['a', ['amount_drift']],
      ['b', ['amount_drift']],
    ]);
    expectHoldAgreement(amountRequest);

    const substitutionRequest = input(
      [...movement('a', 'old', 'y', 7n), ...movement('b', 'x', 'y', 11n)],
      [...movement('a', 'new', 'y', 7n), ...movement('b', 'x', 'y', 11n)],
    );
    expect(
      explainLedgerBalancedDiscrepancies(substitutionRequest).discrepancies.map(
        (item) => item.kinds,
      ),
    ).toEqual([['account_substitution']]);
    expectHoldAgreement(substitutionRequest);
  });

  it('refuses incomplete, mixed-tenant, malformed, and duplicate-leg snapshots', () => {
    const pair = movement('one', 'a', 'b', 5n);
    const unavailable = (request: LedgerBalancedDiscrepancyInput) =>
      expect(explainLedgerBalancedDiscrepancies(request).observation).toBe('unavailable');
    unavailable({ ...input(pair, pair), ledger: snapshot(pair, false) });
    unavailable(input([...pair, { ...pair[0], tenantId: 'tenant-b', key: 'other' }], pair));
    unavailable(input([...pair, { ...pair[0], units: '5' }], pair));
    unavailable(input([...pair, pair[0]], pair));
    unavailable(input([pair[0], { ...pair[1], account: pair[0]!.account }], pair));
  });
});

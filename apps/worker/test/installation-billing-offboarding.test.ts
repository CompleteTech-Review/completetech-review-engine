import { describe, expect, it } from 'vitest';
import {
  decideInstallationBillingOffboarding,
  type BillingAssociation,
  type InstallationBinding,
  type InstallationObservation,
  type RetentionEvidence,
} from '../src/installation-billing-offboarding.js';

const binding: InstallationBinding = {
  tenantId: 'tenant-1',
  installationId: 'install-1',
  accountId: 'org-1',
  accountName: 'Old Org',
  appId: 'app-1',
  revision: '12',
  state: 'active',
};
const observation: InstallationObservation = {
  installationId: 'install-1',
  accountId: 'org-1',
  accountName: 'Old Org',
  appId: 'app-1',
  bindingRevision: '12',
  state: 'deleted',
};
const billing: BillingAssociation = {
  tenantId: 'tenant-1',
  installationId: 'install-1',
  accountId: 'org-1',
  payerId: 'payer-1',
};
const clearRetention: RetentionEvidence = {
  legalHold: false,
  unresolvedBillingDispute: false,
  evidenceComplete: true,
};
const decide = (
  nextObservation = observation,
  options: {
    binding?: InstallationBinding;
    billing?: BillingAssociation;
    retention?: RetentionEvidence;
  } = {},
) =>
  decideInstallationBillingOffboarding({
    binding: options.binding ?? binding,
    observation: nextObservation,
    billing: options.billing ?? billing,
    retention: options.retention ?? clearRetention,
  });

describe('installation billing offboarding decision', () => {
  it.each([
    ['verified deletion', observation, 'deleted'],
    [
      'confirmed organization transfer',
      { ...observation, state: 'active' as const, accountId: 'org-2', accountName: 'New Org' },
      'transferred',
    ],
  ])(
    'stops the old binding and proposes scoped payer reconciliation for %s',
    (_label, seen, kind) => {
      const result = decide(seen as InstallationObservation);
      expect(result).toMatchObject({
        outcome: 'offboarding',
        kind,
        stopOldBinding: true,
        payerReconciliation: { payerId: 'payer-1', status: 'proposed' },
        entitlementsMoved: false,
        recordsDeleted: false,
      });
      expect(result.retention).toMatchObject({
        status: 'review',
        minimumRetentionYears: 7,
        archiveBeforePurge: true,
      });
    },
  );

  it.each([
    [observation, 'deleted'],
    [
      { ...observation, state: 'active' as const, accountId: 'org-2', accountName: 'New Org' },
      'transferred',
    ],
  ])('keeps repeated %s reconciliation proposals on one transition key', (seen, kind) => {
    const first = decide(seen as InstallationObservation);
    const replay = decide(seen as InstallationObservation);
    expect(replay.payerReconciliation?.transitionKey).toBe(
      first.payerReconciliation?.transitionKey,
    );
    expect(first.payerReconciliation?.transitionKey).toBe(
      `installation-offboarding:install-1:12:${kind}`,
    );
  });

  it('rejects a stale observation revision after reinstall without proposing reconciliation', () => {
    const result = decide({ ...observation, bindingRevision: '11' });
    expect(result).toMatchObject({ outcome: 'stale_revision', stopOldBinding: true });
    expect(result.payerReconciliation).toBeUndefined();
  });

  it('treats a same-owner rename as an active binding', () => {
    const result = decide({
      ...observation,
      state: 'active',
      accountName: 'Renamed Org',
    });
    expect(result).toMatchObject({ outcome: 'renamed', stopOldBinding: false });
    expect(result.payerReconciliation).toBeUndefined();
  });

  it('does not attach an unrelated installation billing association', () => {
    const result = decide(observation, {
      billing: { ...billing, installationId: 'other-installation' },
    });
    expect(result.outcome).toBe('offboarding');
    expect(result.payerReconciliation).toBeUndefined();
  });

  it('carries an unresolved billing dispute forward as a retention hold', () => {
    const result = decide(observation, {
      retention: { ...clearRetention, unresolvedBillingDispute: true },
    });
    expect(result.retention).toMatchObject({
      status: 'held',
      reasons: ['billing_dispute'],
      archiveBeforePurge: true,
    });
    expect(result.recordsDeleted).toBe(false);
  });

  it('distinguishes suspension and ambiguous ownership from offboarding', () => {
    expect(decide({ ...observation, state: 'suspended' }).outcome).toBe('suspended');
    expect(
      decide({
        installationId: observation.installationId,
        accountId: null,
        appId: observation.appId,
        bindingRevision: observation.bindingRevision,
        state: 'active',
      }).outcome,
    ).toBe('ambiguous');
  });

  it('requires exact binding and app identity before classifying an observation', () => {
    expect(decide({ ...observation, installationId: 'different' }).outcome).toBe('stale_revision');
    expect(decide({ ...observation, appId: 'different' }).outcome).toBe('stale_revision');
  });

  it('honors legal holds and incomplete retention evidence', () => {
    const result = decide(observation, {
      retention: { legalHold: true, unresolvedBillingDispute: false, evidenceComplete: false },
    });
    expect(result.retention).toMatchObject({
      status: 'held',
      reasons: ['legal_hold', 'incomplete_evidence'],
    });
  });
});

export type InstallationState = 'active' | 'suspended' | 'deleted';

export interface InstallationBinding {
  readonly tenantId: string;
  readonly installationId: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly appId: string;
  readonly revision: string;
  readonly state: InstallationState;
}

export interface InstallationObservation {
  readonly installationId: string;
  readonly accountId: string | null;
  readonly appId: string;
  /** Revision of the binding against which this authoritative observation was acquired. */
  readonly bindingRevision: string;
  readonly state: InstallationState;
  readonly accountName?: string;
}

export interface BillingAssociation {
  readonly tenantId: string;
  readonly installationId: string;
  readonly accountId: string;
  readonly payerId: string;
}

export interface RetentionEvidence {
  readonly legalHold: boolean;
  readonly unresolvedBillingDispute: boolean;
  readonly evidenceComplete: boolean;
}

export type OffboardingKind = 'deleted' | 'transferred';

export interface OffboardingDecision {
  readonly outcome:
    'offboarding' | 'unchanged' | 'suspended' | 'renamed' | 'ambiguous' | 'stale_revision';
  readonly kind?: OffboardingKind;
  readonly stopOldBinding: boolean;
  readonly payerReconciliation?: Readonly<{
    payerId: string;
    transitionKey: string;
    status: 'proposed';
  }>;
  readonly retention: Readonly<{
    status: 'review' | 'held' | 'unresolved';
    reasons: readonly ('legal_hold' | 'billing_dispute' | 'incomplete_evidence')[];
    minimumRetentionYears: 7;
    archiveBeforePurge: true;
  }>;
  readonly entitlementsMoved: false;
  readonly recordsDeleted: false;
}

const REVISION = /^(?:0|[1-9][0-9]{0,18})$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function sameBillingScope(binding: InstallationBinding, billing: BillingAssociation): boolean {
  return (
    billing.tenantId === binding.tenantId &&
    billing.installationId === binding.installationId &&
    billing.accountId === binding.accountId &&
    SAFE_ID.test(billing.payerId)
  );
}

/**
 * Classifies an authoritative installation observation without performing any
 * billing, entitlement, execution, or retention side effects.
 */
export function decideInstallationBillingOffboarding(input: {
  readonly binding: InstallationBinding;
  readonly observation: InstallationObservation;
  readonly billing?: BillingAssociation;
  readonly retention: RetentionEvidence;
}): OffboardingDecision {
  const { binding, observation, retention } = input;
  const reasons = [
    ...(retention.legalHold ? (['legal_hold'] as const) : []),
    ...(retention.unresolvedBillingDispute ? (['billing_dispute'] as const) : []),
    ...(!retention.evidenceComplete ? (['incomplete_evidence'] as const) : []),
  ];
  const retentionDecision = {
    status: reasons.length ? ('held' as const) : ('review' as const),
    reasons,
    minimumRetentionYears: 7 as const,
    archiveBeforePurge: true as const,
  };
  const result = (
    outcome: OffboardingDecision['outcome'],
    stopOldBinding: boolean,
    kind?: OffboardingKind,
    payerReconciliation?: OffboardingDecision['payerReconciliation'],
  ): OffboardingDecision => ({
    outcome,
    ...(kind ? { kind } : {}),
    stopOldBinding,
    ...(payerReconciliation ? { payerReconciliation } : {}),
    retention: retentionDecision,
    entitlementsMoved: false,
    recordsDeleted: false,
  });

  if (
    !REVISION.test(binding.revision) ||
    observation.bindingRevision !== binding.revision ||
    observation.installationId !== binding.installationId ||
    observation.appId !== binding.appId
  )
    return result('stale_revision', true);

  if (observation.state === 'suspended') return result('suspended', true);
  if (observation.state === 'active') {
    if (!observation.accountId) return result('ambiguous', true);
    if (observation.accountId !== binding.accountId) {
      return offboarding('transferred');
    }
    if (observation.accountName && observation.accountName !== binding.accountName)
      return result('renamed', false);
    return result('unchanged', false);
  }
  if (observation.state === 'deleted') return offboarding('deleted');
  return result('ambiguous', true);

  function offboarding(kind: OffboardingKind): OffboardingDecision {
    const scoped =
      input.billing && sameBillingScope(binding, input.billing) ? input.billing : undefined;
    const transitionKey = scoped
      ? `installation-offboarding:${JSON.stringify([binding.tenantId, binding.installationId, binding.accountId, binding.appId, binding.revision, kind, scoped.payerId])}`
      : undefined;
    return result(
      'offboarding',
      true,
      kind,
      scoped && transitionKey
        ? { payerId: scoped.payerId, transitionKey, status: 'proposed' }
        : undefined,
    );
  }
}

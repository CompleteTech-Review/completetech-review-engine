import { assessSubscriptionOwnership, type BillingClaim } from '@ctr/core';

export interface InstallationLinkRequest {
  readonly channel: string;
  readonly subscriptionId: string;
  readonly tenantId: string;
  readonly accountId: string;
  readonly installationId: string;
  readonly installerActorId: string;
  readonly payerId: string;
}

/** Trusted identity observation. `current` must be established by the caller at each check. */
export interface InstallerAuthorization {
  readonly trusted: boolean;
  readonly current: boolean;
  readonly actorId: string;
  readonly accountId: string;
  readonly installationId: string;
}

export interface PayerAuthorityObservation {
  readonly verified: boolean;
  readonly accountId: string;
  readonly payerId: string;
}

export interface InstallationPayerLinkPorts {
  /** Refresh user authorization against the provider's current permission snapshot. */
  currentInstallerAuthorization(request: InstallationLinkRequest): Promise<InstallerAuthorization>;
  /** Verify payer authority from a trusted upstream source, never from redirect parameters. */
  verifyPayerAuthority(request: InstallationLinkRequest): Promise<PayerAuthorityObservation>;
  /** Complete, fresh, normalized snapshot across all tenants for this subscription. */
  subscriptionClaims(request: InstallationLinkRequest): Promise<{
    readonly claims: readonly BillingClaim[];
    readonly complete: boolean;
  }>;
  /** Atomically insert or compare the unique installation link. */
  persistAtomically(
    proposal: InstallationPayerLinkProposal,
  ): Promise<'inserted' | 'matching' | 'conflict'>;
}

export interface InstallationPayerLinkProposal {
  readonly tenantId: string;
  readonly accountId: string;
  readonly installationId: string;
  readonly channel: string;
  readonly subscriptionId: string;
  readonly payerId: string;
}

export type InstallationPayerLinkResult =
  | { readonly status: 'linked'; readonly proposal: InstallationPayerLinkProposal }
  | { readonly status: 'replay'; readonly proposal: InstallationPayerLinkProposal }
  | { readonly status: 'quarantined'; readonly reason: 'conflicting_claims' | 'incomplete_history' }
  | {
      readonly status: 'refused';
      readonly reason:
        | 'invalid_evidence'
        | 'authorization_unavailable'
        | 'payer_unverified'
        | 'ownership_unavailable';
    };

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

function authorizationMatches(
  evidence: InstallerAuthorization,
  request: InstallationLinkRequest,
): boolean {
  return (
    !!evidence &&
    evidence.trusted === true &&
    evidence.current === true &&
    validId(evidence.actorId) &&
    evidence.actorId === request.installerActorId &&
    evidence.accountId === request.accountId &&
    evidence.installationId === request.installationId
  );
}

/** Decide and atomically persist an authorized installation to payer association. */
export async function linkInstallationToPayer(
  request: InstallationLinkRequest,
  ports: InstallationPayerLinkPorts,
): Promise<InstallationPayerLinkResult> {
  if (
    !request ||
    !validId(request.channel) ||
    !validId(request.subscriptionId) ||
    !validId(request.tenantId) ||
    !validId(request.accountId) ||
    !validId(request.installationId) ||
    !validId(request.installerActorId) ||
    !validId(request.payerId)
  )
    return { status: 'refused', reason: 'invalid_evidence' };

  let authorization: InstallerAuthorization;
  try {
    authorization = await ports.currentInstallerAuthorization(request);
  } catch {
    return { status: 'refused', reason: 'authorization_unavailable' };
  }
  if (!authorizationMatches(authorization, request))
    return { status: 'refused', reason: 'authorization_unavailable' };

  let payer: PayerAuthorityObservation;
  try {
    payer = await ports.verifyPayerAuthority(request);
  } catch {
    return { status: 'refused', reason: 'payer_unverified' };
  }
  if (
    !payer ||
    payer.verified !== true ||
    payer.accountId !== request.accountId ||
    payer.payerId !== request.payerId
  )
    return { status: 'refused', reason: 'payer_unverified' };

  let snapshot: Awaited<ReturnType<InstallationPayerLinkPorts['subscriptionClaims']>>;
  try {
    snapshot = await ports.subscriptionClaims(request);
  } catch {
    return { status: 'refused', reason: 'ownership_unavailable' };
  }
  if (!snapshot || !Array.isArray(snapshot.claims) || typeof snapshot.complete !== 'boolean')
    return { status: 'refused', reason: 'ownership_unavailable' };

  const candidate: BillingClaim = {
    channel: request.channel,
    subscriptionId: request.subscriptionId,
    payerId: request.payerId,
    accountId: request.accountId,
    tenantId: request.tenantId,
  };
  const ownership = assessSubscriptionOwnership({
    scope: {
      channel: request.channel,
      subscriptionId: request.subscriptionId,
      tenantId: request.tenantId,
    },
    claims: [candidate, ...snapshot.claims],
    complete: snapshot.complete,
  });
  if (ownership.status === 'quarantine') return { status: 'quarantined', reason: ownership.reason };
  if (ownership.status !== 'unambiguous')
    return { status: 'refused', reason: 'ownership_unavailable' };

  const proposal: InstallationPayerLinkProposal = {
    tenantId: request.tenantId,
    accountId: request.accountId,
    installationId: request.installationId,
    channel: request.channel,
    subscriptionId: request.subscriptionId,
    payerId: request.payerId,
  };
  // Permission can change while the claims snapshot is read; refresh immediately before write.
  try {
    authorization = await ports.currentInstallerAuthorization(request);
  } catch {
    return { status: 'refused', reason: 'authorization_unavailable' };
  }
  if (!authorizationMatches(authorization, request))
    return { status: 'refused', reason: 'authorization_unavailable' };

  let persisted: 'inserted' | 'matching' | 'conflict';
  try {
    persisted = await ports.persistAtomically(proposal);
  } catch {
    return { status: 'refused', reason: 'ownership_unavailable' };
  }
  if (persisted === 'conflict') return { status: 'quarantined', reason: 'conflicting_claims' };
  if (persisted === 'matching') return { status: 'replay', proposal };
  if (persisted === 'inserted') return { status: 'linked', proposal };
  return { status: 'refused', reason: 'ownership_unavailable' };
}

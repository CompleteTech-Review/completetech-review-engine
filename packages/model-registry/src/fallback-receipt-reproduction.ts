import type { RegistryModelReference } from '@ctr/db';
import {
  decideFallbackSubstitution,
  snapshotModelReference,
  type FallbackModelSnapshot,
} from './fallback-list.js';
import type {
  FallbackDecisionIdentity,
  FallbackDecisionReceipt,
  FallbackListRevision,
  VersionedFallbackList,
} from './fallback-receipt.js';

type Constraints = Parameters<typeof decideFallbackSubstitution>[0];

export interface FallbackReceiptReproductionInput {
  /** Identity independently established by the caller for this replay request. */
  readonly expectedIdentity: Readonly<FallbackDecisionIdentity>;
  readonly receipt: Readonly<FallbackDecisionReceipt>;
  readonly snapshot: readonly FallbackModelSnapshot[];
  readonly blockedProviders: Constraints['blockedProviders'];
  readonly blockedModels: Constraints['blockedModels'];
  readonly otherReviewerFingerprints: readonly string[];
}

export interface FallbackHistoryPort {
  /** Reads the independently retained exact revision; null means it is unavailable. */
  readList(
    tenantId: string,
    reference: Readonly<FallbackListRevision>,
  ): Promise<VersionedFallbackList | null>;
}

export type FallbackReceiptReproductionResult =
  | { readonly outcome: 'reproduced' }
  | { readonly outcome: 'unavailable_revision' }
  | { readonly outcome: 'contradictory_decision' };

const sameReference = (left: RegistryModelReference, right: RegistryModelReference): boolean =>
  left.modelId === right.modelId && left.modelVersion === right.modelVersion;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validIdentityPart = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200 && value === value.trim();

function sameIdentity(
  left: Readonly<FallbackDecisionIdentity>,
  right: Readonly<FallbackDecisionIdentity>,
): boolean {
  return (
    left.tenantId === right.tenantId &&
    left.runId === right.runId &&
    left.stage === right.stage &&
    left.decisionId === right.decisionId
  );
}

/** Recomputes a receipt from retained inputs without recording or invoking a provider. */
export async function reproduceFallbackDecision(
  input: FallbackReceiptReproductionInput,
  history: FallbackHistoryPort,
): Promise<FallbackReceiptReproductionResult> {
  let identity: FallbackDecisionIdentity;
  let receipt: FallbackDecisionReceipt;
  let listPin: Readonly<FallbackListRevision>;
  let snapshot: readonly FallbackModelSnapshot[];
  let blockedProviders: Constraints['blockedProviders'];
  let blockedModels: Constraints['blockedModels'];
  let otherReviewerFingerprints: readonly string[];
  try {
    identity = Object.freeze({ ...input.expectedIdentity });
    receipt = structuredClone(input.receipt);
    listPin = Object.freeze({ ...receipt.listPin });
    snapshot = structuredClone(input.snapshot).map((item) =>
      Object.freeze({ ...item, reference: snapshotModelReference(item.reference) }),
    );
    blockedProviders = Object.freeze([...input.blockedProviders]);
    blockedModels = Object.freeze(input.blockedModels.map(snapshotModelReference));
    otherReviewerFingerprints = Object.freeze([...input.otherReviewerFingerprints]);
  } catch {
    return { outcome: 'contradictory_decision' };
  }

  if (
    !UUID.test(identity.tenantId) ||
    !validIdentityPart(identity.runId) ||
    !validIdentityPart(identity.stage) ||
    !validIdentityPart(identity.decisionId) ||
    !sameIdentity(identity, receipt) ||
    !UUID.test(listPin.id) ||
    !Number.isSafeInteger(listPin.version) ||
    listPin.version < 1
  )
    return { outcome: 'contradictory_decision' };

  let list: VersionedFallbackList | null;
  try {
    list = await history.readList(identity.tenantId, listPin);
  } catch {
    return { outcome: 'unavailable_revision' };
  }
  if (!list || list.id !== listPin.id || list.version !== listPin.version)
    return { outcome: 'unavailable_revision' };

  try {
    const decision = decideFallbackSubstitution({
      approved: list.members.map(snapshotModelReference),
      snapshot,
      blockedProviders,
      blockedModels,
      otherReviewerFingerprints,
    });
    if (decision.outcome !== 'substituted') return { outcome: 'contradictory_decision' };
    if (
      !sameReference(decision.selected, receipt.selected) ||
      decision.providerFingerprint !== receipt.providerFingerprint ||
      decision.rejected.length !== receipt.rejected.length ||
      decision.rejected.some(
        (item, index) =>
          !sameReference(item.reference, receipt.rejected[index]!.reference) ||
          item.reason !== receipt.rejected[index]!.reason,
      )
    )
      return { outcome: 'contradictory_decision' };
  } catch {
    return { outcome: 'contradictory_decision' };
  }

  return { outcome: 'reproduced' };
}

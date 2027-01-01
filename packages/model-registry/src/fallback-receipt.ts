import type { RegistryModelReference } from '@ctr/db';
import {
  decideFallbackSubstitution,
  snapshotModelReference,
  type FallbackModelSnapshot,
} from './fallback-list.js';

export interface FallbackListRevision {
  readonly id: string;
  readonly version: number;
}
export interface VersionedFallbackList extends FallbackListRevision {
  readonly members: readonly RegistryModelReference[];
}
export interface FallbackDecisionIdentity {
  readonly tenantId: string;
  readonly runId: string;
  readonly stage: string;
  readonly decisionId: string;
}
export interface RecordedFallbackInput extends FallbackDecisionIdentity {
  readonly listReference: FallbackListRevision;
  readonly snapshot: readonly FallbackModelSnapshot[];
  readonly blockedProviders: FallbackSubstitutionConstraints['blockedProviders'];
  readonly blockedModels: FallbackSubstitutionConstraints['blockedModels'];
  readonly otherReviewerFingerprints: readonly string[];
}
type FallbackSubstitutionConstraints = Parameters<typeof decideFallbackSubstitution>[0];
type Substituted = Extract<
  ReturnType<typeof decideFallbackSubstitution>,
  { outcome: 'substituted' }
>;
type NoCandidate = Extract<
  ReturnType<typeof decideFallbackSubstitution>,
  { outcome: 'no_candidate' }
>;

export interface FallbackDecisionReceipt extends FallbackDecisionIdentity {
  readonly listPin: Readonly<FallbackListRevision>;
  readonly selected: Readonly<RegistryModelReference>;
  readonly providerFingerprint: string;
  readonly rejected: Substituted['rejected'];
}
export interface FallbackReceiptPort {
  readList(
    tenantId: string,
    reference: Readonly<FallbackListRevision>,
  ): Promise<VersionedFallbackList | null>;
  /** Atomically insert by identity, returning conflict when an existing receipt differs. */
  compareAndRecord(
    receipt: Readonly<FallbackDecisionReceipt>,
  ): Promise<'recorded' | 'identical' | 'conflict'>;
}
export type RecordedFallbackResult =
  | (Substituted & {
      readonly outcome: 'substituted';
      readonly replay: 'recorded' | 'identical';
      readonly listPin: Readonly<FallbackListRevision>;
    })
  | {
      readonly outcome: 'incomplete';
      readonly reason:
        | 'invalid_input'
        | 'list_unavailable'
        | 'list_revision_mismatch'
        | 'no_candidate'
        | 'record_conflict'
        | 'record_unavailable';
      readonly rejected?: NoCandidate['rejected'];
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validIdentity = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200 && value === value.trim();

/** Offline composition of a trusted pinned list, current constraints, decision and recording port. */
export async function decideRecordedFallbackSubstitution(
  input: RecordedFallbackInput,
  port: FallbackReceiptPort,
): Promise<RecordedFallbackResult> {
  // Snapshot every caller-owned value before the first await so an in-flight
  // decision cannot be retargeted or have its eligibility policy changed.
  let tenantId: string;
  let runId: string;
  let stage: string;
  let decisionId: string;
  let listReference: Readonly<FallbackListRevision>;
  let snapshot: readonly FallbackModelSnapshot[];
  let blockedProviders: FallbackSubstitutionConstraints['blockedProviders'];
  let blockedModels: FallbackSubstitutionConstraints['blockedModels'];
  let otherReviewerFingerprints: readonly string[];
  try {
    if (!input) return { outcome: 'incomplete', reason: 'invalid_input' };
    tenantId = input.tenantId;
    runId = input.runId;
    stage = input.stage;
    decisionId = input.decisionId;
    const suppliedListReference = input.listReference;
    if (!suppliedListReference) return { outcome: 'incomplete', reason: 'invalid_input' };
    const listId = suppliedListReference.id;
    const listVersion = suppliedListReference.version;
    listReference = Object.freeze({ id: listId, version: listVersion });
    snapshot = Object.freeze(
      structuredClone(input.snapshot).map((item) =>
        Object.freeze({ ...item, reference: snapshotModelReference(item.reference) }),
      ),
    );
    blockedProviders = Object.freeze([...input.blockedProviders]);
    blockedModels = Object.freeze(input.blockedModels.map(snapshotModelReference));
    otherReviewerFingerprints = Object.freeze([...input.otherReviewerFingerprints]);
  } catch {
    return { outcome: 'incomplete', reason: 'invalid_input' };
  }
  if (
    !UUID.test(tenantId) ||
    !validIdentity(runId) ||
    !validIdentity(stage) ||
    !validIdentity(decisionId) ||
    !UUID.test(listReference.id) ||
    !Number.isSafeInteger(listReference.version) ||
    listReference.version < 1
  )
    return { outcome: 'incomplete', reason: 'invalid_input' };

  let list: VersionedFallbackList | null;
  try {
    list = await port.readList(tenantId, listReference);
  } catch {
    return { outcome: 'incomplete', reason: 'list_unavailable' };
  }
  if (!list) return { outcome: 'incomplete', reason: 'list_unavailable' };
  if (list.id !== listReference.id || list.version !== listReference.version)
    return { outcome: 'incomplete', reason: 'list_revision_mismatch' };

  let decision: ReturnType<typeof decideFallbackSubstitution>;
  try {
    const approved = list.members.map(snapshotModelReference);
    decision = decideFallbackSubstitution({
      approved,
      snapshot,
      blockedProviders,
      blockedModels,
      otherReviewerFingerprints,
    });
  } catch {
    return { outcome: 'incomplete', reason: 'invalid_input' };
  }
  if (decision.outcome === 'no_candidate')
    return { outcome: 'incomplete', reason: 'no_candidate', rejected: decision.rejected };

  const identity = Object.freeze({
    tenantId,
    runId,
    stage,
    decisionId,
  });
  const listPin = Object.freeze({ id: list.id, version: list.version });
  const receipt: FallbackDecisionReceipt = Object.freeze({
    ...identity,
    listPin,
    selected: snapshotModelReference(decision.selected),
    providerFingerprint: decision.providerFingerprint,
    rejected: Object.freeze(
      decision.rejected.map((item) =>
        Object.freeze({
          reference: snapshotModelReference(item.reference),
          reason: item.reason,
        }),
      ),
    ),
  });
  try {
    const recorded = await port.compareAndRecord(receipt);
    if (recorded === 'conflict') return { outcome: 'incomplete', reason: 'record_conflict' };
    return { ...decision, replay: recorded, listPin };
  } catch {
    return { outcome: 'incomplete', reason: 'record_unavailable' };
  }
}

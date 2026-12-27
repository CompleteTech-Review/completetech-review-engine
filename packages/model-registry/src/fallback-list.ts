import {
  registryProviderFingerprint,
  type RegistryModelReference,
  type RegistryProviderId,
} from '@ctr/db';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function snapshotModelReference(value: unknown): Readonly<RegistryModelReference> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new TypeError('Invalid model reference');
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== 2 ||
    !Object.hasOwn(record, 'modelId') ||
    !Object.hasOwn(record, 'modelVersion')
  )
    throw new TypeError('Invalid model reference');
  const { modelId, modelVersion } = record;
  if (
    typeof modelId !== 'string' ||
    !UUID.test(modelId) ||
    typeof modelVersion !== 'number' ||
    !Number.isInteger(modelVersion) ||
    modelVersion < 1 ||
    modelVersion > 2_147_483_647
  ) {
    throw new TypeError('Invalid model reference');
  }
  return Object.freeze({ modelId, modelVersion });
}

const key = (ref: RegistryModelReference): string => `${ref.modelId}:${ref.modelVersion}`;

/** Validates explicit order against a caller-supplied snapshot of existing tenant model versions. */
export function validateFallbackList(
  ordered: readonly RegistryModelReference[],
  existing: readonly RegistryModelReference[],
): readonly Readonly<RegistryModelReference>[] {
  if (!Array.isArray(ordered) || !Array.isArray(existing))
    throw new TypeError('Invalid model list');
  const available = new Set<string>();
  for (const item of existing) available.add(key(snapshotModelReference(item)));
  const seen = new Set<string>();
  const result: Readonly<RegistryModelReference>[] = [];
  for (const item of ordered) {
    const ref = snapshotModelReference(item);
    const identity = key(ref);
    if (seen.has(identity) || !available.has(identity))
      throw new TypeError('Invalid fallback list');
    seen.add(identity);
    result.push(ref);
  }
  return Object.freeze(result);
}

/** Trusted, tenant-bound snapshot supplied by the run's composition layer. */
export interface FallbackModelSnapshot {
  readonly reference: RegistryModelReference;
  readonly providerId: RegistryProviderId;
  readonly providerFingerprint: string;
  readonly available: boolean;
}

export interface FallbackSubstitutionInput {
  readonly approved: readonly RegistryModelReference[];
  readonly snapshot: readonly FallbackModelSnapshot[];
  readonly blockedProviders: readonly RegistryProviderId[];
  readonly blockedModels: readonly RegistryModelReference[];
  readonly otherReviewerFingerprints: readonly string[];
}

type RejectionReason = 'unavailable' | 'provider_blocked' | 'model_blocked' | 'not_independent';
type Rejection = {
  readonly reference: Readonly<RegistryModelReference>;
  readonly reason: RejectionReason;
};
export type FallbackSubstitutionDecision =
  | { readonly outcome: 'no_candidate'; readonly rejected: readonly Rejection[] }
  | {
      readonly outcome: 'substituted';
      readonly selected: Readonly<RegistryModelReference>;
      readonly providerFingerprint: string;
      readonly rejected: readonly Rejection[];
    };

/** Decide from trusted point-in-time inputs; performs no invocation or persistence. */
export function decideFallbackSubstitution(
  input: FallbackSubstitutionInput,
): FallbackSubstitutionDecision {
  if (
    !input ||
    !Array.isArray(input.approved) ||
    !Array.isArray(input.snapshot) ||
    !Array.isArray(input.blockedProviders) ||
    !Array.isArray(input.blockedModels) ||
    !Array.isArray(input.otherReviewerFingerprints)
  )
    throw new TypeError('Invalid fallback decision input');
  const models = new Map<string, FallbackModelSnapshot>();
  for (const entry of input.snapshot) {
    if (!entry || typeof entry !== 'object' || typeof entry.available !== 'boolean')
      throw new TypeError('Invalid model snapshot');
    const ref = snapshotModelReference(entry.reference);
    const value: unknown = entry.providerId;
    if (typeof value !== 'string') throw new TypeError('Invalid model snapshot');
    const providerId = value as RegistryProviderId;
    const fingerprint = registryProviderFingerprint(providerId);
    if (entry.providerFingerprint !== fingerprint || models.has(key(ref)))
      throw new TypeError('Invalid model snapshot');
    models.set(key(ref), {
      reference: ref,
      providerId,
      providerFingerprint: fingerprint,
      available: entry.available,
    });
  }
  const blockedProviders = new Set<RegistryProviderId>();
  for (const value of input.blockedProviders as readonly unknown[]) {
    if (typeof value !== 'string') throw new TypeError('Invalid blocked provider');
    const provider = value as RegistryProviderId;
    registryProviderFingerprint(provider);
    blockedProviders.add(provider);
  }
  const blockedModels = new Set<string>();
  for (const item of input.blockedModels) blockedModels.add(key(snapshotModelReference(item)));
  const otherReviewers = new Set(input.otherReviewerFingerprints);
  for (const fingerprint of otherReviewers) {
    if (typeof fingerprint !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(fingerprint))
      throw new TypeError('Invalid reviewer fingerprint');
  }
  const approved = input.approved.map(snapshotModelReference);
  const seen = new Set<string>();
  for (const ref of approved) {
    if (seen.has(key(ref))) throw new TypeError('Invalid fallback list');
    seen.add(key(ref));
  }
  const rejected: Rejection[] = [];
  for (const ref of approved) {
    const model = models.get(key(ref));
    let reason: RejectionReason | undefined;
    if (blockedModels.has(key(ref))) reason = 'model_blocked';
    else if (model && blockedProviders.has(model.providerId)) reason = 'provider_blocked';
    else if (!model || !model.available) reason = 'unavailable';
    else if (otherReviewers.has(model.providerFingerprint)) reason = 'not_independent';
    if (reason) rejected.push({ reference: ref, reason });
    else if (model)
      return {
        outcome: 'substituted',
        selected: ref,
        providerFingerprint: model.providerFingerprint,
        rejected,
      };
  }
  return { outcome: 'no_candidate', rejected };
}

/** One-based positions in an explicit list; this does not grant model use. */
export function effectiveFallbackPriorities(
  ordered: readonly RegistryModelReference[],
  existing: readonly RegistryModelReference[],
): readonly Readonly<{ reference: Readonly<RegistryModelReference>; priority: number }>[] {
  return Object.freeze(
    validateFallbackList(ordered, existing).map((reference, index) =>
      Object.freeze({ reference, priority: index + 1 }),
    ),
  );
}

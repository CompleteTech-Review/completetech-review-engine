/** References are opaque, already normalized identifiers from a trusted server. */
export interface PurchaseReferences {
  tenant: string;
  payer: string;
  product: string;
  purchase: string;
}

export interface PurchaseObservation extends PurchaseReferences {
  id: string;
  source: 'verified_event' | 'authoritative_state';
  status: 'pending' | 'confirmed' | 'cancelled';
}

export interface PurchaseConfirmationInput {
  purchase: PurchaseReferences;
  redirect: 'success' | 'cancel' | 'none';
  observations: readonly PurchaseObservation[];
}

export interface PurchaseConfirmationDecision {
  decision: 'pending' | 'evaluate' | 'cancelled' | 'reject';
  audit: {
    reason:
      | 'no_confirmation'
      | 'confirmed'
      | 'pending'
      | 'cancelled'
      | 'invalid_data'
      | 'reference_mismatch'
      | 'conflicting_observations';
    observationIds: string[];
  };
}

const fields = ['tenant', 'payer', 'product', 'purchase'] as const;
const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;
const validReferences = (
  value: PurchaseReferences | null | undefined,
): value is PurchaseReferences =>
  value !== null && value !== undefined && fields.every((field) => validId(value[field]));

/** The caller must establish observation trust before invoking this pure decision. */
export function decidePurchaseConfirmation(
  input: PurchaseConfirmationInput,
): PurchaseConfirmationDecision {
  const result = (
    decision: PurchaseConfirmationDecision['decision'],
    reason: PurchaseConfirmationDecision['audit']['reason'],
    observationIds: string[] = [],
  ): PurchaseConfirmationDecision => ({ decision, audit: { reason, observationIds } });
  if (
    !input ||
    !validReferences(input.purchase) ||
    !Array.isArray(input.observations) ||
    !['success', 'cancel', 'none'].includes(input.redirect)
  ) {
    return result('reject', 'invalid_data');
  }
  const seen = new Map<string, PurchaseObservation>();
  for (const observation of input.observations as readonly PurchaseObservation[]) {
    if (
      !validReferences(observation) ||
      !validId(observation.id) ||
      !['verified_event', 'authoritative_state'].includes(observation.source) ||
      !['pending', 'confirmed', 'cancelled'].includes(observation.status)
    ) {
      return result('reject', 'invalid_data');
    }
    if (fields.some((field) => observation[field] !== input.purchase[field])) {
      return result('reject', 'reference_mismatch');
    }
    const previous = seen.get(observation.id);
    if (
      previous &&
      (previous.source !== observation.source || previous.status !== observation.status)
    ) {
      return result('reject', 'conflicting_observations');
    }
    seen.set(observation.id, observation);
  }
  const observations = [...seen.values()];
  const ids = [...seen.keys()].sort();
  if (observations.length === 0) return result('pending', 'no_confirmation');
  const status = observations[0]!.status;
  if (observations.some((observation) => observation.status !== status))
    return result('reject', 'conflicting_observations');
  if (status === 'confirmed') return result('evaluate', 'confirmed', ids);
  return result(status === 'cancelled' ? 'cancelled' : 'pending', status, ids);
}

import { checkConnectorTermsForEnablement } from '@ctr/review';
import { RegistryRuntimeError } from './runtime-error.js';

/** Trusted database-backed operator dependencies, never constructed from command input. */
export interface SubscriptionOperatorStore {
  readConnector(tenantId: string, connectorId: string, signal?: AbortSignal): Promise<unknown>;
  readTermsReview(tenantId: string, connectorId: string, signal?: AbortSignal): Promise<unknown>;
  enable(
    tenantId: string,
    connectorId: string,
    configRevision: string,
    reviewRevision: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<boolean>;
  readEffective(tenantId: string, connectorId: string, signal?: AbortSignal): Promise<boolean>;
}

/** Runs only in the trusted operator process; the store enforces login authorization and atomicity. */
export async function enableSubscriptionConnector(
  store: SubscriptionOperatorStore,
  tenantId: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<{ enabled: true }> {
  signal?.throwIfAborted();
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RegistryRuntimeError('invalid_request');
  const value = input as Record<string, unknown>;
  if (
    Object.keys(value).sort().join(',') !== 'connectorId,idempotencyKey' ||
    typeof value['connectorId'] !== 'string' ||
    typeof value['idempotencyKey'] !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,255}$/.test(value['idempotencyKey'])
  )
    throw new RegistryRuntimeError('invalid_request');
  const connectorId = value['connectorId'];
  const decision = await checkConnectorTermsForEnablement(
    { tenantId, connectorId },
    {
      readConnector: async () => store.readConnector(tenantId, connectorId, signal),
      readTermsReview: async () => store.readTermsReview(tenantId, connectorId, signal),
      now: Date.now,
    },
  );
  if (!decision.allowed || decision.connector.sourcing !== 'subscription' || !decision.termsReview)
    throw new RegistryRuntimeError('terms_not_current');
  signal?.throwIfAborted();
  const enabled = await store.enable(
    tenantId,
    connectorId,
    decision.connector.revision,
    decision.termsReview.revision,
    value['idempotencyKey'],
    signal,
  );
  if (!enabled || !(await store.readEffective(tenantId, connectorId, signal)))
    throw new RegistryRuntimeError('terms_not_current');
  signal?.throwIfAborted();
  return { enabled: true };
}

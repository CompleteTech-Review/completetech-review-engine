import type { App } from '@ctr/github-app';
import type { DeliveryObservation, DeliveryStatusSink } from './delivery-observations.js';

/** Trusted mapping from a GitHub App delivery observation to an ingress delivery row. */
export interface DeliveryReconciliationBinding {
  app: App;
  observationId: number;
  tenantId: string;
  ingressDeliveryId: string;
}

export type DeliveryBindingLookupResult = DeliveryReconciliationBinding | null | undefined;

/**
 * Resolves a unique tenant and ingress delivery reference for an exact
 * `(app, observationId)` pair. Must return `null`/`undefined` when unresolved
 * and never infer an ingress GUID from the numeric REST delivery ID.
 */
export type DeliveryBindingResolver = (
  query: Readonly<{ app: App; observationId: number }>,
) => Promise<DeliveryBindingLookupResult>;

/** Copied, bounded status projection passed to the tenant-scoped writer port. */
export interface BoundDeliveryStatusRecord {
  tenantId: string;
  app: App;
  ingressDeliveryId: string;
  observationId: number;
  deliveredAt: string;
  statusCode: number;
  redelivery: boolean;
}

/**
 * Tenant-scoped recording port for delivery status observations that have been
 * bound to a known ingress delivery. Implementations must enforce idempotent
 * replay and conflict rejection (see `docs/architecture/delivery-reconciliation-binding.md`).
 */
export interface TenantScopedDeliveryStatusWriter {
  record(entry: BoundDeliveryStatusRecord): Promise<void>;
}

export type DeliveryReconciliationBindingErrorCode =
  'invalid_observation' | 'unresolved_binding' | 'contradictory_binding';

export class DeliveryReconciliationBindingError extends Error {
  readonly code: DeliveryReconciliationBindingErrorCode;

  constructor(code: DeliveryReconciliationBindingErrorCode, message: string) {
    super(message);
    this.name = 'DeliveryReconciliationBindingError';
    this.code = code;
  }
}

export interface DeliveryReconciliationSinkOptions {
  resolveBinding: DeliveryBindingResolver;
  writer: TenantScopedDeliveryStatusWriter;
}

function isApp(value: unknown): value is App {
  return value === 'review' || value === 'planner';
}

function isNonEmptyTrimmedString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

/**
 * Bridges `DeliveryStatusSink` to a `TenantScopedDeliveryStatusWriter` using an
 * injected trusted binding resolver. Unresolved or contradictory bindings reject
 * the call so `observeDeliveriesWithCompleteness` counts the failure and continues.
 */
export function createBoundDeliveryStatusSink(
  options: DeliveryReconciliationSinkOptions,
): DeliveryStatusSink {
  if (typeof options.resolveBinding !== 'function') {
    throw new TypeError('resolveBinding must be a function');
  }
  if (!options.writer || typeof options.writer.record !== 'function') {
    throw new TypeError('writer.record must be a function');
  }
  const { resolveBinding, writer } = options;

  return {
    async record(observation: DeliveryObservation): Promise<void> {
      // Read each field once into local constants so mutation or getters cannot split check and write.
      const app = observation.app;
      const observationId = observation.id;
      const deliveredAt = observation.deliveredAt;
      const statusCode = observation.statusCode;
      const redelivery = observation.redelivery;

      if (
        !isApp(app) ||
        typeof observationId !== 'number' ||
        !Number.isSafeInteger(observationId) ||
        observationId <= 0 ||
        !isNonEmptyTrimmedString(deliveredAt) ||
        typeof statusCode !== 'number' ||
        !Number.isInteger(statusCode) ||
        statusCode < 0 ||
        statusCode > 599 ||
        typeof redelivery !== 'boolean'
      ) {
        throw new DeliveryReconciliationBindingError(
          'invalid_observation',
          'Delivery observation fields are invalid',
        );
      }

      const resolved = await resolveBinding({ app, observationId });
      if (resolved === null || resolved === undefined) {
        throw new DeliveryReconciliationBindingError(
          'unresolved_binding',
          'No ingress delivery binding resolved for observation',
        );
      }
      if (typeof resolved !== 'object' || Array.isArray(resolved)) {
        throw new DeliveryReconciliationBindingError(
          'contradictory_binding',
          'Resolved binding must be a single object',
        );
      }

      const boundApp = resolved.app;
      const boundObservationId = resolved.observationId;
      const tenantId = resolved.tenantId;
      const ingressDeliveryId = resolved.ingressDeliveryId;

      if (
        boundApp !== app ||
        boundObservationId !== observationId ||
        !isNonEmptyTrimmedString(tenantId) ||
        !isNonEmptyTrimmedString(ingressDeliveryId)
      ) {
        throw new DeliveryReconciliationBindingError(
          'contradictory_binding',
          'Resolved binding does not match the observation identity',
        );
      }

      const projection: BoundDeliveryStatusRecord = {
        tenantId,
        app,
        ingressDeliveryId,
        observationId,
        deliveredAt,
        statusCode,
        redelivery,
      };
      await writer.record(projection);
    },
  };
}

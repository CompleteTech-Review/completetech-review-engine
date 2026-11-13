import { z } from 'zod';

const IdentifierSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value);
const ScopeSchema = z
  .object({
    tenantId: IdentifierSchema,
    connectorId: IdentifierSchema,
  })
  .strict();
// Date.parse and the trusted clock use milliseconds. Do not silently truncate
// a higher-precision start or expiry instant when deciding eligibility.
const MillisecondInstantSchema = z.iso
  .datetime({ offset: true })
  .refine((value) => !/\.\d{4,}/u.test(value), 'Timestamp precision must not exceed milliseconds');

/** Caller input contains identity only; classification and evidence come from trusted stores. */
export type ConnectorEnablementRequest = z.infer<typeof ScopeSchema>;

export const ConnectorTermsConfigurationSchema = ScopeSchema.extend({
  provider: IdentifierSchema,
  sourcing: z.enum(['managed', 'byok', 'self_hosted', 'subscription']),
  termsVersion: IdentifierSchema,
  revision: IdentifierSchema,
}).strict();
export type ConnectorTermsConfiguration = z.infer<typeof ConnectorTermsConfigurationSchema>;

export const ConnectorTermsReviewSchema = ScopeSchema.extend({
  id: IdentifierSchema,
  connectorRevision: IdentifierSchema,
  provider: IdentifierSchema,
  termsVersion: IdentifierSchema,
  decision: z.enum(['approved', 'rejected', 'revoked']),
  reviewedBy: IdentifierSchema,
  reviewedAt: MillisecondInstantSchema,
  expiresAt: MillisecondInstantSchema,
  revision: IdentifierSchema,
}).strict();
export type ConnectorTermsReview = z.infer<typeof ConnectorTermsReviewSchema>;

export type ConnectorTermsDenial =
  | 'invalid_request'
  | 'store_unavailable'
  | 'connector_not_found'
  | 'invalid_connector'
  | 'terms_review_required'
  | 'invalid_terms_review'
  | 'terms_scope_mismatch'
  | 'terms_not_approved'
  | 'terms_not_current';

export type ConnectorEnablementDecision =
  | { readonly allowed: false; readonly reason: ConnectorTermsDenial }
  | {
      readonly allowed: true;
      readonly connector: Readonly<ConnectorTermsConfiguration>;
      /** Null means the trusted configuration is not subscription-backed. */
      readonly termsReview: Readonly<ConnectorTermsReview> | null;
      readonly checkedAt: number;
    };

export interface ConnectorTermsStores {
  /** Tenant identity must already have been authenticated and authorized by the caller. */
  readConnector(scope: Readonly<ConnectorEnablementRequest>): Promise<unknown>;
  /** Read the current authoritative review, including revocation; never a client-supplied record. */
  readTermsReview(scope: Readonly<ConnectorTermsConfiguration>): Promise<unknown>;
  /** Trusted wall clock in milliseconds since the Unix epoch. */
  now(): number;
}

function parseRecord<T>(schema: z.ZodType<T>, value: unknown): T | undefined {
  try {
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Accessors and proxies are malformed data too; never leak their thrown values.
    return undefined;
  }
}

/**
 * Preflight for a future connector-enable transaction, not a persisted grant.
 * Store errors fail closed without leaking their contents. A successful decision
 * includes both revisions so the writer can atomically reject stale configuration
 * or review records. A writer must not cache this decision as ongoing permission.
 */
export async function checkConnectorTermsForEnablement(
  request: unknown,
  stores: ConnectorTermsStores,
): Promise<ConnectorEnablementDecision> {
  const scope = parseRecord(ScopeSchema, request);
  if (scope === undefined) return { allowed: false, reason: 'invalid_request' };

  // Copy/freeze the parsed scope before giving it to a store implementation.
  const input = Object.freeze(scope);
  let rawConnector: unknown;
  try {
    rawConnector = await stores.readConnector(input);
  } catch {
    return { allowed: false, reason: 'store_unavailable' };
  }
  if (rawConnector === undefined || rawConnector === null) {
    return { allowed: false, reason: 'connector_not_found' };
  }
  const parsedConnector = parseRecord(ConnectorTermsConfigurationSchema, rawConnector);
  if (parsedConnector === undefined) return { allowed: false, reason: 'invalid_connector' };
  const connector = Object.freeze(parsedConnector);
  if (connector.tenantId !== input.tenantId || connector.connectorId !== input.connectorId) {
    return { allowed: false, reason: 'invalid_connector' };
  }

  let rawReview: unknown = null;
  let checkedAt: number;
  try {
    if (connector.sourcing === 'subscription') rawReview = await stores.readTermsReview(connector);
    checkedAt = stores.now();
  } catch {
    return { allowed: false, reason: 'store_unavailable' };
  }
  if (!Number.isSafeInteger(checkedAt) || checkedAt < 0) {
    return { allowed: false, reason: 'store_unavailable' };
  }
  if (connector.sourcing !== 'subscription') {
    return Object.freeze({ allowed: true, connector, termsReview: null, checkedAt });
  }
  if (rawReview === undefined || rawReview === null) {
    return { allowed: false, reason: 'terms_review_required' };
  }
  const parsedReview = parseRecord(ConnectorTermsReviewSchema, rawReview);
  if (parsedReview === undefined) return { allowed: false, reason: 'invalid_terms_review' };
  const review = Object.freeze(parsedReview);
  if (
    review.tenantId !== connector.tenantId ||
    review.connectorId !== connector.connectorId ||
    review.connectorRevision !== connector.revision ||
    review.provider !== connector.provider ||
    review.termsVersion !== connector.termsVersion
  ) {
    return { allowed: false, reason: 'terms_scope_mismatch' };
  }
  if (review.decision !== 'approved') return { allowed: false, reason: 'terms_not_approved' };
  const reviewedAt = Date.parse(review.reviewedAt);
  const expiresAt = Date.parse(review.expiresAt);
  if (reviewedAt > checkedAt || expiresAt <= checkedAt || expiresAt <= reviewedAt) {
    return { allowed: false, reason: 'terms_not_current' };
  }
  return Object.freeze({ allowed: true, connector, termsReview: review, checkedAt });
}

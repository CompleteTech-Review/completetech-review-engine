/** Internal, offline contract for a future sandbox egress proxy. */
export const SANDBOX_EGRESS_POLICY_VERSION = '1.0.0';
const MAX_DESTINATIONS = 30;
const MAX_RUN_ID_LENGTH = 128;
const MAX_REVISION_LENGTH = 128;
const PURPOSES = ['vulnerability-database', 'package-metadata', 'pricing'] as const;

export type SandboxEgressPurpose = (typeof PURPOSES)[number];

export interface SandboxEgressDestination {
  readonly purpose: SandboxEgressPurpose;
  /** A canonical HTTPS origin with no path, credentials, query, or fragment. */
  readonly origin: string;
}

export interface SandboxEgressPolicy {
  /** Trusted caller supplied revision; every decision echoes this exact revision. */
  readonly revision: string;
  readonly destinations: readonly SandboxEgressDestination[];
}

export type SandboxEgressDenialReason =
  | 'invalid-request'
  | 'invalid-policy'
  | 'unknown-purpose'
  | 'invalid-destination'
  | 'destination-not-allowed';

export interface SandboxEgressAuditRecord {
  readonly version: typeof SANDBOX_EGRESS_POLICY_VERSION;
  readonly runId: string | null;
  readonly policyRevision: string | null;
  readonly purpose: SandboxEgressPurpose | null;
  readonly destinationOrigin: string | null;
  readonly reason: SandboxEgressDenialReason;
}

export interface SandboxEgressAuditSink {
  record(entry: SandboxEgressAuditRecord): void | Promise<void>;
}

export interface SandboxEgressDecision {
  readonly allowed: boolean;
  readonly runId: string | null;
  readonly policyRevision: string | null;
  readonly reason?: SandboxEgressDenialReason;
}

export interface SandboxEgressRequest {
  readonly runId: string;
  readonly policy: SandboxEgressPolicy;
  /** The initial request target or one proposed redirect target. */
  readonly destination: string;
  readonly purpose: SandboxEgressPurpose;
  /** Accepted for structural compatibility; never inspected or retained. */
  readonly requestBody?: unknown;
}

function boundedIdentifier(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    /^[A-Za-z0-9._:-]+$/.test(value)
  );
}

function canonicalOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 512) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.username !== '' ||
      url.password !== '' ||
      url.pathname !== '/' ||
      url.search !== '' ||
      url.hash !== '' ||
      value !== url.origin
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

function validPolicy(policy: unknown): policy is SandboxEgressPolicy {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return false;
  const candidate = policy as SandboxEgressPolicy;
  if (
    !boundedIdentifier(candidate.revision, MAX_REVISION_LENGTH) ||
    !Array.isArray(candidate.destinations) ||
    candidate.destinations.length === 0 ||
    candidate.destinations.length > MAX_DESTINATIONS
  )
    return false;
  const seen = new Set<string>();
  const covered = new Set<SandboxEgressPurpose>();
  for (const entry of candidate.destinations) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !PURPOSES.includes(entry.purpose) ||
      canonicalOrigin(entry.origin) === null
    )
      return false;
    // One origin assigned to multiple purposes is ambiguous and is refused.
    if (seen.has(entry.origin)) return false;
    seen.add(entry.origin);
    covered.add(entry.purpose);
  }
  return PURPOSES.every((purpose) => covered.has(purpose));
}

/** Evaluate one request or redirect independently. The caller must check every hop. */
export async function evaluateSandboxEgress(
  request: SandboxEgressRequest,
  audit: SandboxEgressAuditSink,
): Promise<SandboxEgressDecision> {
  const runId = boundedIdentifier(request?.runId, MAX_RUN_ID_LENGTH) ? request.runId : null;
  const policyRevision = boundedIdentifier(request?.policy?.revision, MAX_REVISION_LENGTH)
    ? request.policy.revision
    : null;
  let reason: SandboxEgressDenialReason | undefined;
  let destinationOrigin: string | null = null;
  const purpose = PURPOSES.includes(request?.purpose) ? request.purpose : null;

  if (!runId || !request || typeof request !== 'object') reason = 'invalid-request';
  else if (!validPolicy(request.policy)) reason = 'invalid-policy';
  else if (!purpose) reason = 'unknown-purpose';
  else {
    try {
      if (typeof request.destination !== 'string' || request.destination.length > 2048)
        reason = 'invalid-destination';
      else {
        const url = new URL(request.destination);
        if (url.protocol !== 'https:' || url.username !== '' || url.password !== '')
          reason = 'invalid-destination';
        else {
          destinationOrigin = url.origin;
          const matching = request.policy.destinations.filter(
            (entry) => entry.origin === url.origin,
          );
          if (!matching.some((entry) => entry.purpose === purpose))
            reason = 'destination-not-allowed';
        }
      }
    } catch {
      reason = 'invalid-destination';
    }
  }

  if (reason) {
    const record: SandboxEgressAuditRecord = {
      version: SANDBOX_EGRESS_POLICY_VERSION,
      runId,
      policyRevision,
      purpose,
      destinationOrigin,
      reason,
    };
    try {
      await audit.record(record);
    } catch {
      // Audit availability can never grant a denied destination permission.
    }
    return { allowed: false, runId, policyRevision, reason };
  }
  return { allowed: true, runId, policyRevision };
}

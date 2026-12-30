import { EVIDENCE_RANK, EvidenceLevelSchema, assignEvidenceLevel } from '@ctr/core';
import { z } from 'zod';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const identity = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value.trim().length > 0);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const resultSchema = scopeSchema.extend({
  provider: z.enum(['browserstack', 'sauce-labs']),
  sessionId: identity,
  attempt: z.number().int().positive().safe(),
  device: identity,
  operatingSystem: identity,
  browserVersion: identity,
  testIdentity: identity,
  association: z.strictObject({ findingId: identity, independentlyVerified: z.boolean() }),
  sessionStatus: z.enum(['completed', 'provisioning_error', 'device_unavailable', 'cancelled']),
  result: z.enum([
    'assertion_failed',
    'assertion_passed',
    'failed',
    'not_run',
    'unrelated_failure',
  ]),
  source: z.enum(['test', 'runtime']),
  evidenceRef: identity.max(200),
  supportedDevice: z.boolean(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: identity,
    headSha: sha,
    testIdentity: identity,
    evidenceLevel: EvidenceLevelSchema,
  }),
  complete: z.boolean(),
  results: z.array(resultSchema).max(1000),
});

type SessionResult = z.infer<typeof resultSchema>;
function attemptKey(item: SessionResult): string {
  return JSON.stringify([
    item.provider,
    item.sessionId,
    item.attempt,
    item.device,
    item.operatingSystem,
    item.browserVersion,
    item.testIdentity,
  ]);
}
function resultSignature(item: SessionResult): string {
  return JSON.stringify([
    item.installationId,
    item.repositoryId,
    item.headSha,
    item.device,
    item.operatingSystem,
    item.browserVersion,
    item.testIdentity,
    item.association,
    item.sessionStatus,
    item.result,
    item.source,
    item.supportedDevice,
  ]);
}

/** Projects bounded provider exports. The caller remains responsible for verifying provider provenance. */
export function assessPlatformDeviceSessionResults(input: unknown) {
  const { scope, finding, complete, results } = inputSchema.parse(input);
  if (
    finding.headSha !== scope.headSha ||
    results.some(
      (item) =>
        item.installationId !== scope.installationId ||
        item.repositoryId !== scope.repositoryId ||
        item.headSha !== scope.headSha,
    )
  ) {
    throw new Error('Platform device session result scope mismatch');
  }

  const signatures = new Map<string, Set<string>>();
  for (const item of results) {
    const key = attemptKey(item);
    const values = signatures.get(key) ?? new Set<string>();
    values.add(resultSignature(item));
    signatures.set(key, values);
  }
  const conflicts = new Set(
    [...signatures].filter(([, values]) => values.size > 1).map(([key]) => key),
  );
  const matched = results.filter(
    (item) =>
      !conflicts.has(attemptKey(item)) &&
      item.association.independentlyVerified &&
      item.association.findingId === finding.id &&
      item.testIdentity === finding.testIdentity &&
      item.sessionStatus === 'completed' &&
      item.result === 'assertion_failed' &&
      item.supportedDevice,
  );

  let level = finding.evidenceLevel;
  for (const item of matched) {
    const candidate = assignEvidenceLevel(item.source);
    if (EVIDENCE_RANK[candidate] > EVIDENCE_RANK[level]) level = candidate;
  }
  const message =
    results.length === 0
      ? complete
        ? 'No BrowserStack or Sauce Labs session evidence is available for this review.'
        : 'BrowserStack and Sauce Labs session evidence availability is unknown.'
      : matched.length > 0
        ? 'Matching completed session evidence reproduces this finding.'
        : complete
          ? 'Session evidence is available, but none reproduces this finding on a supported device.'
          : 'No result in this incomplete session snapshot reproduces the finding; other evidence may exist.';
  const wording = complete ? message : `${message} The snapshot is incomplete.`;

  return {
    evidenceLevel: level,
    evidenceRefs: [...new Set(matched.map((item) => item.evidenceRef))].sort(),
    matches: matched.map((item) => ({
      provider: item.provider,
      sessionId: item.sessionId,
      attempt: item.attempt,
      device: item.device,
      operatingSystem: item.operatingSystem,
      browserVersion: item.browserVersion,
      testIdentity: item.testIdentity,
    })),
    conflicts: conflicts.size,
    card: wording,
    summary: wording,
  };
}

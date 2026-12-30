import { z } from 'zod';

const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const Level = z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']);
const Id = z.string().min(1).max(200).regex(/\S/);
const Input = z.strictObject({
  scope: Scope,
  complete: z.literal(true),
  findings: z.array(z.strictObject({ id: Id, evidenceLevel: Level })).max(1000),
  evidence: z
    .array(
      Scope.extend({
        id: Id,
        tool: z.enum(['opencost', 'read-only-cloud-billing', 'resource-profiler']),
        tier: z.union([z.literal(1), z.literal(2)]),
        origin: z.enum(['action', 'alert', 'check-run']),
        source: z.enum(['test', 'runtime']),
        outcome: z.enum(['confirmed', 'not-confirmed', 'inconclusive']),
        matchedFindingId: Id.nullable(),
      }),
    )
    .max(2000),
});
const rank = {
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
} as const;

/**
 * Offline evaluation over a complete, trusted snapshot. The caller must independently
 * authenticate the scope, verify execution and outcome, and attest each finding match.
 * Neither a tool name nor a location alone proves that a finding was reproduced.
 */
export function evaluateCostWiseCi(input: z.input<typeof Input>) {
  const snapshot = Input.parse(input);
  const findingIds = new Set(snapshot.findings.map((finding) => finding.id));
  const evidenceIds = new Set(snapshot.evidence.map((record) => record.id));
  if (findingIds.size !== snapshot.findings.length || evidenceIds.size !== snapshot.evidence.length)
    throw new TypeError('Duplicate finding or evidence ID');
  for (const record of snapshot.evidence) {
    if (
      record.installationId !== snapshot.scope.installationId ||
      record.repositoryId !== snapshot.scope.repositoryId ||
      record.headSha !== snapshot.scope.headSha
    )
      throw new TypeError('Evidence scope mismatch');
  }
  let hasMatch = false;
  const findings = snapshot.findings.map((finding) => {
    let evidenceLevel = finding.evidenceLevel;
    let matched = false;
    for (const record of snapshot.evidence) {
      if (record.matchedFindingId !== finding.id) continue;
      matched = true;
      hasMatch = true;
      if (record.outcome !== 'confirmed') continue;
      const level = record.source === 'runtime' ? 'runtime_verified' : 'test_reproduced';
      if (rank[level] > rank[evidenceLevel]) evidenceLevel = level;
    }
    return {
      id: finding.id,
      evidenceLevel,
      card:
        snapshot.evidence.length === 0
          ? 'No CI evidence is available for this head.'
          : matched
            ? 'Matching CI evidence is available for this finding.'
            : 'No matching CI evidence for this finding.',
    };
  });
  if (snapshot.evidence.length === 0)
    return { findings, summary: 'No CI evidence is available for this head.' };

  const matchSummary = hasMatch
    ? 'CI evidence matches at least one supplied finding.'
    : 'CI evidence is available for this head but matches none of the supplied findings.';
  return {
    findings,
    summary: `${matchSummary} This evaluation raises a finding’s level only when matching CI evidence confirms the finding.`,
  };
}

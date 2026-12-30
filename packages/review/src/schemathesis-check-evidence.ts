import { z } from 'zod';
import { evaluateApiShieldCi } from './api-shield-ci.js';

const Id = z.string().min(1).max(200).regex(/\S/u);
const Sha = z.string().regex(/^[a-f0-9]{40}$/u);
const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: Sha,
});
const Observation = z.strictObject({
  evidenceId: Id,
  caseIdentity: Id,
  operation: Id,
  checkName: Id,
  headSha: Sha,
  outcome: z.enum(['failed', 'passed', 'skipped', 'error']),
});
const Finding = z.strictObject({
  id: Id,
  headSha: Sha,
  evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
});
const FindingLink = z.strictObject({
  findingId: Id,
  headSha: Sha,
  caseIdentity: Id,
  operation: Id,
  checkName: Id,
});
const Input = z.strictObject({
  scope: Scope,
  runId: Id,
  complete: z.literal(true),
  findings: z.array(Finding).max(1000),
  observations: z.array(Observation).max(2000),
  findingLinks: z.array(FindingLink).max(2000),
});

/**
 * Projects caller-normalized Schemathesis outcomes for an independently authorized,
 * complete run. The caller authenticates the run, verifies normalization and outcome,
 * and supplies trusted finding links; this adapter does no report parsing or I/O.
 */
export function evaluateSchemathesisCheckEvidence(input: z.input<typeof Input>) {
  const snapshot = Input.parse(input);
  if (snapshot.findings.some((finding) => finding.headSha !== snapshot.scope.headSha))
    throw new TypeError('Finding head does not match run scope');

  const findingIds = new Set(snapshot.findings.map((finding) => finding.id));
  if (findingIds.size !== snapshot.findings.length) throw new TypeError('Duplicate finding ID');

  const byIdentity = new Map<string, z.output<typeof Observation>>();
  const outcomesByCheck = new Map<string, z.output<typeof Observation>['outcome']>();
  for (const observation of snapshot.observations) {
    if (observation.headSha !== snapshot.scope.headSha)
      throw new TypeError('Observation head does not match run scope');
    const key = JSON.stringify([
      observation.evidenceId,
      observation.caseIdentity,
      observation.operation,
      observation.checkName,
    ]);
    const checkKey = JSON.stringify([
      observation.caseIdentity,
      observation.operation,
      observation.checkName,
      observation.headSha,
    ]);
    const previousOutcome = outcomesByCheck.get(checkKey);
    if (previousOutcome && previousOutcome !== observation.outcome)
      throw new TypeError('Conflicting duplicate Schemathesis observation');
    outcomesByCheck.set(checkKey, observation.outcome);
    const previous = byIdentity.get(key);
    if (previous && previous.outcome !== observation.outcome)
      throw new TypeError('Conflicting duplicate Schemathesis observation');
    if (!previous) byIdentity.set(key, observation);
  }

  const linkKeys = new Set<string>();
  for (const link of snapshot.findingLinks) {
    if (link.headSha !== snapshot.scope.headSha || !findingIds.has(link.findingId))
      throw new TypeError('Finding link does not match authorized run scope');
    const key = JSON.stringify([link.findingId, link.caseIdentity, link.operation, link.checkName]);
    if (linkKeys.has(key)) throw new TypeError('Duplicate Schemathesis finding link');
    linkKeys.add(key);
  }

  const linkedObservations = [...byIdentity.values()].map((observation, index) => {
    const matchedFindingId = snapshot.findingLinks.find(
      (link) =>
        link.headSha === observation.headSha &&
        link.caseIdentity === observation.caseIdentity &&
        link.operation === observation.operation &&
        link.checkName === observation.checkName,
    )?.findingId;
    return {
      installationId: snapshot.scope.installationId,
      repositoryId: snapshot.scope.repositoryId,
      headSha: observation.headSha,
      id: `schemathesis:${index}`,
      tool: 'schemathesis' as const,
      tier: 1 as const,
      source: 'test' as const,
      outcome: observation.outcome === 'error' ? ('skipped' as const) : observation.outcome,
      matchedFindingId: matchedFindingId ?? null,
    };
  });
  const result = evaluateApiShieldCi({
    scope: snapshot.scope,
    complete: true,
    findings: snapshot.findings.map(({ id, evidenceLevel }) => ({ id, evidenceLevel })),
    evidence: linkedObservations,
  });

  const evidenceIdsByFinding = new Map<string, Set<string>>();
  for (const observation of byIdentity.values()) {
    const links = snapshot.findingLinks.filter(
      (link) =>
        link.headSha === observation.headSha &&
        link.caseIdentity === observation.caseIdentity &&
        link.operation === observation.operation &&
        link.checkName === observation.checkName,
    );
    for (const link of links) {
      const ids = evidenceIdsByFinding.get(link.findingId) ?? new Set<string>();
      ids.add(observation.evidenceId);
      evidenceIdsByFinding.set(link.findingId, ids);
    }
  }
  return {
    ...result,
    findings: result.findings.map((finding) => ({
      ...finding,
      evidenceIds: [...(evidenceIdsByFinding.get(finding.id) ?? [])].sort(),
    })),
    runId: snapshot.runId,
  };
}

/** Caller-supplied results for one execution mode; finding IDs are unique within a case. */
export interface FusionRun {
  cases: {
    caseId: string;
    agents: string[];
    completed: boolean;
    findings: { findingId: string; agentId: string }[];
  }[];
}

type RunCase = FusionRun['cases'][number];
type Finding = { caseId: string; findingId: string; agentId: string };
type Reassignment = {
  caseId: string;
  findingId: string;
  dedicatedAgentId: string;
  fusedAgentId: string;
};

function invalid(): never {
  throw new Error('Invalid fusion comparison input');
}
function id(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}
function indexRun(run: FusionRun): Map<string, RunCase> {
  if (!run || !Array.isArray(run.cases)) invalid();
  const cases = new Map<string, RunCase>();
  for (const item of run.cases) {
    if (
      !item ||
      !id(item.caseId) ||
      cases.has(item.caseId) ||
      !Array.isArray(item.agents) ||
      !item.agents.length ||
      typeof item.completed !== 'boolean' ||
      !Array.isArray(item.findings)
    )
      invalid();
    const agents = new Set<string>();
    for (const agent of item.agents) {
      if (!id(agent) || agents.has(agent)) invalid();
      agents.add(agent);
    }
    const findings = new Set<string>();
    for (const finding of item.findings) {
      if (
        !finding ||
        !id(finding.findingId) ||
        findings.has(finding.findingId) ||
        !agents.has(finding.agentId)
      )
        invalid();
      findings.add(finding.findingId);
    }
    cases.set(item.caseId, item);
  }
  return cases;
}

/** Compare complete paired case sets; tolerance is an inclusive count of lost plus extra IDs. */
export function compareFusionQuality(dedicated: FusionRun, fused: FusionRun, tolerance: number) {
  if (!Number.isSafeInteger(tolerance) || tolerance < 0) invalid();
  const left = indexRun(dedicated);
  const right = indexRun(fused);
  const incomplete = () => ({
    status: 'incomplete' as const,
    passed: false,
    withinTolerance: null,
    ownershipMatches: null,
    lost: null,
    extra: null,
    reassigned: null,
  });
  if (!left.size || left.size !== right.size) return incomplete();
  for (const [caseId, item] of left) {
    const other = right.get(caseId);
    if (
      !other ||
      !item.completed ||
      !other.completed ||
      item.agents.length !== other.agents.length ||
      item.agents.some((agent) => !other.agents.includes(agent))
    )
      return incomplete();
  }
  const lost: Finding[] = [];
  const extra: Finding[] = [];
  const reassigned: Reassignment[] = [];
  for (const caseId of [...left.keys()].sort()) {
    const expected = new Map(
      left.get(caseId)!.findings.map((finding) => [finding.findingId, finding.agentId]),
    );
    const actual = new Map(
      right.get(caseId)!.findings.map((finding) => [finding.findingId, finding.agentId]),
    );
    for (const findingId of [...expected.keys()].sort()) {
      const agentId = expected.get(findingId)!;
      const actualAgent = actual.get(findingId);
      if (actualAgent === undefined) lost.push({ caseId, findingId, agentId });
      else if (agentId !== actualAgent)
        reassigned.push({
          caseId,
          findingId,
          dedicatedAgentId: agentId,
          fusedAgentId: actualAgent,
        });
    }
    for (const findingId of [...actual.keys()].sort()) {
      if (!expected.has(findingId))
        extra.push({ caseId, findingId, agentId: actual.get(findingId)! });
    }
  }
  const withinTolerance = lost.length + extra.length <= tolerance;
  const ownershipMatches = reassigned.length === 0;
  return {
    status: 'complete' as const,
    passed: withinTolerance && ownershipMatches,
    withinTolerance,
    ownershipMatches,
    lost,
    extra,
    reassigned,
  };
}

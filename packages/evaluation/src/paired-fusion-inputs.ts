import { compareFusionQuality, type FusionRun } from './fusion-quality-comparison.js';

/** Offline fixture record with provenance for every case supplied to the scorer. */
export interface PairedFusionFixture {
  corpusRevision: string;
  run: FusionRun;
  caseInputs: { caseId: string; inputDigest: string }[];
}

export type PairedFusionComparison =
  | { status: 'unavailable'; reason: 'missing-input-evidence' | 'input-mismatch' }
  | ReturnType<typeof compareFusionQuality>;

type Snapshot = {
  corpusRevision: unknown;
  caseInputs: unknown;
  run: FusionRun;
};

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function snapshot(fixture: PairedFusionFixture): Snapshot {
  // Read mutable caller data once and give both validation and scoring detached values.
  const corpusRevision = fixture.corpusRevision;
  const rawBindings = fixture.caseInputs;
  const caseInputs = Array.isArray(rawBindings)
    ? rawBindings.map((binding) =>
        binding ? { caseId: binding.caseId, inputDigest: binding.inputDigest } : binding,
      )
    : rawBindings;
  const sourceRun = fixture.run;
  const rawCases = sourceRun?.cases;
  const cases = Array.isArray(rawCases)
    ? rawCases.map((item) => {
        if (!item) return item;
        const caseId = item.caseId;
        const rawAgents = item.agents;
        const completed = item.completed;
        const rawFindings = item.findings;
        const agents = Array.isArray(rawAgents) ? [...rawAgents] : rawAgents;
        const findings = Array.isArray(rawFindings)
          ? rawFindings.map((finding) =>
              finding ? { findingId: finding.findingId, agentId: finding.agentId } : finding,
            )
          : rawFindings;
        return { caseId, agents, completed, findings };
      })
    : rawCases;
  return {
    corpusRevision,
    caseInputs,
    run: { cases } as FusionRun,
  };
}

function indexInputs(fixture: Snapshot): Map<string, string> | undefined {
  if (!Array.isArray(fixture.caseInputs)) return undefined;
  const inputs = new Map<string, string>();
  for (const binding of fixture.caseInputs) {
    if (
      !binding ||
      !validId(binding.caseId) ||
      !validId(binding.inputDigest) ||
      inputs.has(binding.caseId)
    )
      return undefined;
    inputs.set(binding.caseId, binding.inputDigest);
  }
  if (!Array.isArray(fixture.run.cases) || inputs.size !== fixture.run.cases.length)
    return undefined;
  for (const item of fixture.run.cases) {
    if (!item || !validId(item.caseId) || !inputs.has(item.caseId)) return undefined;
  }
  return inputs;
}

/** Compare paired records only when each run case has the same independently recorded input. */
export function comparePairedFusionInputs(
  dedicated: PairedFusionFixture | undefined,
  fused: PairedFusionFixture | undefined,
  tolerance: number,
): PairedFusionComparison {
  if (!dedicated || !fused) return { status: 'unavailable', reason: 'missing-input-evidence' };
  const dedicatedSnapshot = snapshot(dedicated);
  const fusedSnapshot = snapshot(fused);
  if (!validId(dedicatedSnapshot.corpusRevision) || !validId(fusedSnapshot.corpusRevision))
    return { status: 'unavailable', reason: 'missing-input-evidence' };
  const dedicatedInputs = indexInputs(dedicatedSnapshot);
  const fusedInputs = indexInputs(fusedSnapshot);
  if (!dedicatedInputs || !fusedInputs)
    return { status: 'unavailable', reason: 'missing-input-evidence' };
  if (
    dedicatedSnapshot.corpusRevision !== fusedSnapshot.corpusRevision ||
    dedicatedInputs.size !== fusedInputs.size
  )
    return { status: 'unavailable', reason: 'input-mismatch' };
  for (const [caseId, digest] of dedicatedInputs) {
    if (fusedInputs.get(caseId) !== digest)
      return { status: 'unavailable', reason: 'input-mismatch' };
  }
  return compareFusionQuality(dedicatedSnapshot.run, fusedSnapshot.run, tolerance);
}

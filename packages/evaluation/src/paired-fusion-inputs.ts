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

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function indexInputs(fixture: PairedFusionFixture): Map<string, string> | undefined {
  if (!fixture || !Array.isArray(fixture.caseInputs)) return undefined;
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
  if (!fixture.run || !Array.isArray(fixture.run.cases) || inputs.size !== fixture.run.cases.length)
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
  if (!validId(dedicated.corpusRevision) || !validId(fused.corpusRevision))
    return { status: 'unavailable', reason: 'missing-input-evidence' };
  const dedicatedInputs = indexInputs(dedicated);
  const fusedInputs = indexInputs(fused);
  if (!dedicatedInputs || !fusedInputs)
    return { status: 'unavailable', reason: 'missing-input-evidence' };
  if (
    dedicated.corpusRevision !== fused.corpusRevision ||
    dedicatedInputs.size !== fusedInputs.size
  )
    return { status: 'unavailable', reason: 'input-mismatch' };
  for (const [caseId, digest] of dedicatedInputs) {
    if (fusedInputs.get(caseId) !== digest)
      return { status: 'unavailable', reason: 'input-mismatch' };
  }
  return compareFusionQuality(dedicated.run, fused.run, tolerance);
}

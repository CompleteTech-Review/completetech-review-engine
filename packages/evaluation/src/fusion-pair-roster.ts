import { compareFusionQuality, type FusionRun } from './fusion-quality-comparison.js';
import type { PairedFusionFixture } from './paired-fusion-inputs.js';

const MAX_CASES = 1_000;
const MAX_AGENTS_PER_CASE = 256;
const MAX_ID_LENGTH = 256;

export interface ExpectedFusionCase {
  caseId: string;
  inputDigest: string;
  agents: string[];
}

/** Independently supplied bounded corpus inventory and expected per-case agent roster. */
export interface ExpectedFusionRoster {
  corpusRevision: string;
  cases: ExpectedFusionCase[];
}

export type FusionPairRosterComparison =
  | { status: 'unavailable'; reason: 'missing-input-evidence' | 'input-mismatch' }
  | ReturnType<typeof compareFusionQuality>;

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    value.trim() === value
  );
}

function indexExpected(
  expected: ExpectedFusionRoster,
): Map<string, ExpectedFusionCase> | undefined {
  if (
    !expected ||
    !validId(expected.corpusRevision) ||
    !Array.isArray(expected.cases) ||
    expected.cases.length === 0 ||
    expected.cases.length > MAX_CASES
  )
    return undefined;
  const indexed = new Map<string, ExpectedFusionCase>();
  for (const item of expected.cases) {
    if (
      !item ||
      !validId(item.caseId) ||
      !validId(item.inputDigest) ||
      indexed.has(item.caseId) ||
      !Array.isArray(item.agents) ||
      item.agents.length === 0 ||
      item.agents.length > MAX_AGENTS_PER_CASE
    )
      return undefined;
    const agents = new Set<string>();
    for (const agent of item.agents) {
      if (!validId(agent) || agents.has(agent)) return undefined;
      agents.add(agent);
    }
    indexed.set(item.caseId, item);
  }
  return indexed;
}

function matchesExpected(
  fixture: PairedFusionFixture,
  expected: ExpectedFusionRoster,
  inventory: Map<string, ExpectedFusionCase>,
): boolean {
  if (
    !fixture ||
    fixture.corpusRevision !== expected.corpusRevision ||
    !fixture.run ||
    !Array.isArray(fixture.run.cases) ||
    fixture.run.cases.length !== inventory.size ||
    !Array.isArray(fixture.caseInputs) ||
    fixture.caseInputs.length !== inventory.size
  )
    return false;

  const inputs = new Map<string, string>();
  for (const input of fixture.caseInputs) {
    if (!input || !validId(input.caseId) || !validId(input.inputDigest) || inputs.has(input.caseId))
      return false;
    inputs.set(input.caseId, input.inputDigest);
  }
  if (inputs.size !== inventory.size) return false;

  const cases = new Map<string, FusionRun['cases'][number]>();
  for (const item of fixture.run.cases) {
    if (!item || !validId(item.caseId) || cases.has(item.caseId)) return false;
    cases.set(item.caseId, item);
  }
  if (cases.size !== inventory.size) return false;

  for (const [caseId, wanted] of inventory) {
    const actual = cases.get(caseId);
    if (
      !actual ||
      inputs.get(caseId) !== wanted.inputDigest ||
      !Array.isArray(actual.agents) ||
      actual.agents.length !== wanted.agents.length ||
      new Set(actual.agents).size !== wanted.agents.length ||
      wanted.agents.some((agent) => !actual.agents.includes(agent))
    )
      return false;
  }
  return true;
}

/** Validate both runs against an independent corpus and agent roster before scoring. */
export function compareFusionPairRoster(
  dedicated: PairedFusionFixture | undefined,
  fused: PairedFusionFixture | undefined,
  expected: ExpectedFusionRoster | undefined,
  tolerance: number,
): FusionPairRosterComparison {
  if (!dedicated || !fused || !expected) {
    return { status: 'unavailable', reason: 'missing-input-evidence' };
  }
  const inventory = indexExpected(expected);
  if (!inventory) return { status: 'unavailable', reason: 'missing-input-evidence' };
  if (
    !matchesExpected(dedicated, expected, inventory) ||
    !matchesExpected(fused, expected, inventory)
  ) {
    return { status: 'unavailable', reason: 'input-mismatch' };
  }
  return compareFusionQuality(dedicated.run, fused.run, tolerance);
}

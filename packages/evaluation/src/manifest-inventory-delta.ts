import { AGENT_CATALOG, AGENT_COUNT } from '@ctr/core';
import { evaluationDocumentDigest } from '@ctr/db';
import {
  evaluateManifestRegressionMatrix,
  type CandidateManifestVersion,
  type ChangedManifestKey,
  type ManifestEvaluationBinding,
  type ManifestRegressionMatrixInput,
  type ManifestRegressionMatrixResult,
} from './manifest-regression-matrix.js';

/** Both digests must come from independently verified manifest content. */
interface InventoryBinding extends ManifestEvaluationBinding {
  readonly baselineProvenanceDigest: string;
}

export interface ManifestInventoryInput extends Pick<
  ManifestRegressionMatrixInput,
  'conformance' | 'evaluations' | 'policy'
> {
  readonly baseline: readonly CandidateManifestVersion[];
  readonly candidate: readonly CandidateManifestVersion[];
  readonly bindings: readonly InventoryBinding[];
}

interface ManifestInventoryPair {
  readonly baseline: CandidateManifestVersion;
  readonly candidate: CandidateManifestVersion;
}

export interface ManifestInventoryResult {
  readonly status: 'invalid_inventory' | 'unchanged' | ManifestRegressionMatrixResult['status'];
  readonly inventory: readonly ManifestInventoryPair[];
  readonly changedKeys: readonly ChangedManifestKey[];
  readonly entries: ManifestRegressionMatrixResult['entries'];
}

const catalogKeys = new Set(AGENT_CATALOG.map(({ key }) => key));
const validVersion = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);

function indexInventory(rows: readonly CandidateManifestVersion[]) {
  if (!Array.isArray(rows) || rows.length !== AGENT_COUNT) return null;
  // Validate plain, dense data before detaching the two snapshots. This digest
  // does not substitute for the verified content digest on each row.
  let snapshot: readonly CandidateManifestVersion[];
  try {
    evaluationDocumentDigest(rows);
    snapshot = structuredClone(rows);
  } catch {
    return null;
  }
  const index = new Map<string, CandidateManifestVersion>();
  for (const row of snapshot) {
    if (
      !row ||
      !catalogKeys.has(row.key) ||
      index.has(row.key) ||
      row.agentId !== row.key ||
      !validVersion(row.version) ||
      !validVersion(row.agentVersion) ||
      typeof row.provenanceDigest !== 'string' ||
      !/^[0-9a-f]{64}$/.test(row.provenanceDigest) ||
      Object.keys(row).length !== 5
    )
      return null;
    index.set(row.key, row);
  }
  return index;
}

/** Compare trusted snapshots offline. Only the inventories determine matrix coverage. */
export function evaluateManifestInventoryDelta(
  input: ManifestInventoryInput,
): ManifestInventoryResult {
  const invalid = {
    status: 'invalid_inventory',
    inventory: [],
    changedKeys: [],
    entries: [],
  } as const;
  if (!input || AGENT_CATALOG.length !== AGENT_COUNT || catalogKeys.size !== AGENT_COUNT)
    return invalid;
  const baselineByKey = indexInventory(input.baseline);
  const candidateByKey = indexInventory(input.candidate);
  if (!baselineByKey || !candidateByKey) return invalid;

  const inventory: ManifestInventoryPair[] = [];
  const changedKeys: ChangedManifestKey[] = [];
  const candidates: CandidateManifestVersion[] = [];
  for (const key of catalogKeys) {
    const baseline = baselineByKey.get(key)!;
    const candidate = candidateByKey.get(key)!;
    inventory.push({ baseline, candidate });
    if (baseline.version === candidate.version) {
      if (baseline.provenanceDigest !== candidate.provenanceDigest) return invalid;
      if (baseline.agentVersion === candidate.agentVersion) continue;
    }
    changedKeys.push({
      key,
      agentId: candidate.agentId,
      baselineVersion: baseline.version,
      candidateVersion: candidate.version,
    });
    candidates.push(candidate);
  }

  const comparison = { inventory, changedKeys };
  const failed = { ...comparison, status: 'failed', entries: [] } as const;
  const { conformance, evaluations, bindings, policy } = input;
  if (!changedKeys.length) {
    if (
      ![conformance, evaluations, bindings].every(
        (rows) => Array.isArray(rows) && rows.length === 0,
      )
    )
      return failed;
    return { ...comparison, status: 'unchanged', entries: [] };
  }

  // The matrix checks the candidate against its inventory. Bind the baseline
  // release and content here, since ChangedManifestKey only carries its revision.
  if (!Array.isArray(bindings) || bindings.length > AGENT_COUNT) return failed;
  try {
    evaluationDocumentDigest(policy);
    evaluationDocumentDigest(bindings);
  } catch {
    return failed;
  }
  for (const binding of bindings) {
    const baseline = baselineByKey.get(binding?.key);
    if (
      !baseline ||
      binding.baselineAgentVersion !== baseline.agentVersion ||
      binding.baselineProvenanceDigest !== baseline.provenanceDigest
    )
      return failed;
  }
  const matrix = evaluateManifestRegressionMatrix({
    changedKeys,
    candidates,
    conformance,
    evaluations,
    bindings,
    policy,
  });
  return { ...comparison, ...matrix };
}

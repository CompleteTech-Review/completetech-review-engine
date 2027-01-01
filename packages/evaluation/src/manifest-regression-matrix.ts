import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import {
  comparePrecision,
  type PrecisionComparison,
  type RegressionPolicy,
} from './regression-policy.js';
import { groupedReceiptReport } from './grouped-receipt-report.js';

export interface ChangedManifestKey {
  readonly key: string;
  readonly agentId: string;
  readonly baselineVersion: string;
  readonly candidateVersion: string;
}
export interface CandidateManifestVersion {
  readonly key: string;
  readonly agentId: string;
  readonly version: string;
  /** Agent release named by EvaluationReceipt.configuration, distinct from manifest revision. */
  readonly agentVersion: string;
  /** Digest supplied by the trusted manifest inventory or provenance source. */
  readonly provenanceDigest: string;
}
export interface ManifestConformanceOutcome {
  readonly key: string;
  readonly version: string;
  readonly passed: boolean;
}
export interface ManifestEvaluationPair {
  readonly key: string;
  readonly baseline: EvaluationReceipt;
  readonly candidate: EvaluationReceipt;
}
/** Supplied independently from the receipt pair and candidate inventory. */
export interface ManifestEvaluationBinding {
  readonly key: string;
  readonly agentId: string;
  readonly baselineVersion: string;
  readonly candidateVersion: string;
  readonly baselineAgentVersion: string;
  readonly candidateAgentVersion: string;
  readonly baselineReceiptDigest: string;
  readonly candidateReceiptDigest: string;
  readonly candidateProvenanceDigest: string;
}
export interface ManifestRegressionMatrixInput {
  readonly changedKeys: readonly ChangedManifestKey[];
  readonly candidates: readonly CandidateManifestVersion[];
  readonly conformance: readonly ManifestConformanceOutcome[];
  readonly evaluations: readonly ManifestEvaluationPair[];
  readonly bindings: readonly ManifestEvaluationBinding[];
  readonly policy: RegressionPolicy;
}
export interface ManifestRegressionMatrixEntry {
  readonly key: string;
  readonly agentId: string;
  readonly candidateVersion: string;
  readonly status:
    'passed' | 'regressed' | 'not_comparable' | 'missing_evidence' | 'conformance_failed';
  readonly comparison: PrecisionComparison | null;
}
export interface ManifestRegressionMatrixResult {
  readonly status: 'passed' | 'failed';
  readonly entries: readonly ManifestRegressionMatrixEntry[];
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const HASH = /^[0-9a-f]{64}$/;
const validId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);

function matchingCaseInventory(baseline: EvaluationReceipt, candidate: EvaluationReceipt): boolean {
  if (baseline.results.length === 0 || candidate.results.length === 0) return false;
  const cases = new Map<
    string,
    { caseDigest: string; headDigest: string; expectedFindings: number; clean: boolean }
  >();
  for (const item of baseline.results) {
    if (
      !item ||
      item.status !== 'completed' ||
      typeof item.caseId !== 'string' ||
      item.caseId.length === 0 ||
      cases.has(item.caseId) ||
      typeof item.caseDigest !== 'string' ||
      !HASH.test(item.caseDigest) ||
      typeof item.headDigest !== 'string' ||
      !HASH.test(item.headDigest) ||
      !Number.isSafeInteger(item.expectedFindings) ||
      item.expectedFindings < 0 ||
      typeof item.clean !== 'boolean'
    )
      return false;
    cases.set(item.caseId, {
      caseDigest: item.caseDigest,
      headDigest: item.headDigest,
      expectedFindings: item.expectedFindings,
      clean: item.clean,
    });
  }
  if (candidate.results.length !== cases.size) return false;
  const seen = new Set<string>();
  for (const item of candidate.results) {
    if (!item || item.status !== 'completed') return false;
    const expected = cases.get(item.caseId);
    if (
      !expected ||
      seen.has(item.caseId) ||
      typeof item.caseDigest !== 'string' ||
      !HASH.test(item.caseDigest) ||
      typeof item.headDigest !== 'string' ||
      !HASH.test(item.headDigest) ||
      !Number.isSafeInteger(item.expectedFindings) ||
      item.expectedFindings < 0 ||
      typeof item.clean !== 'boolean' ||
      item.caseDigest !== expected.caseDigest ||
      item.headDigest !== expected.headDigest ||
      item.expectedFindings !== expected.expectedFindings ||
      item.clean !== expected.clean
    )
      return false;
    seen.add(item.caseId);
  }
  return seen.size === cases.size;
}

/** Aggregate trusted manifest and paired receipt evidence without external access. */
export function evaluateManifestRegressionMatrix(
  input: ManifestRegressionMatrixInput,
): ManifestRegressionMatrixResult {
  const failed = (): ManifestRegressionMatrixResult => ({ status: 'failed', entries: [] });
  if (
    !input ||
    !Array.isArray(input.changedKeys) ||
    !input.changedKeys.length ||
    input.changedKeys.length > 1000 ||
    !Array.isArray(input.candidates) ||
    input.candidates.length > 1000 ||
    !Array.isArray(input.conformance) ||
    input.conformance.length > 1000 ||
    !Array.isArray(input.evaluations) ||
    input.evaluations.length > 1000 ||
    !Array.isArray(input.bindings) ||
    input.bindings.length > 1000
  )
    return failed();
  try {
    input = JSON.parse(JSON.stringify(input)) as ManifestRegressionMatrixInput;
  } catch {
    return failed();
  }
  if (
    !input ||
    !Array.isArray(input.changedKeys) ||
    !input.changedKeys.length ||
    input.changedKeys.length > 1000 ||
    !Array.isArray(input.candidates) ||
    input.candidates.length > 1000 ||
    !Array.isArray(input.conformance) ||
    input.conformance.length > 1000 ||
    !Array.isArray(input.evaluations) ||
    input.evaluations.length > 1000 ||
    !Array.isArray(input.bindings) ||
    input.bindings.length > 1000 ||
    !input.candidates.every((item) => item && validId(item.key)) ||
    !input.conformance.every((item) => item && validId(item.key)) ||
    !input.evaluations.every((item) => item && validId(item.key)) ||
    !input.bindings.every((item) => item && validId(item.key))
  )
    return failed();

  // Validate all recorded-reference evidence together so malformed case data,
  // inconsistent totals and conflicting reuse of a run ID cannot pass through
  // independently recomputed outer bindings. The matrix cap bounds this call
  // to at most 2,000 receipts, below groupedReceiptReport's input limit.
  try {
    groupedReceiptReport(
      input.evaluations.flatMap(({ baseline, candidate }) => [
        { receipt: baseline, configuration: baseline.configuration },
        { receipt: candidate, configuration: candidate.configuration },
      ]),
    );
  } catch {
    return failed();
  }

  const keys = new Map<string, ChangedManifestKey>();
  for (const change of input.changedKeys) {
    if (
      !change ||
      !validId(change.key) ||
      !validId(change.agentId) ||
      !validId(change.baselineVersion) ||
      !validId(change.candidateVersion) ||
      keys.has(change.key)
    )
      return failed();
    keys.set(change.key, change);
  }
  const index = <T extends { readonly key: string }>(items: readonly T[]): Map<string, T[]> => {
    const result = new Map<string, T[]>();
    for (const item of items) {
      if (!item || typeof item.key !== 'string') continue;
      const list = result.get(item.key) ?? [];
      list.push(item);
      result.set(item.key, list);
    }
    return result;
  };
  const candidates = index(input.candidates);
  const conformance = index(input.conformance);
  const evaluations = index(input.evaluations);
  const bindings = index(input.bindings);
  const entries: ManifestRegressionMatrixEntry[] = [...keys.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((change) => {
      const base = {
        key: change.key,
        agentId: change.agentId,
        candidateVersion: change.candidateVersion,
      };
      const candidateRows = candidates.get(change.key) ?? [];
      const conformanceRows = conformance.get(change.key) ?? [];
      const pairs = evaluations.get(change.key) ?? [];
      const bound = bindings.get(change.key) ?? [];
      if (
        candidateRows.length !== 1 ||
        conformanceRows.length !== 1 ||
        pairs.length !== 1 ||
        bound.length !== 1
      )
        return { ...base, status: 'missing_evidence', comparison: null };
      const candidateManifest = candidateRows[0]!;
      const conformanceOutcome = conformanceRows[0]!;
      if (
        candidateManifest.agentId !== change.agentId ||
        candidateManifest.version !== change.candidateVersion ||
        !validId(candidateManifest.agentVersion) ||
        !HASH.test(candidateManifest.provenanceDigest) ||
        conformanceOutcome.version !== change.candidateVersion ||
        typeof conformanceOutcome.passed !== 'boolean'
      )
        return { ...base, status: 'missing_evidence', comparison: null };
      if (!conformanceOutcome.passed)
        return { ...base, status: 'conformance_failed', comparison: null };
      try {
        const pair = pairs[0]!;
        const binding = bound[0]!;
        const baseline = pair.baseline;
        const current = pair.candidate;
        if (
          baseline.runId === current.runId ||
          binding.agentId !== change.agentId ||
          binding.baselineVersion !== change.baselineVersion ||
          binding.candidateVersion !== change.candidateVersion ||
          !validId(binding.baselineAgentVersion) ||
          binding.candidateAgentVersion !== candidateManifest.agentVersion ||
          binding.candidateProvenanceDigest !== candidateManifest.provenanceDigest ||
          binding.baselineReceiptDigest !== evaluationDocumentDigest(baseline) ||
          binding.candidateReceiptDigest !== evaluationDocumentDigest(current) ||
          baseline.configuration.agent !== change.agentId ||
          baseline.configuration.agentVersion !== binding.baselineAgentVersion ||
          current.configuration.agent !== change.agentId ||
          current.configuration.agentVersion !== binding.candidateAgentVersion
        )
          return { ...base, status: 'missing_evidence', comparison: null };
        if (!matchingCaseInventory(baseline, current))
          return { ...base, status: 'not_comparable', comparison: null };
        const comparison = comparePrecision(current, baseline, input.policy);
        return { ...base, status: comparison.status, comparison };
      } catch {
        return { ...base, status: 'missing_evidence', comparison: null };
      }
    });
  const unexpectedCoverage = [candidates, conformance, evaluations, bindings].some((map) =>
    [...map.keys()].some((key) => !keys.has(key)),
  );
  const passed =
    !unexpectedCoverage &&
    entries.length === keys.size &&
    entries.every((entry) => entry.status === 'passed');
  return { status: passed ? 'passed' : 'failed', entries };
}

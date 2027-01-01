import { AGENT_CATALOG } from '@ctr/core';
import {
  reportCatalogFloorCoverage,
  type CatalogFloor,
  type CatalogFloorCoverageEntry,
  type CatalogFloorCoverageReport,
  type CatalogMeasurement,
} from './catalog-floor-coverage.js';
import {
  evaluateManifestRegressionMatrix,
  type ManifestRegressionMatrixEntry,
  type ManifestRegressionMatrixInput,
  type ManifestRegressionMatrixResult,
} from './manifest-regression-matrix.js';

export interface CatalogManifestMapping {
  readonly catalogKey: string;
  readonly manifestKey: string;
  readonly manifestVersion: string;
  readonly agentId: string;
  /** Runtime release, also recorded as specialistRevision in catalog measurements. */
  readonly agentVersion: string;
  readonly corpusRevision: string;
  readonly corpusDigest: string;
}

export interface CatalogFloorRegressionInput {
  readonly releaseCandidate: string;
  readonly mappings: readonly CatalogManifestMapping[];
  readonly floors: readonly CatalogFloor[];
  readonly measurements: readonly CatalogMeasurement[];
  readonly matrix: ManifestRegressionMatrixInput;
}

export interface CatalogFloorRegressionReport {
  readonly version: 1;
  readonly releaseCandidate: string;
  readonly floorSummary: CatalogFloorCoverageReport['summary'];
  readonly matrixStatus: ManifestRegressionMatrixResult['status'];
  readonly entries: readonly {
    readonly mapping: CatalogManifestMapping;
    readonly floor: CatalogFloorCoverageEntry;
    /** Only unchanged manifests have no matrix entry. */
    readonly regression: ManifestRegressionMatrixEntry | null;
  }[];
}

function invalid(reason: string): never {
  throw new Error(`Invalid catalog floor regression join: ${reason}`);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
}

function indexMappings(mappings: readonly CatalogManifestMapping[]) {
  const catalog = new Map<string, CatalogManifestMapping>();
  const manifests = new Map<string, CatalogManifestMapping>();
  const agents = new Set<string>();
  const corpora = new Map<string, string>();
  for (const row of mappings) {
    if (
      !row ||
      !validId(row.catalogKey) ||
      !validId(row.manifestKey) ||
      !validId(row.manifestVersion) ||
      !validId(row.agentId) ||
      !validId(row.agentVersion) ||
      typeof row.corpusRevision !== 'string' ||
      !row.corpusRevision.trim() ||
      typeof row.corpusDigest !== 'string' ||
      !/^[0-9a-f]{64}$/.test(row.corpusDigest) ||
      catalog.has(row.catalogKey) ||
      manifests.has(row.manifestKey) ||
      agents.has(row.agentId)
    )
      invalid('invalid or duplicate mapping');
    const digest = corpora.get(row.corpusRevision);
    if (digest !== undefined && digest !== row.corpusDigest) invalid('conflicting corpus revision');
    catalog.set(row.catalogKey, row);
    manifests.set(row.manifestKey, row);
    agents.add(row.agentId);
    corpora.set(row.corpusRevision, row.corpusDigest);
  }
  for (const { key } of AGENT_CATALOG) {
    if (!catalog.has(key)) invalid('missing catalog mapping');
  }
  return { catalog, manifests };
}

function checkMatrixBindings(
  matrix: ManifestRegressionMatrixInput,
  manifests: ReadonlyMap<string, CatalogManifestMapping>,
  measurements: ReadonlyMap<string, CatalogMeasurement>,
): void {
  const changed = new Map(matrix.changedKeys.map((change) => [change.key, change]));
  function mapping(key: string) {
    const row = manifests.get(key);
    if (!row || !changed.has(key)) invalid('unexpected manifest key');
    return row;
  }

  for (const change of matrix.changedKeys) {
    const row = mapping(change.key);
    if (change.agentId !== row.agentId || change.candidateVersion !== row.manifestVersion)
      invalid('changed manifest mismatch');
  }
  for (const candidate of matrix.candidates) {
    const row = mapping(candidate.key);
    if (
      candidate.agentId !== row.agentId ||
      candidate.version !== row.manifestVersion ||
      candidate.agentVersion !== row.agentVersion
    )
      invalid('candidate inventory mismatch');
  }
  for (const outcome of matrix.conformance) {
    if (outcome.version !== mapping(outcome.key).manifestVersion)
      invalid('conformance revision mismatch');
  }
  const baselineVersions = new Map<string, string>();
  for (const binding of matrix.bindings) {
    const row = mapping(binding.key);
    if (
      baselineVersions.has(binding.key) ||
      binding.agentId !== row.agentId ||
      binding.candidateVersion !== row.manifestVersion ||
      binding.candidateAgentVersion !== row.agentVersion ||
      binding.baselineVersion !== changed.get(binding.key)!.baselineVersion
    )
      invalid('duplicate or mismatched manifest binding');
    baselineVersions.set(binding.key, binding.baselineAgentVersion);
  }

  // Check attribution even when missing conformance would short-circuit the matrix comparison.
  for (const { key, baseline, candidate } of matrix.evaluations) {
    const row = mapping(key);
    const baselineVersion = baselineVersions.get(key);
    if (
      baseline.configuration.agent !== row.agentId ||
      (baselineVersion !== undefined && baseline.configuration.agentVersion !== baselineVersion) ||
      candidate.configuration.agent !== row.agentId ||
      candidate.configuration.agentVersion !== row.agentVersion ||
      candidate.corpusDigest !== row.corpusDigest ||
      baseline.corpusDigest !== row.corpusDigest
    )
      invalid('receipt agent or corpus mismatch');

    const counts = measurements.get(row.catalogKey);
    const metrics = candidate.outcome.metrics;
    if (
      counts &&
      (!metrics ||
        counts.truePositives !== metrics.truePositives ||
        counts.falsePositives !== metrics.falsePositives ||
        counts.falseNegatives !== metrics.falseNegatives)
    )
      invalid('measurement does not match candidate receipt');
  }
}

/** Join one trusted synthetic candidate's evidence without making a release decision. */
export function joinCatalogFloorRegression(
  input: CatalogFloorRegressionInput,
): CatalogFloorRegressionReport {
  const size = AGENT_CATALOG.length;
  const { matrix: source } = input;
  for (const rows of [
    input.mappings,
    input.floors,
    input.measurements,
    source.changedKeys,
    source.candidates,
    source.conformance,
    source.bindings,
    source.evaluations,
  ]) {
    if (!Array.isArray(rows) || rows.length > size) invalid('invalid roster size');
  }
  const { releaseCandidate, mappings, floors, measurements, matrix } = structuredClone(input);
  if (!validId(releaseCandidate)) invalid('invalid release candidate');
  // Never let an omitted policy activate comparePrecision's default tolerance.
  const policy = matrix.policy;
  if (
    !policy ||
    policy.version !== 1 ||
    Object.keys(policy).length !== 2 ||
    !Number.isFinite(policy.maxPrecisionDecline) ||
    policy.maxPrecisionDecline < 0 ||
    policy.maxPrecisionDecline > 1
  )
    invalid('explicit regression policy required');

  const { catalog, manifests } = indexMappings(mappings);
  const coverage = reportCatalogFloorCoverage(floors, measurements);
  const counts = new Map<string, CatalogMeasurement>();
  for (const measurement of measurements) {
    const row = catalog.get(measurement.agentKey)!;
    if (
      row.agentVersion !== measurement.specialistRevision ||
      row.corpusRevision !== measurement.corpusRevision
    )
      invalid('measurement revision mismatch');
    counts.set(measurement.agentKey, measurement);
  }

  const result = evaluateManifestRegressionMatrix(matrix);
  if (!result.entries.length) invalid('invalid manifest matrix evidence');
  checkMatrixBindings(matrix, manifests, counts);
  const regressions = new Map(result.entries.map((entry) => [entry.key, entry]));
  return {
    version: 1,
    releaseCandidate,
    floorSummary: coverage.summary,
    matrixStatus: result.status,
    entries: coverage.entries.map((floor) => {
      const mapping = catalog.get(floor.agentKey)!;
      return { mapping, floor, regression: regressions.get(mapping.manifestKey) ?? null };
    }),
  };
}

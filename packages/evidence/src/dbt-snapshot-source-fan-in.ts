import {
  projectDbtModelLineage,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

/**
 * Detects potential key-namespace overlap when a retained dbt snapshot using the same explicit
 * unique key newly draws rows from multiple physical sources in distinct key namespaces without
 * a source discriminator. Internal offline helper: it does not run dbt, parse SQL, inspect
 * customer data, or infer actual duplicate rows.
 */
export const DBT_SNAPSHOT_SOURCE_FAN_IN_VERSION = '1.0.0';

export const DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS = {
  nodesAndSourcesPerSide: 5000,
  edgesPerSide: 20000,
  traversalStepsPerSnapshotPerSide: 10000,
  snapshotsPerSide: 1000,
  snapshotIds: 1000,
  sourceAnnotationsPerSide: 5000,
  idLength: 512,
  keyLength: 256,
  maxFindings: 1000,
  maxWitnessesPerFinding: 64,
  maxDiagnostics: 1000,
} as const;

export interface DbtSnapshotFanInSnapshotConfig {
  /** Exact dbt node unique_id of a snapshot node (`resource_type === 'snapshot'`). */
  readonly unique_id: string;
  /** Caller-normalized explicit unique key identifier. */
  readonly unique_key: string;
  /**
   * Independent annotation stating whether the unique key contains a source discriminator.
   * Omitting this value leaves the snapshot annotation incomplete and suppresses findings.
   */
  readonly key_has_source_discriminator?: boolean;
}

export interface DbtSnapshotFanInSourceAnnotation {
  /** Exact dbt source unique_id declared in the revision's `sources` array. */
  readonly source_id: string;
  /**
   * Independent annotation identifying the source's key namespace / domain.
   * Omitting this value leaves the source annotation incomplete and suppresses findings.
   */
  readonly key_namespace?: string;
}

export interface DbtSnapshotSourceFanInRevision {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
  readonly snapshots: readonly DbtSnapshotFanInSnapshotConfig[];
  readonly sourceAnnotations: readonly DbtSnapshotFanInSourceAnnotation[];
}

export interface DbtSnapshotSourceFanInInput {
  readonly before: DbtSnapshotSourceFanInRevision;
  readonly after: DbtSnapshotSourceFanInRevision;
  /** Explicit snapshot unique_ids to evaluate. */
  readonly snapshotIds: readonly string[];
}

export interface DbtSnapshotFanInSourceWitness {
  readonly source_id: string;
  readonly key_namespace: string;
  /** One lexicographically smallest route from the snapshot to this source in `after`. */
  readonly node_ids: readonly string[];
  readonly newly_reachable: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotFanInFinding {
  readonly snapshot_id: string;
  readonly unique_key: string;
  readonly risk: 'potential-key-namespace-overlap';
  readonly key_has_source_discriminator: false;
  readonly before_domains: readonly string[];
  readonly after_domains: readonly string[];
  readonly added_domains: readonly string[];
  readonly source_witnesses: readonly DbtSnapshotFanInSourceWitness[];
  readonly witnesses_truncated: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export type DbtSnapshotFanInAnnotationDetail =
  'missing-snapshot-config' | 'missing-discriminator-annotation' | 'missing-key-namespace';

export interface DbtSnapshotFanInDiagnostic {
  readonly side: 'before' | 'after';
  readonly code:
    'unresolved-node' | 'cycle' | 'incomplete-input' | 'traversal-limit' | 'incomplete-annotation';
  readonly snapshot_id: string;
  readonly node_id?: string;
  readonly source_id?: string;
  readonly cycle?: readonly string[];
  readonly detail?: DbtSnapshotFanInAnnotationDetail;
}

export interface DbtSnapshotSourceFanInReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_SOURCE_FAN_IN_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSnapshotFanInFinding[];
  readonly findingsTruncated: boolean;
  readonly diagnostics: readonly DbtSnapshotFanInDiagnostic[];
  readonly diagnosticsTruncated: boolean;
}

const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/;

function fail(): never {
  throw new Error('invalid dbt snapshot source fan-in input');
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const comparePaths = (a: readonly string[], b: readonly string[]): number => {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const cmp = compareText(a[i]!, b[i]!);
    if (cmp !== 0) return cmp;
  }
  return a.length - b.length;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const isDenseArray = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return false;
  }
  return true;
};

const isValidId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.idLength &&
  ID_PATTERN.test(value) &&
  value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');

const isValidKeyText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.keyLength &&
  value.trim().length > 0;

interface NormalizedRevision {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
  readonly nodeById: Map<string, DbtManifestNode>;
  readonly snapshotConfigs: Map<string, DbtSnapshotFanInSnapshotConfig>;
  readonly sourceNamespaces: Map<string, string | undefined>;
}

const normalizeRevision = (revision: unknown): NormalizedRevision => {
  if (
    !isRecord(revision) ||
    !isDenseArray(revision.nodes) ||
    !isDenseArray(revision.sources) ||
    !isDenseArray(revision.snapshots) ||
    !isDenseArray(revision.sourceAnnotations) ||
    revision.nodes.length + revision.sources.length >
      DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.nodesAndSourcesPerSide ||
    revision.snapshots.length > DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.snapshotsPerSide ||
    revision.sourceAnnotations.length > DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.sourceAnnotationsPerSide
  )
    fail();

  const nodeById = new Map<string, DbtManifestNode>();
  const normalizedNodes: DbtManifestNode[] = [];
  for (const rawNode of revision.nodes) {
    if (
      !isRecord(rawNode) ||
      !isValidId(rawNode.unique_id) ||
      typeof rawNode.resource_type !== 'string' ||
      rawNode.resource_type.length === 0 ||
      nodeById.has(rawNode.unique_id)
    )
      fail();
    let dependsOn: DbtManifestNode['depends_on'];
    if (rawNode.depends_on !== undefined) {
      if (!isRecord(rawNode.depends_on)) fail();
      if (rawNode.depends_on.nodes !== undefined) {
        if (!isDenseArray(rawNode.depends_on.nodes)) fail();
        const seen = new Set<string>();
        const deps: string[] = [];
        for (const dep of rawNode.depends_on.nodes) {
          if (!isValidId(dep) || seen.has(dep)) fail();
          seen.add(dep);
          deps.push(dep);
        }
        dependsOn = { nodes: deps };
      } else {
        dependsOn = {};
      }
    }
    const node: DbtManifestNode = {
      unique_id: rawNode.unique_id,
      resource_type: rawNode.resource_type,
      ...(dependsOn !== undefined ? { depends_on: dependsOn } : {}),
    };
    nodeById.set(node.unique_id, node);
    normalizedNodes.push(node);
  }

  const sourceIds = new Set<string>();
  const normalizedSources: DbtManifestSource[] = [];
  for (const rawSource of revision.sources) {
    if (
      !isRecord(rawSource) ||
      !isValidId(rawSource.unique_id) ||
      sourceIds.has(rawSource.unique_id) ||
      nodeById.has(rawSource.unique_id)
    )
      fail();
    sourceIds.add(rawSource.unique_id);
    normalizedSources.push({ unique_id: rawSource.unique_id });
  }

  const snapshotConfigs = new Map<string, DbtSnapshotFanInSnapshotConfig>();
  for (const rawConfig of revision.snapshots) {
    if (
      !isRecord(rawConfig) ||
      !isValidId(rawConfig.unique_id) ||
      !isValidKeyText(rawConfig.unique_key) ||
      snapshotConfigs.has(rawConfig.unique_id)
    )
      fail();
    if (
      rawConfig.key_has_source_discriminator !== undefined &&
      typeof rawConfig.key_has_source_discriminator !== 'boolean'
    )
      fail();
    const targetNode = nodeById.get(rawConfig.unique_id);
    if (!targetNode || targetNode.resource_type !== 'snapshot') fail();
    snapshotConfigs.set(rawConfig.unique_id, {
      unique_id: rawConfig.unique_id,
      unique_key: rawConfig.unique_key,
      ...(rawConfig.key_has_source_discriminator !== undefined
        ? { key_has_source_discriminator: rawConfig.key_has_source_discriminator }
        : {}),
    });
  }

  const sourceNamespaces = new Map<string, string | undefined>();
  for (const rawAnnotation of revision.sourceAnnotations) {
    if (
      !isRecord(rawAnnotation) ||
      !isValidId(rawAnnotation.source_id) ||
      !sourceIds.has(rawAnnotation.source_id) ||
      sourceNamespaces.has(rawAnnotation.source_id)
    )
      fail();
    if (rawAnnotation.key_namespace !== undefined && !isValidKeyText(rawAnnotation.key_namespace))
      fail();
    sourceNamespaces.set(rawAnnotation.source_id, rawAnnotation.key_namespace);
  }

  return {
    nodes: normalizedNodes,
    sources: normalizedSources,
    nodeById,
    snapshotConfigs,
    sourceNamespaces,
  };
};

const runLineage = (revision: NormalizedRevision, snapshotIds: readonly string[]) => {
  if (snapshotIds.length === 0) {
    return { paths: [] as const, diagnostics: [] as const };
  }
  const targetSet = new Set(snapshotIds);
  // projectDbtModelLineage only accepts resource_type === 'model' in changedModelIds.
  // Original snapshot nodes were already verified to have resource_type === 'snapshot'.
  const projectedNodes: DbtManifestNode[] = revision.nodes.map((node) =>
    targetSet.has(node.unique_id) ? { ...node, resource_type: 'model' } : node,
  );
  return projectDbtModelLineage({
    nodes: projectedNodes,
    sources: revision.sources,
    changedModelIds: snapshotIds,
  });
};

const collectCanonicalPaths = (
  paths: readonly {
    readonly model_id: string;
    readonly source_id: string;
    readonly node_ids: readonly string[];
  }[],
): Map<string, Map<string, readonly string[]>> => {
  const bySnapshot = new Map<string, Map<string, readonly string[]>>();
  for (const path of paths) {
    let bySource = bySnapshot.get(path.model_id);
    if (!bySource) {
      bySource = new Map<string, readonly string[]>();
      bySnapshot.set(path.model_id, bySource);
    }
    const existing = bySource.get(path.source_id);
    if (!existing || comparePaths(path.node_ids, existing) < 0) {
      bySource.set(path.source_id, [...path.node_ids]);
    }
  }
  return bySnapshot;
};

const compareDiagnostics = (a: DbtSnapshotFanInDiagnostic, b: DbtSnapshotFanInDiagnostic): number =>
  compareText(a.snapshot_id, b.snapshot_id) ||
  compareText(a.side, b.side) ||
  compareText(a.code, b.code) ||
  compareText(a.node_id ?? '', b.node_id ?? '') ||
  compareText(a.source_id ?? '', b.source_id ?? '') ||
  compareText(a.detail ?? '', b.detail ?? '') ||
  comparePaths(a.cycle ?? [], b.cycle ?? []);

/**
 * Compares retained dbt snapshots across `before` and `after` manifests using
 * `projectDbtModelLineage` and independent key-namespace / discriminator annotations.
 * Reports potential key-namespace overlap only; evidence is capped at `model_inferred`.
 */
export function detectDbtSnapshotSourceFanIn(
  input: DbtSnapshotSourceFanInInput,
): DbtSnapshotSourceFanInReport {
  if (
    !isRecord(input) ||
    !isDenseArray(input.snapshotIds) ||
    input.snapshotIds.length > DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.snapshotIds
  )
    fail();

  const seenIds = new Set<string>();
  const requestedIds: string[] = [];
  for (const id of input.snapshotIds) {
    if (!isValidId(id) || seenIds.has(id)) fail();
    seenIds.add(id);
    requestedIds.push(id);
  }
  requestedIds.sort(compareText);

  const before = normalizeRevision(input.before);
  const after = normalizeRevision(input.after);

  // Reject ambiguous identities where a requested snapshotId resolves to a non-snapshot node.
  const retainedIds: string[] = [];
  for (const id of requestedIds) {
    const beforeNode = before.nodeById.get(id);
    const afterNode = after.nodeById.get(id);
    if (beforeNode && beforeNode.resource_type !== 'snapshot') fail();
    if (afterNode && afterNode.resource_type !== 'snapshot') fail();
    if (beforeNode && afterNode) {
      retainedIds.push(id);
    }
  }

  let beforeLineage: ReturnType<typeof runLineage>;
  let afterLineage: ReturnType<typeof runLineage>;
  try {
    beforeLineage = runLineage(before, retainedIds);
    afterLineage = runLineage(after, retainedIds);
  } catch {
    fail();
  }

  const diagnostics: DbtSnapshotFanInDiagnostic[] = [];
  const uncertainSnapshots = new Set<string>();

  for (const d of beforeLineage!.diagnostics) {
    uncertainSnapshots.add(d.model_id);
    diagnostics.push({
      side: 'before',
      code: d.code,
      snapshot_id: d.model_id,
      ...(d.node_id !== undefined ? { node_id: d.node_id } : {}),
      ...(d.cycle !== undefined ? { cycle: [...d.cycle] } : {}),
    });
  }
  for (const d of afterLineage!.diagnostics) {
    uncertainSnapshots.add(d.model_id);
    diagnostics.push({
      side: 'after',
      code: d.code,
      snapshot_id: d.model_id,
      ...(d.node_id !== undefined ? { node_id: d.node_id } : {}),
      ...(d.cycle !== undefined ? { cycle: [...d.cycle] } : {}),
    });
  }

  const beforePaths = collectCanonicalPaths(beforeLineage!.paths);
  const afterPaths = collectCanonicalPaths(afterLineage!.paths);

  const findings: DbtSnapshotFanInFinding[] = [];

  for (const snapshotId of retainedIds) {
    if (uncertainSnapshots.has(snapshotId)) continue;

    const beforeConfig = before.snapshotConfigs.get(snapshotId);
    const afterConfig = after.snapshotConfigs.get(snapshotId);
    let annotationMissing = false;
    if (!beforeConfig) {
      diagnostics.push({
        side: 'before',
        code: 'incomplete-annotation',
        snapshot_id: snapshotId,
        detail: 'missing-snapshot-config',
      });
      annotationMissing = true;
    }
    if (!afterConfig) {
      diagnostics.push({
        side: 'after',
        code: 'incomplete-annotation',
        snapshot_id: snapshotId,
        detail: 'missing-snapshot-config',
      });
      annotationMissing = true;
    }
    if (annotationMissing || !beforeConfig || !afterConfig) continue;

    if (beforeConfig.unique_key !== afterConfig.unique_key) continue;

    if (beforeConfig.key_has_source_discriminator === undefined) {
      diagnostics.push({
        side: 'before',
        code: 'incomplete-annotation',
        snapshot_id: snapshotId,
        detail: 'missing-discriminator-annotation',
      });
      annotationMissing = true;
    }
    if (afterConfig.key_has_source_discriminator === undefined) {
      diagnostics.push({
        side: 'after',
        code: 'incomplete-annotation',
        snapshot_id: snapshotId,
        detail: 'missing-discriminator-annotation',
      });
      annotationMissing = true;
    }
    if (annotationMissing) continue;

    if (afterConfig.key_has_source_discriminator === true) continue;

    const beforeSources = beforePaths.get(snapshotId) ?? new Map<string, readonly string[]>();
    const afterSources = afterPaths.get(snapshotId) ?? new Map<string, readonly string[]>();

    const beforeDomains = new Set<string>();
    const afterDomains = new Set<string>();
    let missingNamespace = false;

    for (const sourceId of [...beforeSources.keys()].sort(compareText)) {
      const ns = before.sourceNamespaces.get(sourceId);
      if (ns === undefined) {
        diagnostics.push({
          side: 'before',
          code: 'incomplete-annotation',
          snapshot_id: snapshotId,
          source_id: sourceId,
          detail: 'missing-key-namespace',
        });
        missingNamespace = true;
      } else {
        beforeDomains.add(ns);
      }
    }

    for (const sourceId of [...afterSources.keys()].sort(compareText)) {
      const ns = after.sourceNamespaces.get(sourceId);
      if (ns === undefined) {
        diagnostics.push({
          side: 'after',
          code: 'incomplete-annotation',
          snapshot_id: snapshotId,
          source_id: sourceId,
          detail: 'missing-key-namespace',
        });
        missingNamespace = true;
      } else {
        afterDomains.add(ns);
      }
    }

    if (missingNamespace) continue;

    if (afterDomains.size < 2) continue;

    const addedDomains = [...afterDomains].filter((d) => !beforeDomains.has(d)).sort(compareText);
    const newlyMultiDomain = beforeDomains.size < 2 || addedDomains.length > 0;
    if (!newlyMultiDomain) continue;

    const allWitnesses: DbtSnapshotFanInSourceWitness[] = [...afterSources.entries()]
      .map(([source_id, node_ids]) => ({
        source_id,
        key_namespace: after.sourceNamespaces.get(source_id)!,
        node_ids,
        newly_reachable: !beforeSources.has(source_id),
        evidenceLevel: 'model_inferred' as const,
      }))
      .sort(
        (a, b) =>
          compareText(a.key_namespace, b.key_namespace) || compareText(a.source_id, b.source_id),
      );

    const witnessesTruncated =
      allWitnesses.length > DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.maxWitnessesPerFinding;

    findings.push({
      snapshot_id: snapshotId,
      unique_key: afterConfig.unique_key,
      risk: 'potential-key-namespace-overlap',
      key_has_source_discriminator: false,
      before_domains: [...beforeDomains].sort(compareText),
      after_domains: [...afterDomains].sort(compareText),
      added_domains: addedDomains,
      source_witnesses: allWitnesses.slice(
        0,
        DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.maxWitnessesPerFinding,
      ),
      witnesses_truncated: witnessesTruncated,
      evidenceLevel: 'model_inferred',
    });
  }

  const dedupedDiagnostics = new Map<string, DbtSnapshotFanInDiagnostic>();
  for (const d of diagnostics) dedupedDiagnostics.set(JSON.stringify(d), d);
  const sortedDiagnostics = [...dedupedDiagnostics.values()].sort(compareDiagnostics);
  const diagnosticsTruncated =
    sortedDiagnostics.length > DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.maxDiagnostics;

  const findingsTruncated = findings.length > DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.maxFindings;

  return {
    validatorVersion: DBT_SNAPSHOT_SOURCE_FAN_IN_VERSION,
    evidenceLevel: 'model_inferred',
    findings: findings.slice(0, DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.maxFindings),
    findingsTruncated,
    diagnostics: sortedDiagnostics.slice(0, DBT_SNAPSHOT_SOURCE_FAN_IN_LIMITS.maxDiagnostics),
    diagnosticsTruncated,
  };
}

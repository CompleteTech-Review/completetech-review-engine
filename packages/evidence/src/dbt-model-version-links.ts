import type { DbtManifestNode, DbtManifestSource } from './dbt-model-lineage.js';

/** Reviews version-bound dbt model references using supplied manifests; does not run dbt or read data. */
export const DBT_MODEL_VERSION_LINKS_VERSION = '1.0.0';

const NODE_LIMIT = 5000;
const EDGE_LIMIT = 20000;

export interface DbtModelVersionRef {
  /** Target package name; when omitted, resolves only within the consumer's package_name. */
  readonly package_name?: string;
  /** Target model name (never joined alone across packages). */
  readonly name: string;
  /** Explicit version pin. Omit for an unpinned ref that resolves to latest. */
  readonly version?: string;
  /** Optional caller-supplied resolved unique_id from the manifest graph. */
  readonly resolved_node_id?: string;
}

export interface DbtVersionedModelNode extends DbtManifestNode {
  readonly package_name: string;
  readonly name: string;
  /** Present on versioned model records. */
  readonly version?: string;
  /** Caller-reported latest version for the (package_name, name) model group. */
  readonly latest_version?: string;
  /** Explicit resolved enabled flag. Omitted means unknown (not inferred). */
  readonly enabled?: boolean;
  /** Optional explicit version-bound refs emitted by the caller-decoded manifest. */
  readonly refs?: readonly DbtModelVersionRef[];
}

export interface DbtModelVersionManifest {
  readonly project_id: string;
  readonly target_id: string;
  readonly revision: string;
  readonly nodes: readonly DbtVersionedModelNode[];
  readonly sources?: readonly DbtManifestSource[];
}

export interface DbtRevisionCorrespondence {
  readonly project_id: string;
  readonly target_id: string;
  readonly base_revision: string;
  readonly head_revision: string;
}

export interface DbtModelVersionLinksInput {
  readonly correspondence: DbtRevisionCorrespondence;
  readonly base: DbtModelVersionManifest;
  readonly head: DbtModelVersionManifest;
}

export type DbtModelVersionObservation =
  | {
      readonly kind: 'pinned-version-removed';
      readonly consumer_id: string;
      readonly consumer_package_name: string;
      readonly package_name: string;
      readonly model_name: string;
      readonly pinned_version: string;
      readonly previous_node_id: string;
      readonly current_latest_version?: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly kind: 'pinned-version-disabled';
      readonly consumer_id: string;
      readonly consumer_package_name: string;
      readonly package_name: string;
      readonly model_name: string;
      readonly pinned_version: string;
      readonly node_id: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly kind: 'latest-version-changed';
      readonly consumer_id: string;
      readonly consumer_package_name: string;
      readonly package_name: string;
      readonly model_name: string;
      readonly previous_version: string;
      readonly previous_node_id: string;
      readonly current_version: string;
      readonly current_node_id: string;
      readonly evidenceLevel: 'model_inferred';
    };

export type DbtModelVersionDiagnostic =
  | {
      readonly code: 'disabled-node';
      readonly side: 'base' | 'head';
      readonly consumer_id: string;
      readonly node_id: string;
      readonly package_name: string;
      readonly model_name: string;
      readonly version?: string;
    }
  | {
      readonly code: 'unresolved-node';
      readonly side: 'base' | 'head';
      readonly consumer_id: string;
      readonly node_id: string;
      readonly package_name: string;
      readonly model_name: string;
      readonly version?: string;
    }
  | {
      readonly code: 'incomplete-input';
      readonly side: 'base' | 'head';
      readonly consumer_id: string;
      readonly package_name: string;
      readonly model_name: string;
    }
  | {
      readonly code: 'ambiguous-latest-version';
      readonly side: 'base' | 'head';
      readonly package_name: string;
      readonly model_name: string;
      readonly candidate_versions: readonly string[];
    };

interface ModelGroupResolution {
  readonly package_name: string;
  readonly model_name: string;
  readonly versions: ReadonlyMap<string, DbtVersionedModelNode>;
  readonly latest?: { readonly version: string; readonly node: DbtVersionedModelNode };
  readonly ambiguousCandidates?: readonly string[];
}

interface IndexedManifest {
  readonly nodes: ReadonlyMap<string, DbtVersionedModelNode>;
  readonly sources: ReadonlySet<string>;
  readonly byVersion: ReadonlyMap<string, DbtVersionedModelNode>;
  readonly groups: ReadonlyMap<string, ModelGroupResolution>;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const idOk = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= 512 &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(v) &&
  v.split('/').every((part) => part && part !== '.' && part !== '..');

const isObject = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v);

const groupKey = (packageName: string, modelName: string): string =>
  `${packageName}\u0000${modelName}`;

const versionKey = (packageName: string, modelName: string, version: string): string =>
  `${packageName}\u0000${modelName}\u0000${version}`;

const invalidInput = () => new Error('invalid dbt version link input');
const invalidCorrespondence = () => new Error('invalid dbt revision correspondence');

function validateAndIndexManifest(manifest: DbtModelVersionManifest): IndexedManifest {
  if (!isObject(manifest) || !Array.isArray(manifest.nodes)) throw invalidInput();
  const sourceList = manifest.sources ?? [];
  if (!Array.isArray(sourceList)) throw invalidInput();
  if (manifest.nodes.length + sourceList.length > NODE_LIMIT) throw invalidInput();

  const nodes = new Map<string, DbtVersionedModelNode>();
  const sources = new Set<string>();
  const byVersion = new Map<string, DbtVersionedModelNode>();
  const groupMembers = new Map<string, DbtVersionedModelNode[]>();
  let edges = 0;

  for (const node of manifest.nodes) {
    if (
      !isObject(node) ||
      !idOk(node.unique_id) ||
      typeof node.resource_type !== 'string' ||
      !node.resource_type ||
      !idOk(node.package_name) ||
      !idOk(node.name) ||
      nodes.has(node.unique_id)
    ) {
      throw invalidInput();
    }
    if (node.version !== undefined && !idOk(node.version)) throw invalidInput();
    if (node.latest_version !== undefined && !idOk(node.latest_version)) throw invalidInput();
    if (node.enabled !== undefined && typeof node.enabled !== 'boolean') throw invalidInput();

    if (node.depends_on !== undefined) {
      if (!isObject(node.depends_on)) throw invalidInput();
      if (node.depends_on.nodes !== undefined) {
        if (
          !Array.isArray(node.depends_on.nodes) ||
          node.depends_on.nodes.some((id: unknown) => !idOk(id)) ||
          new Set(node.depends_on.nodes).size !== node.depends_on.nodes.length
        ) {
          throw invalidInput();
        }
        edges += node.depends_on.nodes.length;
      }
    }

    if (node.refs !== undefined) {
      if (!Array.isArray(node.refs)) throw invalidInput();
      for (const ref of node.refs) {
        if (!isObject(ref) || !idOk(ref.name)) throw invalidInput();
        if (ref.package_name !== undefined && !idOk(ref.package_name)) throw invalidInput();
        if (ref.version !== undefined && !idOk(ref.version)) throw invalidInput();
        if (ref.resolved_node_id !== undefined && !idOk(ref.resolved_node_id)) throw invalidInput();
      }
      edges += node.refs.length;
    }

    if (edges > EDGE_LIMIT) throw invalidInput();
    nodes.set(node.unique_id, node);

    if (node.version !== undefined) {
      const vKey = versionKey(node.package_name, node.name, node.version);
      if (byVersion.has(vKey)) throw invalidInput();
      byVersion.set(vKey, node);

      const gKey = groupKey(node.package_name, node.name);
      const members = groupMembers.get(gKey);
      if (members) members.push(node);
      else groupMembers.set(gKey, [node]);
    }
  }

  for (const source of sourceList) {
    if (
      !isObject(source) ||
      !idOk(source.unique_id) ||
      sources.has(source.unique_id) ||
      nodes.has(source.unique_id)
    ) {
      throw invalidInput();
    }
    sources.add(source.unique_id);
  }

  const groups = new Map<string, ModelGroupResolution>();
  for (const [gKey, members] of groupMembers) {
    const first = members[0]!;
    const versions = new Map<string, DbtVersionedModelNode>();
    const declaredLatest = new Set<string>();
    for (const member of members) {
      versions.set(member.version!, member);
      if (member.latest_version !== undefined) declaredLatest.add(member.latest_version);
    }

    if (declaredLatest.size === 1) {
      const [latestVersion] = declaredLatest;
      const latestNode = versions.get(latestVersion!);
      if (latestNode) {
        groups.set(gKey, {
          package_name: first.package_name,
          model_name: first.name,
          versions,
          latest: { version: latestVersion!, node: latestNode },
        });
      } else {
        const candidates = [...new Set([...versions.keys(), latestVersion!])].sort(compare);
        groups.set(gKey, {
          package_name: first.package_name,
          model_name: first.name,
          versions,
          ambiguousCandidates: candidates,
        });
      }
    } else if (declaredLatest.size > 1) {
      const candidates = [...new Set([...versions.keys(), ...declaredLatest])].sort(compare);
      groups.set(gKey, {
        package_name: first.package_name,
        model_name: first.name,
        versions,
        ambiguousCandidates: candidates,
      });
    } else if (versions.size === 1) {
      const single = members[0]!;
      groups.set(gKey, {
        package_name: first.package_name,
        model_name: first.name,
        versions,
        latest: { version: single.version!, node: single },
      });
    } else {
      const candidates = [...versions.keys()].sort(compare);
      groups.set(gKey, {
        package_name: first.package_name,
        model_name: first.name,
        versions,
        ambiguousCandidates: candidates,
      });
    }
  }

  return { nodes, sources, byVersion, groups };
}

function diagnosticSortKey(diagnostic: DbtModelVersionDiagnostic): string {
  switch (diagnostic.code) {
    case 'ambiguous-latest-version':
      return [
        diagnostic.code,
        diagnostic.side,
        diagnostic.package_name,
        diagnostic.model_name,
        diagnostic.candidate_versions.join(','),
      ].join('\u0000');
    case 'incomplete-input':
      return [
        diagnostic.code,
        diagnostic.side,
        diagnostic.consumer_id,
        diagnostic.package_name,
        diagnostic.model_name,
      ].join('\u0000');
    case 'disabled-node':
    case 'unresolved-node':
      return [
        diagnostic.code,
        diagnostic.side,
        diagnostic.consumer_id,
        diagnostic.node_id,
        diagnostic.package_name,
        diagnostic.model_name,
        diagnostic.version ?? '',
      ].join('\u0000');
  }
}

function observationSortKey(observation: DbtModelVersionObservation): string {
  const versionPart =
    observation.kind === 'latest-version-changed'
      ? `${observation.previous_version}\u0000${observation.current_version}`
      : observation.pinned_version;
  return [
    observation.kind,
    observation.consumer_id,
    observation.package_name,
    observation.model_name,
    versionPart,
  ].join('\u0000');
}

/**
 * Compare version-bound dbt model references across two explicitly paired manifests.
 *
 * Missing `depends_on` / `depends_on.nodes` is treated as incomplete input.
 * An explicitly empty `depends_on.nodes` array is treated as complete.
 */
export function reviewDbtModelVersionLinks(input: DbtModelVersionLinksInput): {
  readonly validatorVersion: typeof DBT_MODEL_VERSION_LINKS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly DbtModelVersionObservation[];
  readonly diagnostics: readonly DbtModelVersionDiagnostic[];
} {
  if (!isObject(input) || !isObject(input.correspondence) || !input.base || !input.head) {
    throw invalidInput();
  }
  const { correspondence } = input;
  if (
    !idOk(correspondence.project_id) ||
    !idOk(correspondence.target_id) ||
    !idOk(correspondence.base_revision) ||
    !idOk(correspondence.head_revision)
  ) {
    throw invalidCorrespondence();
  }

  if (
    !isObject(input.base) ||
    !isObject(input.head) ||
    input.base.project_id !== correspondence.project_id ||
    input.head.project_id !== correspondence.project_id ||
    input.base.target_id !== correspondence.target_id ||
    input.head.target_id !== correspondence.target_id ||
    input.base.revision !== correspondence.base_revision ||
    input.head.revision !== correspondence.head_revision
  ) {
    throw invalidCorrespondence();
  }

  const base = validateAndIndexManifest(input.base);
  const head = validateAndIndexManifest(input.head);

  const observations: DbtModelVersionObservation[] = [];
  const diagnostics: DbtModelVersionDiagnostic[] = [];
  const coveredNodeDiagnostics = new Set<string>();

  const recordDiagnostic = (diagnostic: DbtModelVersionDiagnostic): void => {
    diagnostics.push(diagnostic);
    if (diagnostic.code === 'disabled-node' || diagnostic.code === 'unresolved-node') {
      coveredNodeDiagnostics.add(
        `${diagnostic.side}\u0000${diagnostic.consumer_id}\u0000${diagnostic.node_id}`,
      );
    }
  };

  for (const [side, indexed] of [
    ['base', base],
    ['head', head],
  ] as const) {
    for (const group of indexed.groups.values()) {
      if (group.ambiguousCandidates) {
        recordDiagnostic({
          code: 'ambiguous-latest-version',
          side,
          package_name: group.package_name,
          model_name: group.model_name,
          candidate_versions: group.ambiguousCandidates,
        });
      }
    }
  }

  for (const consumer of head.nodes.values()) {
    if (consumer.enabled === false) continue;

    for (const ref of consumer.refs ?? []) {
      const targetPackage = ref.package_name ?? consumer.package_name;
      const gKey = groupKey(targetPackage, ref.name);
      const baseGroup = base.groups.get(gKey);
      const headGroup = head.groups.get(gKey);

      if (ref.version !== undefined) {
        const vKey = versionKey(targetPackage, ref.name, ref.version);
        const headTarget = head.byVersion.get(vKey);
        if (headTarget) {
          if (headTarget.enabled === false) {
            observations.push({
              kind: 'pinned-version-disabled',
              consumer_id: consumer.unique_id,
              consumer_package_name: consumer.package_name,
              package_name: targetPackage,
              model_name: ref.name,
              pinned_version: ref.version,
              node_id: headTarget.unique_id,
              evidenceLevel: 'model_inferred',
            });
            recordDiagnostic({
              code: 'disabled-node',
              side: 'head',
              consumer_id: consumer.unique_id,
              node_id: headTarget.unique_id,
              package_name: targetPackage,
              model_name: ref.name,
              version: ref.version,
            });
          }
          continue;
        }

        const baseTarget = base.byVersion.get(vKey);
        if (baseTarget) {
          const observation: DbtModelVersionObservation =
            headGroup?.latest !== undefined
              ? {
                  kind: 'pinned-version-removed',
                  consumer_id: consumer.unique_id,
                  consumer_package_name: consumer.package_name,
                  package_name: targetPackage,
                  model_name: ref.name,
                  pinned_version: ref.version,
                  previous_node_id: baseTarget.unique_id,
                  current_latest_version: headGroup.latest.version,
                  evidenceLevel: 'model_inferred',
                }
              : {
                  kind: 'pinned-version-removed',
                  consumer_id: consumer.unique_id,
                  consumer_package_name: consumer.package_name,
                  package_name: targetPackage,
                  model_name: ref.name,
                  pinned_version: ref.version,
                  previous_node_id: baseTarget.unique_id,
                  evidenceLevel: 'model_inferred',
                };
          observations.push(observation);
        }

        const missingNodeId =
          ref.resolved_node_id ??
          baseTarget?.unique_id ??
          `model.${targetPackage}.${ref.name}.v${ref.version}`;
        recordDiagnostic({
          code: 'unresolved-node',
          side: 'head',
          consumer_id: consumer.unique_id,
          node_id: missingNodeId,
          package_name: targetPackage,
          model_name: ref.name,
          version: ref.version,
        });
      } else {
        if (
          baseGroup?.latest &&
          headGroup?.latest &&
          !baseGroup.ambiguousCandidates &&
          !headGroup.ambiguousCandidates &&
          (baseGroup.latest.version !== headGroup.latest.version ||
            baseGroup.latest.node.unique_id !== headGroup.latest.node.unique_id)
        ) {
          observations.push({
            kind: 'latest-version-changed',
            consumer_id: consumer.unique_id,
            consumer_package_name: consumer.package_name,
            package_name: targetPackage,
            model_name: ref.name,
            previous_version: baseGroup.latest.version,
            previous_node_id: baseGroup.latest.node.unique_id,
            current_version: headGroup.latest.version,
            current_node_id: headGroup.latest.node.unique_id,
            evidenceLevel: 'model_inferred',
          });
        }

        if (ref.resolved_node_id !== undefined) {
          const resolved = head.nodes.get(ref.resolved_node_id);
          if (resolved?.enabled === false) {
            recordDiagnostic({
              code: 'disabled-node',
              side: 'head',
              consumer_id: consumer.unique_id,
              node_id: resolved.unique_id,
              package_name: resolved.package_name,
              model_name: resolved.name,
              ...(resolved.version !== undefined ? { version: resolved.version } : {}),
            });
          } else if (!resolved && !head.sources.has(ref.resolved_node_id)) {
            recordDiagnostic({
              code: 'unresolved-node',
              side: 'head',
              consumer_id: consumer.unique_id,
              node_id: ref.resolved_node_id,
              package_name: targetPackage,
              model_name: ref.name,
            });
          }
        }
      }
    }
  }

  for (const [side, indexed] of [
    ['base', base],
    ['head', head],
  ] as const) {
    for (const consumer of indexed.nodes.values()) {
      if (consumer.enabled === false) continue;
      if (consumer.depends_on?.nodes === undefined) {
        recordDiagnostic({
          code: 'incomplete-input',
          side,
          consumer_id: consumer.unique_id,
          package_name: consumer.package_name,
          model_name: consumer.name,
        });
        continue;
      }

      for (const depId of consumer.depends_on.nodes) {
        if (indexed.sources.has(depId)) continue;
        const depNode = indexed.nodes.get(depId);
        const key = `${side}\u0000${consumer.unique_id}\u0000${depId}`;
        if (!depNode) {
          if (!coveredNodeDiagnostics.has(key)) {
            recordDiagnostic({
              code: 'unresolved-node',
              side,
              consumer_id: consumer.unique_id,
              node_id: depId,
              package_name: consumer.package_name,
              model_name: consumer.name,
            });
          }
        } else if (depNode.enabled === false && !coveredNodeDiagnostics.has(key)) {
          recordDiagnostic({
            code: 'disabled-node',
            side,
            consumer_id: consumer.unique_id,
            node_id: depId,
            package_name: depNode.package_name,
            model_name: depNode.name,
            ...(depNode.version !== undefined ? { version: depNode.version } : {}),
          });
        }
      }
    }
  }

  const uniqueObservations = new Map<string, DbtModelVersionObservation>();
  for (const observation of observations) {
    uniqueObservations.set(observationSortKey(observation), observation);
  }
  const uniqueDiagnostics = new Map<string, DbtModelVersionDiagnostic>();
  for (const diagnostic of diagnostics) {
    uniqueDiagnostics.set(diagnosticSortKey(diagnostic), diagnostic);
  }

  return {
    validatorVersion: DBT_MODEL_VERSION_LINKS_VERSION,
    evidenceLevel: 'model_inferred',
    observations: [...uniqueObservations.entries()]
      .sort(([a], [b]) => compare(a, b))
      .map(([, value]) => value),
    diagnostics: [...uniqueDiagnostics.entries()]
      .sort(([a], [b]) => compare(a, b))
      .map(([, value]) => value),
  };
}

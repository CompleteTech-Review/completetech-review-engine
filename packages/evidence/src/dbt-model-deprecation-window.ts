/** Compares normalized dbt model version deprecation dates across complete snapshots; it does not run dbt, read SQL, or use the system clock. */
export const DBT_MODEL_DEPRECATION_WINDOW_VERSION = '1.0.0';
const NODE_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const MAX_ID_LENGTH = 512;
const MAX_VERSION_LENGTH = 64;

export interface DbtModelVersionRef {
  readonly package_name: string;
  readonly name: string;
  readonly version?: string;
}

export interface DbtVersionedModelNode {
  readonly unique_id: string;
  readonly package_name: string;
  readonly name: string;
  readonly resource_type: string;
  /** Explicit model version identifier. Undefined for unversioned models. */
  readonly version?: string;
  /** Validated YYYY-MM-DD deprecation date, or null/undefined when not declared. */
  readonly deprecation_date?: string | null;
  /** Explicit upstream dependencies declared by this node. */
  readonly depends_on?: {
    readonly nodes?: readonly string[];
    readonly refs?: readonly DbtModelVersionRef[];
  };
}

export interface DbtDeprecationWindowSnapshot {
  readonly project_id: string;
  readonly complete: boolean;
  readonly nodes: readonly DbtVersionedModelNode[];
}

export interface DbtDeprecationWindowFinding {
  readonly model_id: string;
  readonly package_name: string;
  readonly name: string;
  readonly version: string;
  readonly previous_deprecation_date: string;
  readonly next_deprecation_date: string;
  readonly dependent_model_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export type DbtDeprecationWindowDiagnostic =
  | { readonly code: 'incomplete-inventory'; readonly side: 'before' | 'after' }
  | { readonly code: 'incomplete-dependencies'; readonly model_id: string }
  | {
      readonly code: 'ambiguous-node';
      readonly side: 'before' | 'after';
      readonly package_name: string;
      readonly name: string;
      readonly version: string;
      readonly node_ids: readonly string[];
    }
  | {
      readonly code: 'unversioned-ref';
      readonly model_id: string;
      readonly target_package: string;
      readonly target_name: string;
    }
  | {
      readonly code: 'unresolved-node';
      readonly model_id: string;
      readonly node_id: string;
    }
  | {
      readonly code: 'unresolved-ref';
      readonly model_id: string;
      readonly target_package: string;
      readonly target_name: string;
      readonly target_version: string;
    };

export interface DbtDeprecationWindowResult {
  readonly validatorVersion: typeof DBT_MODEL_DEPRECATION_WINDOW_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtDeprecationWindowFinding[];
  readonly diagnostics: readonly DbtDeprecationWindowDiagnostic[];
}

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const daysInMonth = (year: number, month: number): number => {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
};

const isValidCalendarDate = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12) return false;
  return day >= 1 && day <= daysInMonth(year, month);
};

const idOk = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_ID_LENGTH &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
  value.split('/').every((part) => part && part !== '.' && part !== '..');

const versionOk = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_VERSION_LENGTH &&
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);

const versionKey = (packageName: string, name: string, version: string): string =>
  `${packageName}\u0000${name}\u0000${version}`;

const unversionedKey = (packageName: string, name: string): string => `${packageName}\u0000${name}`;

const refKey = (ref: DbtModelVersionRef): string =>
  `${ref.package_name}\u0000${ref.name}\u0000${ref.version ?? ''}`;

interface IndexedSnapshot {
  readonly complete: boolean;
  readonly byUniqueId: Map<string, DbtVersionedModelNode>;
  readonly byVersion: Map<string, DbtVersionedModelNode[]>;
  readonly versionedNames: Set<string>;
}

/**
 * Surfaces declared dbt model versions whose deprecation date moved earlier
 * while at least one direct downstream model still explicitly depends on that version.
 */
export function compareDbtModelDeprecationWindows(input: {
  readonly before: DbtDeprecationWindowSnapshot;
  readonly after: DbtDeprecationWindowSnapshot;
}): DbtDeprecationWindowResult {
  const invalid = () => new Error('invalid dbt model deprecation window input');

  const validateAndIndex = (snapshot: DbtDeprecationWindowSnapshot): IndexedSnapshot => {
    if (
      !snapshot ||
      typeof snapshot !== 'object' ||
      Array.isArray(snapshot) ||
      !idOk(snapshot.project_id) ||
      typeof snapshot.complete !== 'boolean' ||
      !Array.isArray(snapshot.nodes) ||
      snapshot.nodes.length > NODE_LIMIT
    ) {
      throw invalid();
    }

    const byUniqueId = new Map<string, DbtVersionedModelNode>();
    const byVersion = new Map<string, DbtVersionedModelNode[]>();
    const versionedNames = new Set<string>();
    let edges = 0;

    for (const node of snapshot.nodes) {
      if (
        !node ||
        typeof node !== 'object' ||
        Array.isArray(node) ||
        !idOk(node.unique_id) ||
        !idOk(node.package_name) ||
        !idOk(node.name) ||
        typeof node.resource_type !== 'string' ||
        !node.resource_type ||
        byUniqueId.has(node.unique_id)
      ) {
        throw invalid();
      }
      if (node.version !== undefined && !versionOk(node.version)) {
        throw invalid();
      }
      if (
        node.deprecation_date !== undefined &&
        node.deprecation_date !== null &&
        !isValidCalendarDate(node.deprecation_date)
      ) {
        throw invalid();
      }
      if (node.depends_on !== undefined) {
        if (
          !node.depends_on ||
          typeof node.depends_on !== 'object' ||
          Array.isArray(node.depends_on)
        ) {
          throw invalid();
        }
        if (node.depends_on.nodes !== undefined) {
          if (
            !Array.isArray(node.depends_on.nodes) ||
            node.depends_on.nodes.some((id: unknown) => !idOk(id)) ||
            new Set(node.depends_on.nodes).size !== node.depends_on.nodes.length
          ) {
            throw invalid();
          }
          edges += node.depends_on.nodes.length;
        }
        if (node.depends_on.refs !== undefined) {
          if (!Array.isArray(node.depends_on.refs)) throw invalid();
          const seenRefs = new Set<string>();
          for (const ref of node.depends_on.refs) {
            if (
              !ref ||
              typeof ref !== 'object' ||
              Array.isArray(ref) ||
              !idOk(ref.package_name) ||
              !idOk(ref.name) ||
              (ref.version !== undefined && !versionOk(ref.version))
            ) {
              throw invalid();
            }
            const key = refKey(ref);
            if (seenRefs.has(key)) throw invalid();
            seenRefs.add(key);
          }
          edges += node.depends_on.refs.length;
        }
        if (edges > EDGE_LIMIT) throw invalid();
      }

      byUniqueId.set(node.unique_id, node);
      if (node.resource_type === 'model' && node.version !== undefined) {
        const key = versionKey(node.package_name, node.name, node.version);
        const list = byVersion.get(key) ?? [];
        list.push(node);
        byVersion.set(key, list);
        versionedNames.add(unversionedKey(node.package_name, node.name));
      }
    }

    return { complete: snapshot.complete, byUniqueId, byVersion, versionedNames };
  };

  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const before = validateAndIndex(input.before);
  const after = validateAndIndex(input.after);
  if (input.before.project_id !== input.after.project_id) {
    throw new Error('dbt snapshots must share project_id');
  }

  const diagnostics: DbtDeprecationWindowDiagnostic[] = [];
  if (!before.complete) diagnostics.push({ code: 'incomplete-inventory', side: 'before' });
  if (!after.complete) diagnostics.push({ code: 'incomplete-inventory', side: 'after' });
  if (!before.complete || !after.complete) {
    return {
      validatorVersion: DBT_MODEL_DEPRECATION_WINDOW_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      diagnostics,
    };
  }

  const ambiguousKeys = new Set<string>();
  const collectAmbiguous = (index: IndexedSnapshot, side: 'before' | 'after') => {
    for (const key of [...index.byVersion.keys()].sort(compareStrings)) {
      const nodes = index.byVersion.get(key)!;
      if (nodes.length > 1) {
        ambiguousKeys.add(key);
        const first = nodes[0]!;
        diagnostics.push({
          code: 'ambiguous-node',
          side,
          package_name: first.package_name,
          name: first.name,
          version: first.version!,
          node_ids: nodes.map((n) => n.unique_id).sort(compareStrings),
        });
      }
    }
  };
  collectAmbiguous(before, 'before');
  collectAmbiguous(after, 'after');

  const directDependantsByKey = new Map<string, Set<string>>();
  for (const node of [...after.byUniqueId.values()].sort((a, b) =>
    compareStrings(a.unique_id, b.unique_id),
  )) {
    if (node.resource_type !== 'model') continue;
    const nodeDeps = node.depends_on?.nodes;
    const refDeps = node.depends_on?.refs;
    if (nodeDeps === undefined && refDeps === undefined) {
      diagnostics.push({ code: 'incomplete-dependencies', model_id: node.unique_id });
      continue;
    }

    if (nodeDeps !== undefined) {
      for (const depId of nodeDeps) {
        const target = after.byUniqueId.get(depId);
        if (!target) {
          diagnostics.push({ code: 'unresolved-node', model_id: node.unique_id, node_id: depId });
          continue;
        }
        if (target.resource_type === 'model' && target.version !== undefined) {
          const key = versionKey(target.package_name, target.name, target.version);
          if (!ambiguousKeys.has(key)) {
            const set = directDependantsByKey.get(key) ?? new Set<string>();
            set.add(node.unique_id);
            directDependantsByKey.set(key, set);
          }
        }
      }
    }

    if (refDeps !== undefined) {
      for (const ref of refDeps) {
        if (ref.version === undefined) {
          if (after.versionedNames.has(unversionedKey(ref.package_name, ref.name))) {
            diagnostics.push({
              code: 'unversioned-ref',
              model_id: node.unique_id,
              target_package: ref.package_name,
              target_name: ref.name,
            });
          }
          continue;
        }
        const key = versionKey(ref.package_name, ref.name, ref.version);
        if (ambiguousKeys.has(key)) continue;
        const targets = after.byVersion.get(key);
        if (!targets || targets.length === 0) {
          diagnostics.push({
            code: 'unresolved-ref',
            model_id: node.unique_id,
            target_package: ref.package_name,
            target_name: ref.name,
            target_version: ref.version,
          });
          continue;
        }
        const set = directDependantsByKey.get(key) ?? new Set<string>();
        set.add(node.unique_id);
        directDependantsByKey.set(key, set);
      }
    }
  }

  const findings: DbtDeprecationWindowFinding[] = [];
  for (const key of [...after.byVersion.keys()].sort(compareStrings)) {
    if (ambiguousKeys.has(key)) continue;
    const beforeNodes = before.byVersion.get(key);
    const afterNodes = after.byVersion.get(key);
    if (!beforeNodes || beforeNodes.length !== 1 || !afterNodes || afterNodes.length !== 1) {
      continue;
    }
    const prevNode = beforeNodes[0]!;
    const nextNode = afterNodes[0]!;
    const prevDate = prevNode.deprecation_date;
    const nextDate = nextNode.deprecation_date;
    if (typeof prevDate !== 'string' || typeof nextDate !== 'string') continue;
    if (nextDate >= prevDate) continue;

    const dependants = directDependantsByKey.get(key);
    if (!dependants || dependants.size === 0) continue;

    findings.push({
      model_id: nextNode.unique_id,
      package_name: nextNode.package_name,
      name: nextNode.name,
      version: nextNode.version!,
      previous_deprecation_date: prevDate,
      next_deprecation_date: nextDate,
      dependent_model_ids: [...dependants].sort(compareStrings),
      evidenceLevel: 'model_inferred',
    });
  }

  findings.sort(
    (a, b) =>
      compareStrings(a.package_name, b.package_name) ||
      compareStrings(a.name, b.name) ||
      compareStrings(a.version, b.version) ||
      compareStrings(a.model_id, b.model_id),
  );

  const uniqueDiagnostics = new Map<string, DbtDeprecationWindowDiagnostic>();
  for (const diagnostic of diagnostics) {
    uniqueDiagnostics.set(JSON.stringify(diagnostic), diagnostic);
  }
  const sortedDiagnostics = [...uniqueDiagnostics.entries()]
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([, diagnostic]) => diagnostic);

  return {
    validatorVersion: DBT_MODEL_DEPRECATION_WINDOW_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics: sortedDiagnostics,
  };
}

export const HELM_DISRUPTION_BUDGET_LIMIT = 10_000;

export type HelmDisruptionBudgetWorkloadKind = 'Deployment' | 'StatefulSet';

export type HelmDisruptionBudgetField = 'minAvailable' | 'maxUnavailable';

export interface HelmDisruptionBudgetLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmDisruptionBudgetRef {
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmDisruptionBudgetWorkloadRef {
  readonly kind: HelmDisruptionBudgetWorkloadKind;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmDisruptionBudgetSelector {
  readonly matchLabels?: unknown;
  readonly matchExpressions?: unknown;
}

export interface HelmDisruptionBudgetSpecObservation {
  readonly name: string;
  readonly namespace?: string;
  readonly selector?: HelmDisruptionBudgetSelector;
  readonly minAvailable?: unknown;
  readonly maxUnavailable?: unknown;
}

export interface HelmDisruptionBudgetWorkloadObservation {
  readonly kind: HelmDisruptionBudgetWorkloadKind;
  readonly name: string;
  readonly namespace?: string;
  readonly podTemplateLabels?: Readonly<Record<string, string>>;
  readonly replicas?: unknown;
  readonly dynamicReplicas?: boolean;
}

export type HelmDisruptionBudgetDocument =
  | {
      readonly documentIndex: number;
      readonly kind: 'PodDisruptionBudget';
      readonly pdb: HelmDisruptionBudgetSpecObservation;
      readonly workload?: undefined;
    }
  | {
      readonly documentIndex: number;
      readonly kind: HelmDisruptionBudgetWorkloadKind;
      readonly workload: HelmDisruptionBudgetWorkloadObservation;
      readonly pdb?: undefined;
    };

export interface HelmDisruptionBudgetRender {
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmDisruptionBudgetDocument[];
  }[];
}

export interface HelmDisruptionBudgetRule {
  readonly field: HelmDisruptionBudgetField;
  readonly value: number | string;
}

export interface HelmDisruptionBudgetAssessment {
  readonly replicas: number;
  readonly rule: HelmDisruptionBudgetRule;
  readonly resolvedCount: number;
  readonly allowedDisruptions: number;
  readonly blocksEviction: boolean;
}

export interface HelmDisruptionBudgetFinding {
  readonly code: 'pdb-blocks-voluntary-eviction';
  readonly change: 'modified' | 'added';
  readonly pdb: HelmDisruptionBudgetRef;
  readonly beforePdbLocation?: HelmDisruptionBudgetLocation;
  readonly afterPdbLocation: HelmDisruptionBudgetLocation;
  readonly beforeWorkload?: HelmDisruptionBudgetWorkloadRef;
  readonly afterWorkload: HelmDisruptionBudgetWorkloadRef;
  readonly beforeWorkloadLocation?: HelmDisruptionBudgetLocation;
  readonly afterWorkloadLocation: HelmDisruptionBudgetLocation;
  readonly before?: HelmDisruptionBudgetAssessment;
  readonly after: HelmDisruptionBudgetAssessment;
  readonly message: string;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmDisruptionBudgetMatchRef {
  readonly workload: HelmDisruptionBudgetWorkloadRef;
  readonly location: HelmDisruptionBudgetLocation;
}

export type HelmDisruptionBudgetDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly side: 'before' | 'after';
      readonly completeness: 'incomplete' | 'failed';
    }
  | {
      readonly code:
        | 'ambiguous-pdb'
        | 'unsupported-selector'
        | 'conflicting-disruption-fields'
        | 'missing-disruption-field'
        | 'invalid-disruption-value'
        | 'no-matching-workload'
        | 'dynamic-replica-count'
        | 'invalid-or-non-positive-replicas';
      readonly side: 'before' | 'after';
      readonly pdb: HelmDisruptionBudgetRef;
      readonly location: HelmDisruptionBudgetLocation;
    }
  | {
      readonly code: 'multiple-matching-workloads';
      readonly side: 'before' | 'after';
      readonly pdb: HelmDisruptionBudgetRef;
      readonly location: HelmDisruptionBudgetLocation;
      readonly matches: readonly HelmDisruptionBudgetMatchRef[];
    }
  | {
      readonly code: 'ambiguous-workload';
      readonly side: 'before' | 'after';
      readonly workload: HelmDisruptionBudgetWorkloadRef;
      readonly locations: readonly HelmDisruptionBudgetLocation[];
    };

export interface HelmDisruptionBudgetComparisonResult {
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly HelmDisruptionBudgetFinding[];
  readonly diagnostics: readonly HelmDisruptionBudgetDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const INVALID_INPUT = 'invalid normalized input';
const WORKLOAD_KINDS = new Set<string>(['Deployment', 'StatefulSet']);

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareLocations = (
  a: HelmDisruptionBudgetLocation,
  b: HelmDisruptionBudgetLocation,
): number => compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const comparePdbRefs = (a: HelmDisruptionBudgetRef, b: HelmDisruptionBudgetRef): number =>
  compareStrings(a.namespace ?? '', b.namespace ?? '') || compareStrings(a.name, b.name);

const compareWorkloadRefs = (
  a: HelmDisruptionBudgetWorkloadRef,
  b: HelmDisruptionBudgetWorkloadRef,
): number =>
  compareStrings(a.namespace ?? '', b.namespace ?? '') ||
  compareStrings(a.kind, b.kind) ||
  compareStrings(a.name, b.name);

const fail = (): never => {
  throw new Error(INVALID_INPUT);
};

interface PdbEntry {
  readonly key: string;
  readonly ref: HelmDisruptionBudgetRef;
  readonly location: HelmDisruptionBudgetLocation;
  readonly spec: HelmDisruptionBudgetSpecObservation;
}

interface WorkloadEntry {
  readonly key: string;
  readonly ref: HelmDisruptionBudgetWorkloadRef;
  readonly location: HelmDisruptionBudgetLocation;
  readonly labels: Readonly<Record<string, string>>;
  readonly replicas: unknown;
  readonly dynamicReplicas: boolean;
}

interface ParsedRule {
  readonly field: HelmDisruptionBudgetField;
  readonly value: number | string;
  readonly kind: 'integer' | 'percent';
  readonly numeric: number;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function parseLabels(value: unknown): Record<string, string> | undefined {
  if (!isPlainObject(value)) return undefined;
  const entries = Object.entries(value);
  if (entries.length > HELM_DISRUPTION_BUDGET_LIMIT) fail();
  const labels: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (!identifier(k) || typeof v !== 'string' || v.length > 256) return undefined;
    labels[k] = v;
  }
  return labels;
}

function parseRule(spec: HelmDisruptionBudgetSpecObservation):
  | { readonly ok: true; readonly rule: ParsedRule }
  | {
      readonly ok: false;
      readonly code:
        'conflicting-disruption-fields' | 'missing-disruption-field' | 'invalid-disruption-value';
    } {
  const hasMin = spec.minAvailable !== undefined;
  const hasMax = spec.maxUnavailable !== undefined;
  if (hasMin && hasMax) return { ok: false, code: 'conflicting-disruption-fields' };
  if (!hasMin && !hasMax) return { ok: false, code: 'missing-disruption-field' };

  const field: HelmDisruptionBudgetField = hasMin ? 'minAvailable' : 'maxUnavailable';
  const raw = hasMin ? spec.minAvailable : spec.maxUnavailable;

  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      return { ok: false, code: 'invalid-disruption-value' };
    }
    return { ok: true, rule: { field, value: raw, kind: 'integer', numeric: raw } };
  }

  if (typeof raw === 'string') {
    const match = /^(0|[1-9][0-9]*)%$/.exec(raw);
    if (!match) return { ok: false, code: 'invalid-disruption-value' };
    const percent = Number(match[1]);
    if (!Number.isSafeInteger(percent) || percent < 0 || percent > 100) {
      return { ok: false, code: 'invalid-disruption-value' };
    }
    return { ok: true, rule: { field, value: raw, kind: 'percent', numeric: percent } };
  }

  return { ok: false, code: 'invalid-disruption-value' };
}

function ceilPercent(replicas: number, percent: number): number {
  const product = BigInt(replicas) * BigInt(percent);
  return Number((product + 99n) / 100n);
}

function evaluateRule(rule: ParsedRule, replicas: number): HelmDisruptionBudgetAssessment {
  const resolvedCount =
    rule.kind === 'integer' ? rule.numeric : ceilPercent(replicas, rule.numeric);

  if (rule.field === 'minAvailable') {
    const allowedDisruptions = Math.max(0, replicas - resolvedCount);
    return {
      replicas,
      rule: { field: rule.field, value: rule.value },
      resolvedCount,
      allowedDisruptions,
      blocksEviction: allowedDisruptions === 0,
    };
  }

  const allowedDisruptions = Math.min(replicas, resolvedCount);
  return {
    replicas,
    rule: { field: rule.field, value: rule.value },
    resolvedCount,
    allowedDisruptions,
    blocksEviction: allowedDisruptions === 0,
  };
}

function parseExactMatchLabels(selector: unknown): Record<string, string> | undefined {
  if (!isPlainObject(selector)) return undefined;
  const matchExpressions = selector.matchExpressions;
  if (
    matchExpressions !== undefined &&
    (!Array.isArray(matchExpressions) || matchExpressions.length > 0)
  ) {
    return undefined;
  }
  const labels = parseLabels(selector.matchLabels);
  if (!labels || Object.keys(labels).length === 0) return undefined;
  return labels;
}

function labelsMatch(
  selectorLabels: Readonly<Record<string, string>>,
  podLabels: Readonly<Record<string, string>>,
): boolean {
  for (const [k, v] of Object.entries(selectorLabels)) {
    if (podLabels[k] !== v) return false;
  }
  return true;
}

function collectRender(render: HelmDisruptionBudgetRender) {
  if (
    !render ||
    typeof render !== 'object' ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > HELM_DISRUPTION_BUDGET_LIMIT
  ) {
    fail();
  }

  let documentCount = 0;
  const docKeys = new Set<string>();
  const pdbs = new Map<string, PdbEntry>();
  const pdbCounts = new Map<string, number>();
  const duplicatePdbs = new Set<string>();
  const workloads = new Map<string, WorkloadEntry>();
  const workloadLocations = new Map<string, HelmDisruptionBudgetLocation[]>();
  const workloadRefs = new Map<string, HelmDisruptionBudgetWorkloadRef>();
  const duplicateWorkloads = new Set<string>();

  for (const template of render.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents)) fail();
    documentCount += template.documents.length;
    if (documentCount > HELM_DISRUPTION_BUDGET_LIMIT) fail();

    for (const document of template.documents) {
      if (
        !document ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0
      ) {
        fail();
      }
      const docKey = JSON.stringify([template.path, document.documentIndex]);
      if (docKeys.has(docKey)) fail();
      docKeys.add(docKey);

      const location: HelmDisruptionBudgetLocation = {
        templatePath: template.path,
        documentIndex: document.documentIndex,
      };

      if (document.kind === 'PodDisruptionBudget') {
        const pdb = document.pdb;
        if (
          !pdb ||
          typeof pdb !== 'object' ||
          !identifier(pdb.name) ||
          (pdb.namespace !== undefined && !identifier(pdb.namespace))
        ) {
          fail();
        }
        const ref: HelmDisruptionBudgetRef = {
          name: pdb.name,
          ...(pdb.namespace === undefined ? {} : { namespace: pdb.namespace }),
        };
        const key = JSON.stringify([pdb.namespace ?? null, pdb.name]);
        const count = (pdbCounts.get(key) ?? 0) + 1;
        pdbCounts.set(key, count);
        if (count > 1) {
          duplicatePdbs.add(key);
          continue;
        }
        pdbs.set(key, { key, ref, location, spec: pdb });
        continue;
      }

      if (WORKLOAD_KINDS.has(document.kind)) {
        const workload = document.workload;
        if (
          !workload ||
          typeof workload !== 'object' ||
          workload.kind !== document.kind ||
          !identifier(workload.name) ||
          (workload.namespace !== undefined && !identifier(workload.namespace)) ||
          (workload.dynamicReplicas !== undefined && typeof workload.dynamicReplicas !== 'boolean')
        ) {
          fail();
        }
        const labels =
          workload.podTemplateLabels === undefined
            ? {}
            : (parseLabels(workload.podTemplateLabels) ?? fail());
        const ref: HelmDisruptionBudgetWorkloadRef = {
          kind: workload.kind,
          name: workload.name,
          ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
        };
        const key = JSON.stringify([workload.namespace ?? null, workload.kind, workload.name]);
        const locations = workloadLocations.get(key) ?? [];
        locations.push(location);
        workloadLocations.set(key, locations);
        workloadRefs.set(key, ref);
        if (locations.length > 1) {
          duplicateWorkloads.add(key);
          continue;
        }
        workloads.set(key, {
          key,
          ref,
          location,
          labels,
          replicas: workload.replicas,
          dynamicReplicas: workload.dynamicReplicas ?? false,
        });
        continue;
      }

      fail();
    }
  }

  return {
    pdbs,
    duplicatePdbs,
    workloads,
    workloadLocations,
    workloadRefs,
    duplicateWorkloads,
  };
}

type SideAssessment =
  | {
      readonly ok: true;
      readonly pdb: PdbEntry;
      readonly workload: WorkloadEntry;
      readonly assessment: HelmDisruptionBudgetAssessment;
    }
  | {
      readonly ok: false;
      readonly diagnostic: HelmDisruptionBudgetDiagnostic;
    };

function assessPdb(
  side: 'before' | 'after',
  pdb: PdbEntry,
  inventory: ReturnType<typeof collectRender>,
): SideAssessment {
  if (inventory.duplicatePdbs.has(pdb.key)) {
    return {
      ok: false,
      diagnostic: {
        code: 'ambiguous-pdb',
        side,
        pdb: pdb.ref,
        location: pdb.location,
      },
    };
  }

  const parsedRule = parseRule(pdb.spec);
  if (!parsedRule.ok) {
    return {
      ok: false,
      diagnostic: {
        code: parsedRule.code,
        side,
        pdb: pdb.ref,
        location: pdb.location,
      },
    };
  }

  const selectorLabels = parseExactMatchLabels(pdb.spec.selector);
  if (!selectorLabels) {
    return {
      ok: false,
      diagnostic: {
        code: 'unsupported-selector',
        side,
        pdb: pdb.ref,
        location: pdb.location,
      },
    };
  }

  const matches: WorkloadEntry[] = [];
  for (const workload of inventory.workloads.values()) {
    if (inventory.duplicateWorkloads.has(workload.key)) continue;
    if (workload.ref.namespace !== pdb.ref.namespace) continue;
    if (labelsMatch(selectorLabels, workload.labels)) matches.push(workload);
  }

  if (matches.length === 0) {
    return {
      ok: false,
      diagnostic: {
        code: 'no-matching-workload',
        side,
        pdb: pdb.ref,
        location: pdb.location,
      },
    };
  }

  if (matches.length > 1) {
    matches.sort((a, b) => compareWorkloadRefs(a.ref, b.ref));
    return {
      ok: false,
      diagnostic: {
        code: 'multiple-matching-workloads',
        side,
        pdb: pdb.ref,
        location: pdb.location,
        matches: matches.map((entry) => ({
          workload: entry.ref,
          location: entry.location,
        })),
      },
    };
  }

  const workload = matches[0]!;
  if (workload.dynamicReplicas || workload.replicas === undefined) {
    return {
      ok: false,
      diagnostic: {
        code: 'dynamic-replica-count',
        side,
        pdb: pdb.ref,
        location: pdb.location,
      },
    };
  }

  if (
    typeof workload.replicas !== 'number' ||
    !Number.isSafeInteger(workload.replicas) ||
    workload.replicas < 1
  ) {
    return {
      ok: false,
      diagnostic: {
        code: 'invalid-or-non-positive-replicas',
        side,
        pdb: pdb.ref,
        location: pdb.location,
      },
    };
  }

  const assessment = evaluateRule(parsedRule.rule, workload.replicas);
  return { ok: true, pdb, workload, assessment };
}

/**
 * Compares complete base and head normalized Helm render observations for a
 * PodDisruptionBudget that newly prevents any voluntary eviction at the
 * declared replica count. Emits static_tool evidence only and does not inspect
 * live cluster health.
 */
export function compareHelmDisruptionBudgetFit(input: {
  readonly before: HelmDisruptionBudgetRender;
  readonly after: HelmDisruptionBudgetRender;
}): HelmDisruptionBudgetComparisonResult {
  if (!input || !input.before || !input.after) fail();
  const before = collectRender(input.before);
  const after = collectRender(input.after);

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    const diagnostics: HelmDisruptionBudgetDiagnostic[] = [];
    for (const [side, render] of [
      ['before', input.before],
      ['after', input.after],
    ] as const) {
      if (render.completeness !== 'complete') {
        diagnostics.push({
          code: 'render-unavailable',
          side,
          completeness: render.completeness,
        });
      }
    }
    return {
      status: 'inconclusive',
      findings: [],
      diagnostics,
      evidenceCeiling: 'static_tool',
    };
  }

  const diagnostics: HelmDisruptionBudgetDiagnostic[] = [];
  for (const [side, inventory] of [
    ['before', before],
    ['after', after],
  ] as const) {
    for (const key of inventory.duplicateWorkloads) {
      diagnostics.push({
        code: 'ambiguous-workload',
        side,
        workload: inventory.workloadRefs.get(key)!,
        locations: [...(inventory.workloadLocations.get(key) ?? [])].sort(compareLocations),
      });
    }
  }

  const findings: HelmDisruptionBudgetFinding[] = [];
  const afterKeys = [...after.pdbs.keys()].sort();
  for (const key of afterKeys) {
    const afterPdb = after.pdbs.get(key)!;
    const afterResult = assessPdb('after', afterPdb, after);
    if (!afterResult.ok) {
      diagnostics.push(afterResult.diagnostic);
      continue;
    }

    const beforePdb = before.pdbs.get(key);
    if (!beforePdb) {
      if (afterResult.assessment.blocksEviction) {
        findings.push({
          code: 'pdb-blocks-voluntary-eviction',
          change: 'added',
          pdb: afterPdb.ref,
          afterPdbLocation: afterPdb.location,
          afterWorkload: afterResult.workload.ref,
          afterWorkloadLocation: afterResult.workload.location,
          after: afterResult.assessment,
          message:
            'PodDisruptionBudget newly allows zero voluntary evictions at the declared replica count in offline rendered manifests; live pod health and cluster state were not inspected.',
          evidenceLevel: 'static_tool',
        });
      }
      continue;
    }

    const beforeResult = assessPdb('before', beforePdb, before);
    if (!beforeResult.ok) {
      diagnostics.push(beforeResult.diagnostic);
      continue;
    }

    if (!beforeResult.assessment.blocksEviction && afterResult.assessment.blocksEviction) {
      findings.push({
        code: 'pdb-blocks-voluntary-eviction',
        change: 'modified',
        pdb: afterPdb.ref,
        beforePdbLocation: beforePdb.location,
        afterPdbLocation: afterPdb.location,
        beforeWorkload: beforeResult.workload.ref,
        afterWorkload: afterResult.workload.ref,
        beforeWorkloadLocation: beforeResult.workload.location,
        afterWorkloadLocation: afterResult.workload.location,
        before: beforeResult.assessment,
        after: afterResult.assessment,
        message:
          'PodDisruptionBudget newly allows zero voluntary evictions at the declared replica count in offline rendered manifests; live pod health and cluster state were not inspected.',
        evidenceLevel: 'static_tool',
      });
    }
  }

  findings.sort((a, b) => comparePdbRefs(a.pdb, b.pdb));
  diagnostics.sort((a, b) => {
    const base = compareStrings(a.code, b.code) || compareStrings(a.side, b.side);
    if (base !== 0) return base;
    if (a.code === 'ambiguous-workload' && b.code === 'ambiguous-workload') {
      return compareWorkloadRefs(a.workload, b.workload);
    }
    if (
      a.code !== 'render-unavailable' &&
      b.code !== 'render-unavailable' &&
      a.code !== 'ambiguous-workload' &&
      b.code !== 'ambiguous-workload'
    ) {
      return comparePdbRefs(a.pdb, b.pdb);
    }
    return 0;
  });

  return {
    status: diagnostics.length > 0 ? 'inconclusive' : 'complete',
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}

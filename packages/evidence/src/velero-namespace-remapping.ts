/** Offline review of caller-normalized Velero restore namespace mappings. */
export const VELERO_NAMESPACE_REMAPPING_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroRestoreSourceLocation {
  readonly file: string;
  readonly line: number;
}

export interface VeleroRestoreNamespaceMapping {
  readonly sourceNamespace: string;
  readonly destinationNamespace: string;
  readonly source: VeleroRestoreSourceLocation;
}

export interface VeleroSourceNamespaceInventory {
  readonly clusterId: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly namespaces: readonly string[];
}

export interface VeleroRestorePlan {
  readonly clusterId: string;
  readonly revision: string;
  readonly planId: string;
  readonly selectionMode: 'include' | 'exclude' | 'unsupported';
  readonly extractionComplete: boolean;
  readonly includedNamespaces: readonly string[];
  readonly excludedNamespaces: readonly string[];
  readonly defaultMapping: 'identity' | 'unresolved';
  readonly mappings: readonly VeleroRestoreNamespaceMapping[];
}

export interface VeleroNamespaceRemappingInput {
  readonly plans: readonly VeleroRestorePlan[];
  readonly inventories: readonly VeleroSourceNamespaceInventory[];
}

export type VeleroNamespaceRemappingStatus = 'mapped' | 'excluded' | 'unknown';
export type VeleroNamespaceRemappingReason =
  | 'selection-unsupported'
  | 'incomplete-plan'
  | 'inventory-unavailable'
  | 'incomplete-inventory'
  | 'unresolved-default'
  | 'conflicting-mappings'
  | 'selection-conflict';

export interface VeleroNamespaceRemappingAssessment {
  readonly clusterId: string;
  readonly revision: string;
  readonly planId: string;
  readonly sourceNamespace: string;
  readonly status: VeleroNamespaceRemappingStatus;
  readonly destinationNamespace?: string;
  readonly mapping?: 'identity' | 'remapped';
  readonly reason?: VeleroNamespaceRemappingReason;
  readonly locations: readonly VeleroRestoreSourceLocation[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroNamespaceRemappingConflict {
  readonly clusterId: string;
  readonly revision: string;
  readonly planId: string;
  readonly sourceNamespace: string;
  readonly reason: 'conflicting-mappings' | 'selection-conflict';
  readonly locations: readonly VeleroRestoreSourceLocation[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroNamespaceConvergenceFinding {
  readonly clusterId: string;
  readonly revision: string;
  readonly planId: string;
  readonly destinationNamespace: string;
  readonly sources: readonly {
    readonly namespace: string;
    readonly mapping: 'identity' | 'remapped';
    readonly locations: readonly VeleroRestoreSourceLocation[];
  }[];
  readonly message: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroNamespaceRemappingReport {
  readonly checkerVersion: typeof VELERO_NAMESPACE_REMAPPING_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroNamespaceRemappingAssessment[];
  readonly conflicts: readonly VeleroNamespaceRemappingConflict[];
  readonly findings: readonly VeleroNamespaceConvergenceFinding[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inputs are caller-normalized declarations; this helper does not parse manifests or authenticate plan, cluster, revision, inventory, or source-location provenance.',
  'An identity mapping is resolved only when the plan declares identity as its default and a complete matching inventory confirms the source namespace exists.',
  'Only included source namespaces with resolved mappings participate in convergence findings. Unknown selection, inventory, default, and mapping states are not guessed.',
  'Findings describe multiple configured source namespaces converging on one destination. They do not predict data loss, establish restore behavior, or prove a restore was run.',
  'This helper performs no external reads and never executes a restore. Results remain model_inferred configuration evidence.',
]);

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isDenseArray = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
};
const isIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const isSafeLocationFile = (value: string): boolean => {
  if (value.length < 1 || value.length > 512) return false;
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return false;
  }
  return true;
};
const tupleKey = (...parts: string[]): string => JSON.stringify(parts);
const coordinateKey = (value: { clusterId: string; revision: string; planId: string }): string =>
  tupleKey(value.clusterId, value.revision, value.planId);
const sourceKey = (value: {
  clusterId: string;
  revision: string;
  planId: string;
  sourceNamespace: string;
}): string => tupleKey(value.clusterId, value.revision, value.planId, value.sourceNamespace);
const compareLocation = (a: VeleroRestoreSourceLocation, b: VeleroRestoreSourceLocation): number =>
  compareText(tupleKey(a.file, String(a.line)), tupleKey(b.file, String(b.line)));
const normalizeNamespaces = (value: unknown): string[] => {
  if (!isDenseArray(value) || value.length > ITEM_LIMIT) return fail();
  const result = new Set<string>();
  for (const item of value) {
    if (!isIdentifier(item)) return fail();
    result.add(item);
  }
  return [...result].sort(compareText);
};

interface NormalizedPlan extends VeleroRestorePlan {
  readonly key: string;
}

/** Reviews normalized restore mappings within exact plan, cluster, and revision boundaries. */
export function reviewVeleroNamespaceRemapping(
  input: VeleroNamespaceRemappingInput,
): VeleroNamespaceRemappingReport {
  if (!isRecord(input) || !isDenseArray(input.plans) || !isDenseArray(input.inventories))
    return fail();
  if (input.plans.length > ITEM_LIMIT || input.inventories.length > ITEM_LIMIT) return fail();

  const inventories = new Map<string, VeleroSourceNamespaceInventory>();
  let refs = 0;
  for (const raw of input.inventories) {
    if (
      !isRecord(raw) ||
      !isIdentifier(raw.clusterId) ||
      !isIdentifier(raw.revision) ||
      typeof raw.complete !== 'boolean'
    )
      return fail();
    const namespaces = normalizeNamespaces(raw.namespaces);
    refs += namespaces.length;
    if (refs > REF_LIMIT) return fail();
    const key = tupleKey(raw.clusterId, raw.revision);
    if (inventories.has(key)) return fail();
    inventories.set(key, {
      clusterId: raw.clusterId,
      revision: raw.revision,
      complete: raw.complete,
      namespaces,
    });
  }

  const plans: NormalizedPlan[] = input.plans.map((raw) => {
    if (
      !isRecord(raw) ||
      !isIdentifier(raw.clusterId) ||
      !isIdentifier(raw.revision) ||
      !isIdentifier(raw.planId) ||
      (raw.selectionMode !== 'include' &&
        raw.selectionMode !== 'exclude' &&
        raw.selectionMode !== 'unsupported') ||
      typeof raw.extractionComplete !== 'boolean' ||
      (raw.defaultMapping !== 'identity' && raw.defaultMapping !== 'unresolved') ||
      !isDenseArray(raw.mappings) ||
      raw.mappings.length > ITEM_LIMIT
    )
      return fail();
    const includedNamespaces = normalizeNamespaces(raw.includedNamespaces);
    const excludedNamespaces = normalizeNamespaces(raw.excludedNamespaces);
    refs += includedNamespaces.length + excludedNamespaces.length + raw.mappings.length;
    if (refs > REF_LIMIT) return fail();
    const mappings = raw.mappings.map((entry): VeleroRestoreNamespaceMapping => {
      if (
        !isRecord(entry) ||
        !isIdentifier(entry.sourceNamespace) ||
        !isIdentifier(entry.destinationNamespace) ||
        !isRecord(entry.source) ||
        typeof entry.source.file !== 'string' ||
        !isSafeLocationFile(entry.source.file) ||
        !Number.isSafeInteger(entry.source.line) ||
        (entry.source.line as number) < 1
      )
        return fail();
      return {
        sourceNamespace: entry.sourceNamespace,
        destinationNamespace: entry.destinationNamespace,
        source: { file: entry.source.file, line: entry.source.line as number },
      };
    });
    const plan = {
      clusterId: raw.clusterId,
      revision: raw.revision,
      planId: raw.planId,
      selectionMode: raw.selectionMode,
      extractionComplete: raw.extractionComplete,
      includedNamespaces,
      excludedNamespaces,
      defaultMapping: raw.defaultMapping,
      mappings,
    } as const;
    return { ...plan, key: coordinateKey(plan) };
  });

  const assessments: VeleroNamespaceRemappingAssessment[] = [];
  const conflicts: VeleroNamespaceRemappingConflict[] = [];
  const findings: VeleroNamespaceConvergenceFinding[] = [];
  for (const plan of plans) {
    const inventory = inventories.get(tupleKey(plan.clusterId, plan.revision));
    const names = new Set<string>([
      ...(inventory?.namespaces ?? []),
      ...plan.includedNamespaces,
      ...plan.excludedNamespaces,
      ...plan.mappings.map((mapping) => mapping.sourceNamespace),
    ]);
    const mappingsBySource = new Map<string, VeleroRestoreNamespaceMapping[]>();
    for (const mapping of plan.mappings) {
      const list = mappingsBySource.get(mapping.sourceNamespace);
      if (list) list.push(mapping);
      else mappingsBySource.set(mapping.sourceNamespace, [mapping]);
    }
    const selectedDestinations = new Map<
      string,
      Map<string, { mapping: 'identity' | 'remapped'; locations: VeleroRestoreSourceLocation[] }>
    >();
    for (const sourceNamespace of [...names].sort(compareText)) {
      const included = plan.includedNamespaces.includes(sourceNamespace);
      const excluded = plan.excludedNamespaces.includes(sourceNamespace);
      const sourceMappings = mappingsBySource.get(sourceNamespace) ?? [];
      const locations = sourceMappings.map((item) => item.source).sort(compareLocation);
      const distinctDestinations = new Set(sourceMappings.map((item) => item.destinationNamespace));
      const base = {
        clusterId: plan.clusterId,
        revision: plan.revision,
        planId: plan.planId,
        sourceNamespace,
      };
      if (!plan.extractionComplete) {
        assessments.push({
          ...base,
          status: 'unknown',
          reason: 'incomplete-plan',
          locations,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (distinctDestinations.size > 1) {
        conflicts.push({
          ...base,
          reason: 'conflicting-mappings',
          locations,
          evidenceLevel: 'model_inferred',
        });
        assessments.push({
          ...base,
          status: 'unknown',
          reason: 'conflicting-mappings',
          locations,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (included && excluded) {
        conflicts.push({
          ...base,
          reason: 'selection-conflict',
          locations,
          evidenceLevel: 'model_inferred',
        });
        assessments.push({
          ...base,
          status: 'unknown',
          reason: 'selection-conflict',
          locations,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (excluded) {
        assessments.push({
          ...base,
          status: 'excluded',
          locations,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      let isIncluded = included;
      let selectionReason: VeleroNamespaceRemappingReason | undefined;
      if (plan.selectionMode === 'unsupported') {
        selectionReason = 'selection-unsupported';
        isIncluded = included;
      } else if (!included && plan.selectionMode === 'exclude') {
        if (inventory?.complete && inventory.namespaces.includes(sourceNamespace))
          isIncluded = true;
        else selectionReason = inventory ? 'incomplete-inventory' : 'inventory-unavailable';
      } else if (!included && !inventory?.complete)
        selectionReason = inventory ? 'incomplete-inventory' : 'inventory-unavailable';
      else if (!included) continue;
      if (!isIncluded || selectionReason) {
        assessments.push({
          ...base,
          status: 'unknown',
          reason: selectionReason ?? 'inventory-unavailable',
          locations,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      let destinationNamespace: string | undefined;
      let mappingKind: 'identity' | 'remapped' | undefined;
      let reason: VeleroNamespaceRemappingReason | undefined;
      if (sourceMappings.length) {
        destinationNamespace = sourceMappings[0]!.destinationNamespace;
        mappingKind = destinationNamespace === sourceNamespace ? 'identity' : 'remapped';
      } else if (plan.defaultMapping === 'unresolved') reason = 'unresolved-default';
      else if (!inventory) reason = 'inventory-unavailable';
      else if (!inventory.complete || !inventory.namespaces.includes(sourceNamespace))
        reason = 'incomplete-inventory';
      else {
        destinationNamespace = sourceNamespace;
        mappingKind = 'identity';
      }
      if (!destinationNamespace || !mappingKind || reason) {
        assessments.push({
          ...base,
          status: 'unknown',
          ...(reason ? { reason } : {}),
          locations,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      assessments.push({
        ...base,
        status: 'mapped',
        destinationNamespace,
        mapping: mappingKind,
        locations,
        evidenceLevel: 'model_inferred',
      });
      let group = selectedDestinations.get(destinationNamespace);
      if (!group) {
        group = new Map();
        selectedDestinations.set(destinationNamespace, group);
      }
      const prior = group.get(sourceNamespace);
      if (prior) prior.locations.push(...locations);
      else group.set(sourceNamespace, { mapping: mappingKind, locations: [...locations] });
    }
    for (const [destinationNamespace, sources] of selectedDestinations) {
      if (sources.size < 2) continue;
      findings.push({
        clusterId: plan.clusterId,
        revision: plan.revision,
        planId: plan.planId,
        destinationNamespace,
        sources: [...sources]
          .sort(([a], [b]) => compareText(a, b))
          .map(([namespace, detail]) => ({
            namespace,
            mapping: detail.mapping,
            locations: detail.locations.sort(compareLocation),
          })),
        message: `Distinct included source namespaces converge on destination namespace ${destinationNamespace}. Review the restore mapping declarations.`,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  assessments.sort((a, b) => compareText(sourceKey(a), sourceKey(b)));
  conflicts.sort((a, b) => compareText(sourceKey(a), sourceKey(b)));
  findings.sort((a, b) =>
    compareText(
      tupleKey(a.clusterId, a.revision, a.planId, a.destinationNamespace),
      tupleKey(b.clusterId, b.revision, b.planId, b.destinationNamespace),
    ),
  );
  return {
    checkerVersion: VELERO_NAMESPACE_REMAPPING_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
    conflicts,
    findings,
    limitations: [...LIMITATIONS],
  };
}

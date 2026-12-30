/** Offline projection of caller-normalized Conftest outcomes; no policy is evaluated here. */
export const CONFTEST_RESOURCE_EVIDENCE_VERSION = '1.0.0';

type Outcome = 'fail' | 'warn' | 'pass' | 'skip';
interface ResourceIdentity {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}
export interface ConftestInventoryFile {
  readonly path: string;
  readonly resources: readonly ResourceIdentity[];
}
export interface ConftestReportEntry extends ResourceIdentity {
  readonly path: string;
  readonly ruleId: string;
  readonly status: Outcome;
  readonly toolRevision: string;
  readonly policyRevision: string;
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function checkResource(value: ResourceIdentity): void {
  if (
    !value ||
    typeof value !== 'object' ||
    !Number.isSafeInteger(value.documentIndex) ||
    value.documentIndex < 0 ||
    !identifier(value.apiVersion) ||
    !identifier(value.kind) ||
    !identifier(value.name) ||
    (value.namespace !== undefined && !identifier(value.namespace))
  )
    throw new Error('invalid normalized input');
}
function cleanResource({
  documentIndex,
  apiVersion,
  kind,
  name,
  namespace,
}: ResourceIdentity): ResourceIdentity {
  return {
    documentIndex,
    apiVersion,
    kind,
    name,
    ...(namespace === undefined ? {} : { namespace }),
  };
}
const resourceKey = (path: string, resource: ResourceIdentity) =>
  JSON.stringify([
    path,
    resource.documentIndex,
    resource.apiVersion,
    resource.kind,
    resource.name,
    resource.namespace ?? null,
  ]);
const outcomeKey = (status: Outcome) => JSON.stringify([status]);

/**
 * The caller binds normalized policy results and the manifest inventory to the same
 * reviewed snapshot and attests whether execution was attributable.
 */
export function projectConftestResourceEvidence(input: {
  readonly toolRevision: string;
  readonly policyRevision: string;
  readonly executionAttributed: boolean;
  readonly inventory: readonly ConftestInventoryFile[];
  readonly report: readonly ConftestReportEntry[];
}) {
  if (
    !input ||
    !identifier(input.toolRevision) ||
    !identifier(input.policyRevision) ||
    typeof input.executionAttributed !== 'boolean' ||
    !Array.isArray(input.inventory) ||
    !Array.isArray(input.report) ||
    input.inventory.length > LIMIT ||
    input.report.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const inventory = new Map<string, { path: string; resource: ResourceIdentity }>();
  const paths = new Set<string>();
  for (const file of input.inventory) {
    if (
      !file ||
      !pathValid(file.path) ||
      paths.has(file.path) ||
      !Array.isArray(file.resources) ||
      file.resources.length > LIMIT
    )
      throw new Error('invalid normalized input');
    paths.add(file.path);
    const indexes = new Set<number>();
    for (const resource of file.resources) {
      checkResource(resource);
      if (indexes.has(resource.documentIndex) || inventory.size >= LIMIT)
        throw new Error('invalid normalized input');
      indexes.add(resource.documentIndex);
      inventory.set(resourceKey(file.path, resource), {
        path: file.path,
        resource: cleanResource(resource),
      });
    }
  }

  const matches = new Map<string, Map<string, Map<string, Outcome>>>();
  const unmatched = new Map<string, { path: string; resource: ResourceIdentity; ruleId: string }>();
  for (const entry of input.report) {
    checkResource(entry);
    if (
      !pathValid(entry.path) ||
      !identifier(entry.ruleId) ||
      !['fail', 'warn', 'pass', 'skip'].includes(entry.status)
    )
      throw new Error('invalid normalized input');
    if (entry.toolRevision !== input.toolRevision || entry.policyRevision !== input.policyRevision)
      throw new Error('revision mismatch');

    const id = resourceKey(entry.path, entry);
    if (!inventory.has(id)) {
      unmatched.set(JSON.stringify([id, entry.ruleId]), {
        path: entry.path,
        resource: cleanResource(entry),
        ruleId: entry.ruleId,
      });
      continue;
    }
    const rules = matches.get(id) ?? new Map<string, Map<string, Outcome>>();
    const ruleOutcomes = rules.get(entry.ruleId) ?? new Map<string, Outcome>();
    ruleOutcomes.set(outcomeKey(entry.status), entry.status);
    rules.set(entry.ruleId, ruleOutcomes);
    matches.set(id, rules);
  }

  const diagnostics: {
    code: 'conflicting-results' | 'unmatched-resource';
    path: string;
    resource: ResourceIdentity;
    ruleId: string;
  }[] = [];
  const resources = [...inventory]
    .sort(([a], [b]) => compare(a, b))
    .map(([id, item]) => {
      const observedRules = matches.get(id);
      const rules = [...(observedRules ?? new Map<string, Map<string, Outcome>>())]
        .sort(([a], [b]) => compare(a, b))
        .map(([ruleId, collected]) => {
          if (collected.size > 1) {
            diagnostics.push({
              code: 'conflicting-results',
              ...item,
              ruleId,
            });
            return { ruleId, status: 'conflict' as const };
          }
          const status = collected.values().next().value as Outcome;
          return {
            ruleId,
            status,
            ...(input.executionAttributed ? { evidenceLevel: 'static_tool' as const } : {}),
          };
        });
      return {
        path: item.path,
        ...item.resource,
        status: rules.length === 0 ? ('missing' as const) : ('observed' as const),
        rules,
      };
    });
  for (const [, item] of [...unmatched].sort(([a], [b]) => compare(a, b)))
    diagnostics.push({ code: 'unmatched-resource', ...item });

  return {
    normalizerVersion: CONFTEST_RESOURCE_EVIDENCE_VERSION,
    toolRevision: input.toolRevision,
    policyRevision: input.policyRevision,
    resources,
    diagnostics,
  };
}

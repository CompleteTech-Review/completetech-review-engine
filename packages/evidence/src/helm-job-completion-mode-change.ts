import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Inventory['resources'][number];
type SourceRef = Resource['source'];
type Mode = 'Indexed' | 'NonIndexed';
type Kind = 'Job' | 'CronJob';

export interface HelmJobCompletionModeObservation {
  readonly apiVersion: string;
  readonly kind: Kind;
  readonly name: string;
  readonly namespace?: string;
  /** A caller-resolved effective mode. Omission means the mode is unknown. */
  readonly effectiveMode?: Mode;
}

interface Identity {
  readonly apiVersion: string;
  readonly kind: Kind;
  readonly name: string;
  readonly namespace?: string;
}

interface Change extends Identity {
  readonly code: 'job-completion-mode-changed' | 'cronjob-template-completion-mode-changed';
  readonly beforeMode: Mode;
  readonly afterMode: Mode;
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

interface Uncertain extends Identity {
  readonly code:
    'completion-mode-observation-missing' | 'contradictory-completion-mode-observations';
  readonly revision: 'before' | 'after';
  readonly source: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

interface Diagnostic {
  readonly code: 'render-unavailable' | 'incomparable-render-context';
  readonly evidenceLevel: 'static_tool';
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const key = (r: Pick<Resource, 'apiVersion' | 'kind' | 'name' | 'namespace'>) =>
  JSON.stringify([r.apiVersion, r.kind, r.name, r.namespace ?? null]);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const kinds = new Set<Kind>(['Job', 'CronJob']);

function index(resources: readonly Resource[]) {
  const map = new Map<string, Resource>();
  for (const resource of resources) {
    const id = key(resource);
    if (map.has(id)) throw new Error('invalid normalized input');
    map.set(id, resource);
  }
  return map;
}

function observationsFor(
  resources: Map<string, Resource>,
  observations: readonly HelmJobCompletionModeObservation[],
) {
  if (!Array.isArray(observations) || observations.length > LIMIT)
    throw new Error('invalid normalized input');
  const map = new Map<string, HelmJobCompletionModeObservation[]>();
  for (const observation of observations) {
    if (
      !observation ||
      !identifier(observation.apiVersion) ||
      !kinds.has(observation.kind) ||
      !identifier(observation.name) ||
      (observation.namespace !== undefined && !identifier(observation.namespace)) ||
      (observation.effectiveMode !== undefined &&
        observation.effectiveMode !== 'Indexed' &&
        observation.effectiveMode !== 'NonIndexed')
    )
      throw new Error('invalid normalized input');
    const id = key(observation);
    if (!resources.has(id)) throw new Error('invalid normalized input');
    const current = map.get(id) ?? [];
    current.push(observation);
    map.set(id, current);
  }
  return map;
}

const identity = (resource: Resource): Identity => ({
  apiVersion: resource.apiVersion,
  kind: resource.kind as Kind,
  name: resource.name,
  ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
});

/** Compare explicitly resolved effective completion modes across comparable offline renders. */
export function compareHelmJobCompletionModeChange(input: {
  readonly before: Inventory;
  readonly after: Inventory;
  readonly beforeObservations: readonly HelmJobCompletionModeObservation[];
  readonly afterObservations: readonly HelmJobCompletionModeObservation[];
  readonly renderContext: { readonly before: string; readonly after: string };
}) {
  if (
    !input ||
    !input.before ||
    !input.after ||
    !input.renderContext ||
    !identifier(input.renderContext.before) ||
    !identifier(input.renderContext.after) ||
    input.before.chart?.name !== input.after.chart?.name ||
    !Array.isArray(input.before.resources) ||
    !Array.isArray(input.after.resources) ||
    input.before.resources.length > LIMIT ||
    input.after.resources.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const empty = (code: Diagnostic['code']) => ({
    jobChanges: [] as Change[],
    cronJobTemplateChanges: [] as Change[],
    uncertain: [] as Uncertain[],
    diagnostics: [{ code, evidenceLevel: 'static_tool' as const }],
    evidenceCeiling: 'static_tool' as const,
  });
  if (input.renderContext.before !== input.renderContext.after)
    return empty('incomparable-render-context');
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete')
    return empty('render-unavailable');

  const before = index(input.before.resources);
  const after = index(input.after.resources);
  const beforeObs = observationsFor(before, input.beforeObservations);
  const afterObs = observationsFor(after, input.afterObservations);
  const jobChanges: Change[] = [];
  const cronJobTemplateChanges: Change[] = [];
  const uncertain: Uncertain[] = [];

  for (const id of [...after.keys()].filter((item) => before.has(item)).sort(cmp)) {
    const priorResource = before.get(id)!;
    const currentResource = after.get(id)!;
    if (!kinds.has(priorResource.kind as Kind) || !kinds.has(currentResource.kind as Kind))
      continue;
    const previous = beforeObs.get(id) ?? [];
    const current = afterObs.get(id) ?? [];
    const base = identity(currentResource);
    const getMode = (
      entries: HelmJobCompletionModeObservation[],
      revision: 'before' | 'after',
      source: SourceRef,
    ): Mode | undefined => {
      const modes = new Set(
        entries
          .map((entry) => entry.effectiveMode)
          .filter((mode): mode is Mode => mode !== undefined),
      );
      if (modes.size > 1) {
        uncertain.push({
          ...base,
          code: 'contradictory-completion-mode-observations',
          revision,
          source,
          evidenceLevel: 'static_tool',
        });
        return undefined;
      }
      const resolved = [...modes][0];
      if (!resolved)
        uncertain.push({
          ...base,
          code: 'completion-mode-observation-missing',
          revision,
          source,
          evidenceLevel: 'static_tool',
        });
      return resolved;
    };
    const beforeMode = getMode(previous, 'before', priorResource.source);
    const afterMode = getMode(current, 'after', currentResource.source);
    if (!beforeMode || !afterMode || beforeMode === afterMode) continue;
    const change: Change = {
      ...base,
      code:
        currentResource.kind === 'Job'
          ? 'job-completion-mode-changed'
          : 'cronjob-template-completion-mode-changed',
      beforeMode,
      afterMode,
      beforeSource: priorResource.source,
      afterSource: currentResource.source,
      evidenceLevel: 'static_tool',
    };
    (currentResource.kind === 'Job' ? jobChanges : cronJobTemplateChanges).push(change);
  }
  uncertain.sort(
    (a, b) => cmp(key(a), key(b)) || cmp(a.revision, b.revision) || cmp(a.code, b.code),
  );
  return {
    jobChanges,
    cronJobTemplateChanges,
    uncertain,
    diagnostics: [] as Diagnostic[],
    evidenceCeiling: 'static_tool' as const,
  };
}

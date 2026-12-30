export type HelmCronJobTimeZoneExtraction =
  | { readonly status: 'present'; readonly value: string }
  | { readonly status: 'absent' }
  | { readonly status: 'unknown' };

export interface HelmCronJobTimeZoneRender {
  readonly chart: { readonly name: string; readonly version: string };
  readonly renderRevision: string;
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly {
      readonly documentIndex: number;
      readonly apiVersion: string;
      readonly kind: string;
      readonly name: string;
      readonly namespace?: string;
      readonly schedule: string | null;
      readonly timeZone: HelmCronJobTimeZoneExtraction;
    }[];
  }[];
}

interface SourceLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}
interface TimeZoneChange {
  readonly code: 'cronjob-timezone-changed' | 'cronjob-timezone-removed';
  readonly apiVersion: string;
  readonly kind: 'CronJob';
  readonly name: string;
  readonly namespace?: string;
  readonly schedule: string;
  readonly beforeTimeZone: string;
  readonly afterTimeZone?: string;
  readonly beforeSource: SourceLocation;
  readonly afterSource: SourceLocation;
  readonly evidenceLevel: 'static_tool';
}
interface Unassessed {
  readonly code: 'timezone-extraction-unknown';
  readonly name: string;
  readonly namespace?: string;
  readonly source: SourceLocation;
  readonly evidenceLevel: 'static_tool';
}

const LIMIT = 10_000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const key = (resource: { apiVersion: string; kind: string; name: string; namespace?: string }) =>
  JSON.stringify([resource.namespace ?? null, resource.kind, resource.name]);
const sourceKey = (source: SourceLocation) =>
  JSON.stringify([source.templatePath, source.documentIndex]);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function collect(render: HelmCronJobTimeZoneRender) {
  if (
    !render ||
    !render.chart ||
    !identifier(render.chart.name) ||
    !identifier(render.chart.version) ||
    !identifier(render.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');
  let count = 0;
  const resources = new Map<
    string,
    {
      document: HelmCronJobTimeZoneRender['templates'][number]['documents'][number];
      source: SourceLocation;
    }[]
  >();
  const seenSources = new Set<string>();
  for (const template of render.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
    count += template.documents.length;
    if (count > LIMIT) throw new Error('invalid normalized input');
    for (const document of template.documents) {
      if (
        !document ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !identifier(document.apiVersion) ||
        !identifier(document.kind) ||
        !identifier(document.name) ||
        (document.namespace !== undefined && !identifier(document.namespace)) ||
        (document.schedule !== null &&
          (typeof document.schedule !== 'string' || document.schedule.length > 256)) ||
        !document.timeZone ||
        !['present', 'absent', 'unknown'].includes(document.timeZone.status) ||
        (document.timeZone.status === 'present' &&
          (typeof document.timeZone.value !== 'string' || document.timeZone.value.length > 256))
      )
        throw new Error('invalid normalized input');
      const source = { templatePath: template.path, documentIndex: document.documentIndex };
      const sourceId = sourceKey(source);
      if (seenSources.has(sourceId)) throw new Error('invalid normalized input');
      seenSources.add(sourceId);
      if (document.kind !== 'CronJob') continue;
      const id = key(document);
      const matches = resources.get(id) ?? [];
      matches.push({ document, source });
      resources.set(id, matches);
    }
  }
  return resources;
}

/** Compares timezone declarations for the same CronJob across two complete normalized Helm renders. */
export function compareHelmCronJobTimeZones(input: {
  readonly before: HelmCronJobTimeZoneRender;
  readonly after: HelmCronJobTimeZoneRender;
}) {
  if (!input || !input.before || !input.after) throw new Error('invalid normalized input');
  const empty = (code: 'render-unavailable' | 'incomparable-chart') => ({
    changes: [] as TimeZoneChange[],
    unassessed: [] as Unassessed[],
    diagnostics: [{ code, evidenceLevel: 'static_tool' as const }],
    evidenceCeiling: 'static_tool' as const,
  });
  if (
    input.before.chart?.name !== input.after.chart?.name ||
    input.before.chart?.version !== input.after.chart?.version
  )
    return empty('incomparable-chart');
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete')
    return empty('render-unavailable');
  const before = collect(input.before);
  const after = collect(input.after);
  const changes: TimeZoneChange[] = [];
  const unassessed: Unassessed[] = [];
  const diagnostics: {
    code: 'duplicate-resource';
    name: string;
    namespace?: string;
    evidenceLevel: 'static_tool';
  }[] = [];
  const ambiguous = new Set<string>();
  for (const [id, matches] of [...before, ...after]) {
    if (matches.length > 1) {
      ambiguous.add(id);
      const document = matches[0]!.document;
      diagnostics.push({
        code: 'duplicate-resource',
        name: document.name,
        ...(document.namespace === undefined ? {} : { namespace: document.namespace }),
        evidenceLevel: 'static_tool',
      });
    }
  }
  for (const id of [...new Set([...before.keys(), ...after.keys()])]) {
    if (ambiguous.has(id)) continue;
    const prior = before.get(id)?.[0];
    const current = after.get(id)?.[0];
    if (!prior || !current) continue;
    if (
      prior.document.schedule === null ||
      current.document.schedule === null ||
      prior.document.schedule !== current.document.schedule
    )
      continue;
    const a = prior.document.timeZone;
    const b = current.document.timeZone;
    if (a.status === 'unknown' || b.status === 'unknown') {
      const item = a.status === 'unknown' ? prior : current;
      unassessed.push({
        code: 'timezone-extraction-unknown',
        name: item.document.name,
        ...(item.document.namespace === undefined ? {} : { namespace: item.document.namespace }),
        source: item.source,
        evidenceLevel: 'static_tool',
      });
    } else if (a.status === 'present' && (b.status === 'absent' || a.value !== b.value)) {
      changes.push({
        code: b.status === 'absent' ? 'cronjob-timezone-removed' : 'cronjob-timezone-changed',
        apiVersion: current.document.apiVersion,
        kind: 'CronJob',
        name: current.document.name,
        ...(current.document.namespace === undefined
          ? {}
          : { namespace: current.document.namespace }),
        schedule: current.document.schedule!,
        beforeTimeZone: a.value,
        ...(b.status === 'present' ? { afterTimeZone: b.value } : {}),
        beforeSource: prior.source,
        afterSource: current.source,
        evidenceLevel: 'static_tool',
      });
    }
  }
  const compareIdentity = (
    a: { name: string; namespace?: string },
    b: { name: string; namespace?: string },
  ) => cmp(a.namespace ?? '', b.namespace ?? '') || cmp(a.name, b.name);
  changes.sort(compareIdentity);
  unassessed.sort(compareIdentity);
  diagnostics.sort(compareIdentity);
  return { changes, unassessed, diagnostics, evidenceCeiling: 'static_tool' as const };
}

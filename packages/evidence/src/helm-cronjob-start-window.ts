export interface HelmCronJobStartWindowDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly startingDeadlineSeconds?: number;
  readonly suspended?: boolean;
}

export interface HelmCronJobStartWindowRender {
  readonly chart: { readonly name: string; readonly version: string };
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmCronJobStartWindowDocument[];
  }[];
}

export interface HelmCronJobStartWindowRequirement {
  readonly name: string;
  readonly namespace?: string;
  readonly minimumSeconds: number;
}

const LIMIT = 10_000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/+-]{0,255}$/.test(value);
const sourcePath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const identity = (value: { readonly name: string; readonly namespace?: string }) =>
  JSON.stringify([value.namespace ?? null, value.name]);

/** Compares caller-normalized CronJob start deadlines against explicit recovery budgets. */
export function compareHelmCronJobStartWindows(input: {
  readonly before: HelmCronJobStartWindowRender;
  readonly after: HelmCronJobStartWindowRender;
  readonly requirements: readonly HelmCronJobStartWindowRequirement[];
}) {
  if (!input || !input.before || !input.after || !Array.isArray(input.requirements))
    throw new Error('invalid normalized input');

  const collect = (render: HelmCronJobStartWindowRender) => {
    if (
      !render.chart ||
      !identifier(render.chart.name) ||
      typeof render.chart.version !== 'string' ||
      !identifier(render.chart.version) ||
      !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
      !Array.isArray(render.templates) ||
      render.templates.length > LIMIT
    )
      throw new Error('invalid normalized input');
    const jobs = new Map<
      string,
      {
        document: HelmCronJobStartWindowDocument;
        source: { templatePath: string; documentIndex: number };
      }
    >();
    let documentCount = 0;
    for (const template of render.templates) {
      if (!template || !sourcePath(template.path) || !Array.isArray(template.documents))
        throw new Error('invalid normalized input');
      documentCount += template.documents.length;
      if (documentCount > LIMIT) throw new Error('invalid normalized input');
      for (const document of template.documents) {
        if (
          !document ||
          !Number.isSafeInteger(document.documentIndex) ||
          document.documentIndex < 0 ||
          !identifier(document.apiVersion) ||
          !identifier(document.kind) ||
          !identifier(document.name) ||
          (document.namespace !== undefined && !identifier(document.namespace)) ||
          (document.startingDeadlineSeconds !== undefined &&
            (!Number.isSafeInteger(document.startingDeadlineSeconds) ||
              document.startingDeadlineSeconds < 0)) ||
          (document.suspended !== undefined && typeof document.suspended !== 'boolean')
        )
          throw new Error('invalid normalized input');
        if (document.apiVersion !== 'batch/v1' || document.kind !== 'CronJob') continue;
        const key = identity(document);
        if (jobs.has(key)) throw new Error('invalid normalized input');
        jobs.set(key, {
          document,
          source: { templatePath: template.path, documentIndex: document.documentIndex },
        });
      }
    }
    return jobs;
  };

  const before = collect(input.before);
  const after = collect(input.after);
  if (input.requirements.length > LIMIT) throw new Error('invalid normalized input');
  const requirements = new Map<string, HelmCronJobStartWindowRequirement>();
  const conflicts = new Set<string>();
  for (const requirement of input.requirements) {
    if (
      !requirement ||
      !identifier(requirement.name) ||
      (requirement.namespace !== undefined && !identifier(requirement.namespace)) ||
      !Number.isSafeInteger(requirement.minimumSeconds) ||
      requirement.minimumSeconds < 0
    )
      throw new Error('invalid normalized input');
    const key = identity(requirement);
    const previous = requirements.get(key);
    if (previous && previous.minimumSeconds !== requirement.minimumSeconds) conflicts.add(key);
    else requirements.set(key, requirement);
  }

  type Finding = {
    code: 'start-window-below-requirement';
    name: string;
    namespace?: string;
    beforeSource: { templatePath: string; documentIndex: number };
    afterSource: { templatePath: string; documentIndex: number };
    minimumSeconds: number;
    configuredSeconds: number;
    evidenceLevel: 'static_tool';
  };
  const diagnostics: {
    code: 'incomparable-chart-identity' | 'render-unavailable' | 'conflicting-requirements';
    name?: string;
    namespace?: string;
    evidenceLevel: 'static_tool';
  }[] = [];
  const chartMatches =
    input.before.chart.name === input.after.chart.name &&
    input.before.chart.version === input.after.chart.version;
  const renderComplete =
    input.before.completeness === 'complete' && input.after.completeness === 'complete';
  if (!chartMatches)
    diagnostics.push({ code: 'incomparable-chart-identity', evidenceLevel: 'static_tool' });
  if (!renderComplete)
    diagnostics.push({ code: 'render-unavailable', evidenceLevel: 'static_tool' });

  for (const key of conflicts) {
    const requirement = requirements.get(key)!;
    diagnostics.push({
      code: 'conflicting-requirements',
      name: requirement.name,
      ...(requirement.namespace === undefined ? {} : { namespace: requirement.namespace }),
      evidenceLevel: 'static_tool',
    });
  }

  const findings: Finding[] = [];
  if (chartMatches && renderComplete) {
    for (const [key, requirement] of requirements) {
      if (conflicts.has(key)) continue;
      const prior = before.get(key);
      const current = after.get(key);
      if (!prior || !current || current.document.suspended === true) continue;
      const seconds = current.document.startingDeadlineSeconds;
      const priorSeconds = prior.document.startingDeadlineSeconds;
      if (
        seconds !== undefined &&
        seconds < requirement.minimumSeconds &&
        (priorSeconds === undefined || priorSeconds >= requirement.minimumSeconds)
      )
        findings.push({
          code: 'start-window-below-requirement',
          name: current.document.name,
          ...(current.document.namespace === undefined
            ? {}
            : { namespace: current.document.namespace }),
          beforeSource: prior.source,
          afterSource: current.source,
          minimumSeconds: requirement.minimumSeconds,
          configuredSeconds: seconds,
          evidenceLevel: 'static_tool',
        });
    }
  }
  findings.sort(
    (a, b) =>
      compareStrings(a.namespace ?? '', b.namespace ?? '') || compareStrings(a.name, b.name),
  );
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.code, b.code) ||
      compareStrings(a.namespace ?? '', b.namespace ?? '') ||
      compareStrings(a.name ?? '', b.name ?? ''),
  );
  return {
    schemaVersion: 'helm-cronjob-start-window/v1' as const,
    status:
      chartMatches && renderComplete && conflicts.size === 0
        ? ('complete' as const)
        : ('inconclusive' as const),
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}

export type HelmTerminationHookRenderCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmTerminationHookStatus = 'resolved' | 'unspecified' | 'unassessed' | 'malformed';
export type HelmTerminationHookComparison =
  'within-grace' | 'equal' | 'exceeds' | 'unspecified' | 'unassessed' | 'malformed';

export interface HelmTerminationHookContainer {
  readonly name: string;
  /** A normalized preStop handler observation. Only an exact exec sleep command is assessed. */
  readonly preStop?: unknown;
}

export interface HelmTerminationHookDocument {
  readonly documentIndex: number;
  readonly workload: {
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    /** Kubernetes terminationGracePeriodSeconds, when explicitly declared. */
    readonly terminationGracePeriodSeconds?: unknown;
    readonly containers: readonly HelmTerminationHookContainer[];
  };
}

export interface HelmTerminationHookTemplate {
  readonly path: string;
  readonly documents: readonly HelmTerminationHookDocument[];
}

export interface HelmTerminationHookRender {
  readonly completeness: HelmTerminationHookRenderCompleteness;
  readonly templates: readonly HelmTerminationHookTemplate[];
}

export interface HelmTerminationHookSideObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly status: HelmTerminationHookStatus;
  readonly sleepSeconds?: string;
  readonly graceSeconds?: string;
  readonly comparison?: Exclude<
    HelmTerminationHookComparison,
    'unspecified' | 'unassessed' | 'malformed'
  >;
}

export interface HelmTerminationHookWorkloadIdentity {
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmTerminationHookObservation {
  readonly workload: HelmTerminationHookWorkloadIdentity;
  readonly container: string;
  readonly before: HelmTerminationHookSideObservation;
  readonly after: HelmTerminationHookSideObservation;
  readonly comparison: HelmTerminationHookComparison;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmTerminationHookFinding {
  readonly code: 'prestop-sleep-equals-grace' | 'prestop-sleep-exceeds-grace';
  readonly workload: HelmTerminationHookWorkloadIdentity;
  readonly container: string;
  readonly beforeSource: { readonly templatePath: string; readonly documentIndex: number };
  readonly afterSource: { readonly templatePath: string; readonly documentIndex: number };
  readonly sleepSeconds: string;
  readonly graceSeconds: string;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmTerminationHookDiagnostic {
  readonly code: 'render-unavailable';
  readonly beforeCompleteness: HelmTerminationHookRenderCompleteness;
  readonly afterCompleteness: HelmTerminationHookRenderCompleteness;
  readonly evidenceLevel: 'static_tool';
}

interface Entry {
  readonly workload: HelmTerminationHookWorkloadIdentity;
  readonly container: string;
  readonly observation: HelmTerminationHookSideObservation;
  readonly comparison?: 'within-grace' | 'equal' | 'exceeds';
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

function secondsText(millis: bigint): string {
  const whole = millis / 1000n;
  const remainder = millis % 1000n;
  if (remainder === 0n) return whole.toString();
  return `${whole}.${remainder.toString().padStart(3, '0').replace(/0+$/, '')}`;
}

function parseSleep(value: unknown): bigint | undefined {
  if (!Array.isArray(value) || value.length !== 2 || value[0] !== 'sleep') return undefined;
  const raw = value[1];
  if (typeof raw !== 'string' || raw.length > 64) return undefined;
  const match = /^(\d{1,12})(?:\.(\d{1,3}))?([smh]?)$/.exec(raw);
  if (!match) return undefined;
  const unit = match[3] === 'm' ? 60n : match[3] === 'h' ? 3600n : 1n;
  const fraction = (match[2] ?? '').padEnd(3, '0');
  return (BigInt(match[1]!) * 1000n + BigInt(fraction || '0')) * unit;
}

function parseSide(
  templatePath: string,
  documentIndex: number,
  preStop: unknown,
  grace: unknown,
): Entry['observation'] & { readonly comparison?: Entry['comparison'] } {
  const base = { templatePath, documentIndex };
  if (grace === undefined) return { ...base, status: 'unspecified' };
  if (typeof grace !== 'number' || !Number.isSafeInteger(grace) || grace < 0)
    return { ...base, status: 'malformed' };
  if (preStop === undefined) return { ...base, status: 'unassessed', graceSeconds: String(grace) };
  if (preStop === null || typeof preStop !== 'object' || Array.isArray(preStop))
    return { ...base, status: 'malformed', graceSeconds: String(grace) };
  const handler = preStop as Record<string, unknown>;
  if (handler.exec === undefined)
    return { ...base, status: 'unassessed', graceSeconds: String(grace) };
  if (handler.httpGet !== undefined || handler.tcpSocket !== undefined)
    return { ...base, status: 'unassessed', graceSeconds: String(grace) };
  if (!handler.exec || typeof handler.exec !== 'object' || Array.isArray(handler.exec))
    return { ...base, status: 'malformed', graceSeconds: String(grace) };
  const command = (handler.exec as Record<string, unknown>).command;
  if (!Array.isArray(command) || command[0] !== 'sleep')
    return { ...base, status: 'unassessed', graceSeconds: String(grace) };
  const sleepMillis = parseSleep(command);
  if (sleepMillis === undefined)
    return { ...base, status: 'malformed', graceSeconds: String(grace) };
  const graceMillis = BigInt(grace) * 1000n;
  const comparison =
    sleepMillis < graceMillis ? 'within-grace' : sleepMillis === graceMillis ? 'equal' : 'exceeds';
  return {
    ...base,
    status: 'resolved',
    sleepSeconds: secondsText(sleepMillis),
    graceSeconds: String(grace),
    comparison,
  };
}

function compareEntries(a: Entry, b: Entry): number {
  const left = [a.workload.kind, a.workload.namespace ?? '', a.workload.name, a.container];
  const right = [b.workload.kind, b.workload.namespace ?? '', b.workload.name, b.container];
  for (let i = 0; i < left.length; i += 1) {
    if (left[i]! < right[i]!) return -1;
    if (left[i]! > right[i]!) return 1;
  }
  return 0;
}

function collect(render: HelmTerminationHookRender): Map<string, Entry> {
  if (
    !render ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const entries = new Map<string, Entry>();
  const documents = new Set<string>();
  let count = 0;
  for (const template of render.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
    count += template.documents.length;
    if (count > LIMIT) throw new Error('invalid normalized input');
    for (const document of template.documents) {
      const w = document?.workload;
      if (
        !Number.isSafeInteger(document?.documentIndex) ||
        document.documentIndex < 0 ||
        !w ||
        !identifier(w.kind) ||
        !identifier(w.name) ||
        (w.namespace !== undefined && !identifier(w.namespace)) ||
        !Array.isArray(w.containers) ||
        w.containers.length > LIMIT
      )
        throw new Error('invalid normalized input');
      const docKey = JSON.stringify([template.path, document.documentIndex]);
      if (documents.has(docKey)) throw new Error('invalid normalized input');
      documents.add(docKey);
      const names = new Set<string>();
      for (const c of w.containers) {
        if (!c || !identifier(c.name) || names.has(c.name))
          throw new Error('invalid normalized input');
        names.add(c.name);
        const key = JSON.stringify([w.kind, w.namespace ?? null, w.name, c.name]);
        if (entries.has(key)) throw new Error('invalid normalized input');
        const observation = parseSide(
          template.path,
          document.documentIndex,
          c.preStop,
          w.terminationGracePeriodSeconds,
        );
        entries.set(key, {
          workload: {
            kind: w.kind,
            name: w.name,
            ...(w.namespace === undefined ? {} : { namespace: w.namespace }),
          },
          container: c.name,
          observation,
          ...(observation.comparison === undefined ? {} : { comparison: observation.comparison }),
        });
      }
    }
  }
  return entries;
}

/** Compares exact preStop sleep commands with explicit pod grace periods; no runtime outcome is predicted. */
export function compareHelmPodTerminationHookFit(input: {
  readonly before: HelmTerminationHookRender;
  readonly after: HelmTerminationHookRender;
}): {
  readonly observations: readonly HelmTerminationHookObservation[];
  readonly findings: readonly HelmTerminationHookFinding[];
  readonly diagnostics: readonly HelmTerminationHookDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (!input?.before || !input.after) throw new Error('invalid normalized input');
  const before = collect(input.before);
  const after = collect(input.after);
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete')
    return {
      observations: [],
      findings: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          beforeCompleteness: input.before.completeness,
          afterCompleteness: input.after.completeness,
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    };
  const pairs = [...before.entries()]
    .flatMap(([key, b]) => {
      const a = after.get(key);
      return a ? [{ b, a }] : [];
    })
    .sort((x, y) => compareEntries(x.b, y.b));
  const observations: HelmTerminationHookObservation[] = [];
  const findings: HelmTerminationHookFinding[] = [];
  for (const { b, a } of pairs) {
    const as = a.observation.status;
    const comparison: HelmTerminationHookComparison =
      as !== 'resolved' ? as : a.observation.comparison!;
    observations.push({
      workload: b.workload,
      container: b.container,
      before: b.observation,
      after: a.observation,
      comparison,
      evidenceLevel: 'static_tool',
    });
    const isNew = a.comparison === 'equal' || a.comparison === 'exceeds';
    const wasFlagged = b.comparison === 'equal' || b.comparison === 'exceeds';
    if (isNew && !wasFlagged)
      findings.push({
        code:
          a.comparison === 'equal' ? 'prestop-sleep-equals-grace' : 'prestop-sleep-exceeds-grace',
        workload: b.workload,
        container: b.container,
        beforeSource: {
          templatePath: b.observation.templatePath,
          documentIndex: b.observation.documentIndex,
        },
        afterSource: {
          templatePath: a.observation.templatePath,
          documentIndex: a.observation.documentIndex,
        },
        sleepSeconds: a.observation.sleepSeconds!,
        graceSeconds: a.observation.graceSeconds!,
        evidenceLevel: 'static_tool',
      });
  }
  return { observations, findings, diagnostics: [], evidenceCeiling: 'static_tool' };
}

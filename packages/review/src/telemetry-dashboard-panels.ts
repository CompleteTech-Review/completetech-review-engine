import { z } from 'zod';
import { assessSignalWatchEvidenceForTenant } from './signal-watch-evidence.js';

const identifier = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const comparisonWindowSchema = z
  .strictObject({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
  })
  .refine(({ from, to }) => compareInstants(from, to) < 0, {
    message: 'Comparison window must end after it starts',
  });
const dashboardBindingSchema = z.strictObject({
  dashboardId: identifier,
  dashboardRevision: identifier,
  panelId: identifier,
  queryRef: identifier,
  comparisonWindow: comparisonWindowSchema,
});
const findingSchema = z.strictObject({
  id: identifier,
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  evidenceLevel: z.enum(['model_inferred', 'static_tool']),
  ...dashboardBindingSchema.shape,
});
const observationSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  tenantId: z.string().min(1).max(256),
  findingId: identifier,
  ...dashboardBindingSchema.shape,
  panelName: z.string().max(500).optional(),
  deltas: z.record(z.string().min(1).max(100), z.number().finite()),
  tool: z.literal('grafana-comparison'),
  tier: z.literal(1),
  origin: z.enum(['action', 'alert', 'check-run']),
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
  source: z.enum(['test', 'runtime']),
  evidenceLevel: z.enum(['test_reproduced', 'runtime_verified']),
  evidenceRef: identifier,
});
const inputSchema = z.strictObject({
  tenantId: z.string().min(1).max(256),
  scope: z.strictObject({
    installationId: z.number().int().positive().safe(),
    repositoryId: z.number().int().positive().safe(),
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
  }),
  finding: findingSchema,
  complete: z.boolean(),
  observations: z.array(observationSchema).max(1000),
});

function bindingKey(value: z.infer<typeof observationSchema>) {
  return JSON.stringify([
    value.tenantId,
    value.installationId,
    value.repositoryId,
    value.headSha,
    value.findingId,
    value.dashboardId,
    value.dashboardRevision,
    value.panelId,
    value.queryRef,
    value.comparisonWindow.from,
    value.comparisonWindow.to,
  ]);
}

function instantParts(value: string) {
  const suffix = /(Z|[+-]\d{2}:\d{2})$/i.exec(value)?.[0];
  if (!suffix) throw new Error('Invalid comparison timestamp');
  const body = value.slice(0, -suffix.length);
  const fractionMatch = /\.(\d+)$/.exec(body);
  const wholeSeconds = fractionMatch ? body.slice(0, -fractionMatch[0].length) : body;
  const seconds = Date.parse(`${wholeSeconds}${suffix}`) / 1000;
  return { seconds, fraction: (fractionMatch?.[1] ?? '').replace(/0+$/, '') };
}

function compareInstants(left: string, right: string) {
  const a = instantParts(left);
  const b = instantParts(right);
  if (a.seconds !== b.seconds) return a.seconds < b.seconds ? -1 : 1;
  const width = Math.max(a.fraction.length, b.fraction.length);
  const aFraction = a.fraction.padEnd(width, '0');
  const bFraction = b.fraction.padEnd(width, '0');
  return aFraction === bFraction ? 0 : aFraction < bFraction ? -1 : 1;
}

function referenceAttestationKey(value: z.infer<typeof observationSchema>) {
  return JSON.stringify([
    bindingKey(value),
    value.origin,
    value.source,
    value.outcome,
    value.evidenceLevel,
  ]);
}

/** Assess normalized Grafana observations only after binding them to stable identities. */
export function assessSignalWatchDashboardPanels(input: unknown) {
  const parsed = inputSchema.parse(input);
  const referenceBindings = new Map<string, string>();
  for (const observation of parsed.observations) {
    const key = referenceAttestationKey(observation);
    const previous = referenceBindings.get(observation.evidenceRef);
    if (previous !== undefined && previous !== key) {
      throw new Error('SignalWatch conflicting evidence reference');
    }
    referenceBindings.set(observation.evidenceRef, key);
  }

  const {
    dashboardId: _dashboardId,
    dashboardRevision: _dashboardRevision,
    panelId: _panelId,
    queryRef: _queryRef,
    comparisonWindow: _findingWindow,
    ...findingFields
  } = parsed.finding;
  const observations = parsed.observations.map((item) => {
    const matchesBinding =
      item.findingId === parsed.finding.id &&
      item.dashboardId === parsed.finding.dashboardId &&
      item.dashboardRevision === parsed.finding.dashboardRevision &&
      item.panelId === parsed.finding.panelId &&
      item.queryRef === parsed.finding.queryRef &&
      item.comparisonWindow.from === parsed.finding.comparisonWindow.from &&
      item.comparisonWindow.to === parsed.finding.comparisonWindow.to;
    const {
      panelName: _panelName,
      deltas: _deltas,
      dashboardId: _dashboardId,
      dashboardRevision: _dashboardRevision,
      panelId: _panelId,
      queryRef: _queryRef,
      comparisonWindow: _comparisonWindow,
      ...attestation
    } = item;
    return matchesBinding ? attestation : { ...attestation, outcome: 'inconclusive' as const };
  });

  return assessSignalWatchEvidenceForTenant({
    tenantId: parsed.tenantId,
    scope: parsed.scope,
    finding: findingFields,
    complete: parsed.complete,
    observations,
  });
}

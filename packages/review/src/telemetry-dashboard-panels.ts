import { z } from 'zod';
import { assessSignalWatchEvidenceForTenant } from './signal-watch-evidence.js';

const identifier = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const ISO_INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/;

function parseInstant(value: string): { epochSeconds: bigint; fraction: string } {
  const match = ISO_INSTANT_PATTERN.exec(value);
  if (!match) {
    throw new Error('Invalid SignalWatch comparison window timestamp');
  }
  const [
    ,
    yearText,
    monthText,
    dayText,
    hourText,
    minuteText,
    secondText,
    fractionText = '',
    offsetText,
    offsetSignText,
    offsetHourText,
    offsetMinuteText,
  ] = match;
  const date = new Date(0);
  date.setUTCFullYear(Number(yearText), Number(monthText) - 1, Number(dayText));
  date.setUTCHours(Number(hourText), Number(minuteText), Number(secondText), 0);
  const offsetSeconds =
    offsetText === 'Z'
      ? 0n
      : BigInt(offsetSignText === '-' ? -1 : 1) *
        BigInt(Number(offsetHourText) * 3600 + Number(offsetMinuteText) * 60);
  return {
    epochSeconds: BigInt(date.getTime()) / 1000n - offsetSeconds,
    fraction: fractionText.replace(/0+$/, ''),
  };
}

function isStrictlyIncreasingWindow(window: { from: string; to: string }): boolean {
  const from = parseInstant(window.from);
  const to = parseInstant(window.to);
  if (from.epochSeconds !== to.epochSeconds) {
    return from.epochSeconds < to.epochSeconds;
  }
  return from.fraction < to.fraction;
}

const comparisonWindowSchema = z
  .strictObject({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
  })
  .refine(isStrictlyIncreasingWindow, {
    message: 'SignalWatch comparison window must have from strictly before to',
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

/** Assess normalized Grafana observations only after binding them to stable identities. */
export function assessSignalWatchDashboardPanels(input: unknown) {
  const parsed = inputSchema.parse(input);
  const referenceBindings = new Map<string, string>();
  for (const observation of parsed.observations) {
    const key = bindingKey(observation);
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

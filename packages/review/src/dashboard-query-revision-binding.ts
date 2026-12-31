import { z } from 'zod';
import { assessSignalWatchDashboardPanels } from './telemetry-dashboard-panels.js';

const identifier = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const windowSchema = z.strictObject({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
});
const queryBindingSchema = z.strictObject({
  dashboardId: identifier,
  dashboardRevision: identifier,
  panelId: identifier,
  queryRef: identifier,
  queryRevisionId: identifier.optional(),
  dataSourceId: identifier,
  comparisonWindow: windowSchema,
});
const findingSchema = z.strictObject({
  id: identifier,
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  evidenceLevel: z.enum(['model_inferred', 'static_tool']),
  ...queryBindingSchema.shape,
});
const observationSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  tenantId: z.string().min(1).max(256),
  findingId: identifier,
  ...queryBindingSchema.shape,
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

function referenceBindingKey(item: z.infer<typeof observationSchema>) {
  return JSON.stringify([
    item.tenantId,
    item.installationId,
    item.repositoryId,
    item.headSha,
    item.findingId,
    item.dashboardId,
    item.dashboardRevision,
    item.panelId,
    item.queryRef,
    item.queryRevisionId ?? null,
    item.dataSourceId,
    item.comparisonWindow.from,
    item.comparisonWindow.to,
  ]);
}

/** Bind normalized comparisons to the selected opaque query revision and data source. */
export function assessSignalWatchDashboardQueryRevisionBinding(input: unknown) {
  const parsed = inputSchema.parse(input);
  const references = new Map<string, string>();
  for (const observation of parsed.observations) {
    const key = referenceBindingKey(observation);
    const previous = references.get(observation.evidenceRef);
    if (previous !== undefined && previous !== key) {
      throw new Error('SignalWatch conflicting evidence reference');
    }
    references.set(observation.evidenceRef, key);
  }

  const {
    queryRevisionId: _queryRevisionId,
    dataSourceId: _dataSourceId,
    ...finding
  } = parsed.finding;
  const observations = parsed.observations.map((item) => {
    const matchesQuery =
      parsed.finding.queryRevisionId !== undefined &&
      item.queryRevisionId !== undefined &&
      item.queryRevisionId === parsed.finding.queryRevisionId &&
      item.dataSourceId === parsed.finding.dataSourceId;
    const {
      queryRevisionId: _observationQueryRevisionId,
      dataSourceId: _observationDataSourceId,
      ...attestation
    } = item;
    return matchesQuery ? attestation : { ...attestation, outcome: 'inconclusive' as const };
  });

  return assessSignalWatchDashboardPanels({
    tenantId: parsed.tenantId,
    scope: parsed.scope,
    finding,
    complete: parsed.complete,
    observations,
  });
}

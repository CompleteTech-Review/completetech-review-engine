import { z } from 'zod';
import { assessSignalWatchEvidenceForTenant } from './signal-watch-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const tenantIdSchema = z.string().min(1).max(256);
const labelsSchema = z.custom<Record<string, string>>(
  (value) =>
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([name, label]) => name.length <= 512 && typeof label === 'string' && label.length <= 2048,
    ),
);
const seriesSchema = z.strictObject({
  metricName: z.string().min(1).max(512),
  labels: labelsSchema.default({}),
});
const comparisonSchema = scopeSchema
  .extend({
    comparisonId: z.string().min(1).max(200),
    tenantId: tenantIdSchema,
    tool: z.enum(['grafana-comparison', 'prometheus-comparison']),
    status: z.enum(['verified', 'inconclusive']),
    series: z.array(seriesSchema).max(10_000),
  })
  .strict();
const associationSchema = scopeSchema
  .extend({
    comparisonId: z.string().min(1).max(200),
    tenantId: tenantIdSchema,
    series: seriesSchema,
    findingId: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => value.trim().length > 0),
    origin: z.enum(['action', 'alert', 'check-run']),
    source: z.enum(['test', 'runtime']),
    outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
    evidenceRef: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => value.trim().length > 0),
  })
  .strict();
const inputSchema = z.strictObject({
  tenantId: tenantIdSchema,
  scope: scopeSchema,
  finding: z.strictObject({
    id: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => value.trim().length > 0),
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool']),
  }),
  complete: z.boolean(),
  comparisons: z.array(comparisonSchema).max(1000),
  associations: z.array(associationSchema).max(1000),
});

type Series = z.infer<typeof seriesSchema>;

function seriesKey(series: Series): string {
  return JSON.stringify([
    series.metricName,
    Object.entries(series.labels).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  ]);
}

function referenceBindingKey(association: z.infer<typeof associationSchema>): string {
  return JSON.stringify([
    association.comparisonId,
    seriesKey(association.series),
    association.findingId,
    association.origin,
    association.source,
    association.outcome,
  ]);
}

/**
 * Project trusted normalized comparison records into SignalWatch evidence.
 * Associations must be independently established by the caller and bind a
 * finding to a comparison ID and exact metric plus complete label set.
 */
export function assessSignalComparisonSeriesForTenant(input: unknown) {
  const parsed = inputSchema.parse(input);
  if (parsed.finding.headSha !== parsed.scope.headSha) {
    throw new Error('SignalWatch evidence scope mismatch');
  }
  for (const record of [...parsed.comparisons, ...parsed.associations]) {
    if (
      record.tenantId !== parsed.tenantId ||
      record.installationId !== parsed.scope.installationId ||
      record.repositoryId !== parsed.scope.repositoryId ||
      record.headSha !== parsed.scope.headSha
    ) {
      throw new Error('SignalWatch comparison evidence scope mismatch');
    }
  }

  const comparisonIds = new Set(parsed.comparisons.map((comparison) => comparison.comparisonId));
  if (comparisonIds.size !== parsed.comparisons.length) {
    throw new TypeError('Duplicate comparison ID');
  }
  const referenceBindings = new Map<string, string>();
  const uniqueAssociations = new Map<string, z.infer<typeof associationSchema>>();
  for (const association of parsed.associations) {
    const bindingKey = referenceBindingKey(association);
    const previous = referenceBindings.get(association.evidenceRef);
    if (previous !== undefined && previous !== bindingKey) {
      throw new Error('SignalWatch conflicting evidence reference');
    }
    referenceBindings.set(association.evidenceRef, bindingKey);
    uniqueAssociations.set(association.evidenceRef, association);
  }

  const verifiedSeriesByComparison = new Map(
    parsed.comparisons.map((comparison) => [
      comparison.comparisonId,
      comparison.status === 'verified' ? new Set(comparison.series.map(seriesKey)) : null,
    ]),
  );
  const comparisonById = new Map(
    parsed.comparisons.map((comparison) => [comparison.comparisonId, comparison]),
  );
  const observations = [...uniqueAssociations.values()].flatMap((association) => {
    const comparison = comparisonById.get(association.comparisonId);
    const verifiedSeries = verifiedSeriesByComparison.get(association.comparisonId);
    if (!comparison || !verifiedSeries || !verifiedSeries.has(seriesKey(association.series))) {
      return [];
    }
    return [
      {
        installationId: association.installationId,
        repositoryId: association.repositoryId,
        headSha: association.headSha,
        tenantId: association.tenantId,
        findingId: association.findingId,
        tool: comparison.tool,
        tier: 1 as const,
        origin: association.origin,
        outcome: association.outcome,
        source: association.source,
        evidenceLevel:
          association.source === 'runtime'
            ? ('runtime_verified' as const)
            : ('test_reproduced' as const),
        evidenceRef: association.evidenceRef,
      },
    ];
  });

  return assessSignalWatchEvidenceForTenant({
    tenantId: parsed.tenantId,
    scope: parsed.scope,
    finding: parsed.finding,
    complete: parsed.complete,
    observations,
  });
}

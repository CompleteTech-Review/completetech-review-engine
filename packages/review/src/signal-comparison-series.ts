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

function compareExact(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function seriesKey(series: Series): string {
  return JSON.stringify([
    series.metricName,
    Object.entries(series.labels).sort(([a], [b]) => compareExact(a, b)),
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

  const comparisonIds = new Set<string>();
  const verifiedByComparisonId = new Map<
    string,
    {
      tool: 'grafana-comparison' | 'prometheus-comparison';
      seriesKeys: Set<string>;
    }
  >();
  for (const comparison of parsed.comparisons) {
    if (comparisonIds.has(comparison.comparisonId)) {
      throw new TypeError('Duplicate comparison ID');
    }
    comparisonIds.add(comparison.comparisonId);
    if (comparison.status === 'verified') {
      verifiedByComparisonId.set(comparison.comparisonId, {
        tool: comparison.tool,
        seriesKeys: new Set(comparison.series.map(seriesKey)),
      });
    }
  }
  const observations = parsed.associations.flatMap((association) => {
    const comparison = verifiedByComparisonId.get(association.comparisonId);
    if (!comparison || !comparison.seriesKeys.has(seriesKey(association.series))) {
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

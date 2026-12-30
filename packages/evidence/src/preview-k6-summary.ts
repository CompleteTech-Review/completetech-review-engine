const shaPattern = /^[a-f0-9]{40}$/;

export type PreviewK6ThresholdMapping = {
  sourceMetric: string;
  sourceThreshold: string;
  scenarioId: string;
  metricId: string;
  thresholdId: string;
};

export type PreviewK6ThresholdResult = {
  scenarioId?: string;
  metricId?: string;
  thresholdId?: string;
  status: 'passed' | 'failed' | 'interrupted' | 'unmapped' | 'ambiguous';
};

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function nonblank(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be a nonblank string`);
  }
  return value;
}

function positiveSafeInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive safe integer`);
  }
  return value;
}

/**
 * Normalize the documented boolean threshold subset of a synthetic k6 summary.
 * All identity, head and completion inputs are trusted caller inputs. The k6
 * summary supplies threshold outcomes only; it cannot attest execution or a
 * finding association.
 */
export function normalizePreviewK6Summary(input: {
  summary: unknown;
  preview: { installationId: number; repositoryId: number; headSha: string };
  reviewedHeadSha: string;
  runCompleted: boolean;
  mappings: PreviewK6ThresholdMapping[];
}): {
  scope: { installationId: number; repositoryId: number; headSha: string };
  results: PreviewK6ThresholdResult[];
} {
  const preview = record(input.preview, 'preview');
  const installationId = positiveSafeInteger(preview.installationId, 'installationId');
  const repositoryId = positiveSafeInteger(preview.repositoryId, 'repositoryId');
  const headSha = nonblank(preview.headSha, 'preview headSha');
  const reviewedHeadSha = nonblank(input.reviewedHeadSha, 'reviewedHeadSha');
  if (!shaPattern.test(headSha) || !shaPattern.test(reviewedHeadSha)) {
    throw new Error('head SHA must be a 40 character lowercase hexadecimal value');
  }
  if (headSha !== reviewedHeadSha) throw new Error('preview head does not match reviewed head');
  if (typeof input.runCompleted !== 'boolean') throw new Error('runCompleted must be boolean');
  if (!Array.isArray(input.mappings)) throw new Error('mappings must be an array');

  const mappingKey = (metric: string, threshold: string) => JSON.stringify([metric, threshold]);
  const mappings = new Map<string, PreviewK6ThresholdMapping[]>();
  for (const rawMapping of input.mappings) {
    const item = record(rawMapping, 'mapping');
    const mapping = {
      sourceMetric: nonblank(item.sourceMetric, 'sourceMetric'),
      sourceThreshold: nonblank(item.sourceThreshold, 'sourceThreshold'),
      scenarioId: nonblank(item.scenarioId, 'scenarioId'),
      metricId: nonblank(item.metricId, 'metricId'),
      thresholdId: nonblank(item.thresholdId, 'thresholdId'),
    };
    const key = mappingKey(mapping.sourceMetric, mapping.sourceThreshold);
    mappings.set(key, [...(mappings.get(key) ?? []), mapping]);
  }

  const root = record(input.summary, 'summary');
  const metrics = record(root.metrics, 'summary.metrics');
  const results: PreviewK6ThresholdResult[] = [];
  for (const [sourceMetric, rawMetric] of Object.entries(metrics)) {
    nonblank(sourceMetric, 'summary metric name');
    const metric = record(rawMetric, `metric ${sourceMetric}`);
    const thresholds = record(metric.thresholds, `metric ${sourceMetric}.thresholds`);
    for (const [sourceThreshold, rawThreshold] of Object.entries(thresholds)) {
      nonblank(sourceThreshold, 'summary threshold name');
      const threshold = record(rawThreshold, `threshold ${sourceThreshold}`);
      if (typeof threshold.ok !== 'boolean') {
        throw new Error(`threshold ${sourceThreshold}.ok must be boolean`);
      }
      const matches = mappings.get(mappingKey(sourceMetric, sourceThreshold)) ?? [];
      if (matches.length === 0) {
        results.push({ status: 'unmapped' });
      } else if (matches.length !== 1) {
        results.push({ status: 'ambiguous' });
      } else {
        const [mapping] = matches;
        results.push({
          scenarioId: mapping!.scenarioId,
          metricId: mapping!.metricId,
          thresholdId: mapping!.thresholdId,
          status: input.runCompleted ? (threshold.ok ? 'passed' : 'failed') : 'interrupted',
        });
      }
    }
  }
  return { scope: { installationId, repositoryId, headSha }, results };
}

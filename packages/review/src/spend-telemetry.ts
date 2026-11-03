import {
  detectSpendAnomalies,
  type SpendAnomaly,
  type SpendAnomalyPolicyInput,
  type SpendSnapshot,
} from '@ctr/core';
import type { ReviewTelemetry } from './telemetry.js';

export interface SpendTelemetryContext {
  readonly runId: string;
  readonly tenantId: string;
}

function anomalyAttributes(anomaly: SpendAnomaly): Record<string, string | number | boolean> {
  const attributes: Record<string, string | number | boolean> = { code: anomaly.code };
  if (anomaly.model !== undefined) {
    attributes['model'] = anomaly.model;
  }
  if (anomaly.tool !== undefined) {
    attributes['tool'] = anomaly.tool;
  }
  if (anomaly.actualMicros !== undefined) {
    attributes['actual_micros'] = anomaly.actualMicros;
  }
  if (anomaly.committedMicros !== undefined) {
    attributes['committed_micros'] = anomaly.committedMicros;
  }
  if (anomaly.overageMicros !== undefined) {
    attributes['overage_micros'] = anomaly.overageMicros;
  }
  if (anomaly.unattributedMicros !== undefined) {
    attributes['unattributed_micros'] = anomaly.unattributedMicros;
  }
  if (anomaly.attributedMicros !== undefined) {
    attributes['attributed_micros'] = anomaly.attributedMicros;
  }
  if (anomaly.share !== undefined) {
    attributes['share'] = anomaly.share;
  }
  return attributes;
}

/**
 * Record a spend snapshot on the review telemetry seam and emit one operator-facing
 * structured log for each detected anomaly. Returns the anomalies so the caller can
 * also render them on a dashboard or attach them to a run record.
 */
export function recordSpendTelemetry(
  telemetry: ReviewTelemetry,
  context: SpendTelemetryContext,
  snapshot: SpendSnapshot,
  policy: SpendAnomalyPolicyInput = {},
): readonly SpendAnomaly[] {
  const anomalies = detectSpendAnomalies(snapshot, policy);
  const tenantAttributes = { 'ctr.tenant_id': context.tenantId };

  telemetry.recordHistogram(
    'ctr.spend.committed_micros',
    snapshot.committedMicros,
    tenantAttributes,
  );
  telemetry.recordHistogram('ctr.spend.reserved_micros', snapshot.reservedMicros, tenantAttributes);
  telemetry.recordHistogram('ctr.spend.actual_micros', snapshot.actualMicros, tenantAttributes);
  telemetry.recordHistogram('ctr.spend.settled_micros', snapshot.settledMicros, tenantAttributes);
  telemetry.recordHistogram('ctr.spend.overage_micros', snapshot.overageMicros, tenantAttributes);
  telemetry.recordHistogram('ctr.spend.released_micros', snapshot.releasedMicros, tenantAttributes);
  telemetry.recordHistogram(
    'ctr.spend.unattributed_model_micros',
    snapshot.unattributedModelMicros,
    tenantAttributes,
  );
  telemetry.recordHistogram(
    'ctr.spend.unattributed_tool_micros',
    snapshot.unattributedToolMicros,
    tenantAttributes,
  );

  for (const [model, attribution] of Object.entries(snapshot.byModel)) {
    telemetry.recordHistogram('ctr.spend.model_micros', attribution.actualMicros, {
      ...tenantAttributes,
      model,
    });
    telemetry.recordHistogram('ctr.spend.model_units', attribution.units, {
      ...tenantAttributes,
      model,
    });
  }

  for (const [tool, attribution] of Object.entries(snapshot.byTool)) {
    telemetry.recordHistogram('ctr.spend.tool_micros', attribution.actualMicros, {
      ...tenantAttributes,
      tool,
    });
    telemetry.recordHistogram('ctr.spend.tool_units', attribution.units, {
      ...tenantAttributes,
      tool,
    });
  }

  for (const anomaly of anomalies) {
    telemetry.log({
      level: anomaly.severity === 'critical' ? 'error' : 'warn',
      event: 'spend.anomaly',
      runId: context.runId,
      tenantId: context.tenantId,
      timestamp: new Date().toISOString(),
      attributes: anomalyAttributes(anomaly),
    });
  }

  return anomalies;
}

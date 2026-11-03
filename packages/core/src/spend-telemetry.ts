import { z } from 'zod';

const NonNegativeMicros = z.number().int().min(0);
const NonNegativeUnits = z.number().min(0);

export const SpendReservationStatusSchema = z.enum(['reserved', 'settled', 'released', 'expired']);
export type SpendReservationStatus = z.infer<typeof SpendReservationStatusSchema>;

export const SpendReservationSchema = z
  .object({
    status: SpendReservationStatusSchema,
    requestedCostMicros: NonNegativeMicros,
    reservedCostMicros: NonNegativeMicros,
  })
  .strict();
export type SpendReservation = z.infer<typeof SpendReservationSchema>;

const SpendEventDetailsSchema = z
  .object({
    model: z.string().trim().min(1).optional(),
    tool: z.string().trim().min(1).optional(),
  })
  .catchall(z.unknown());

export const SpendUsageEventSchema = z
  .object({
    kind: z.enum(['model', 'tool', 'review']),
    units: NonNegativeUnits,
    costMicros: NonNegativeMicros,
    details: SpendEventDetailsSchema.default({}),
  })
  .strict();
export type SpendUsageEvent = z.infer<typeof SpendUsageEventSchema>;

export const SpendSettlementSchema = z
  .object({
    settledCostMicros: NonNegativeMicros,
    overageCostMicros: NonNegativeMicros.default(0),
    releasedCostMicros: NonNegativeMicros.default(0),
  })
  .strict();
export type SpendSettlement = z.infer<typeof SpendSettlementSchema>;

export const SpendLedgerInputSchema = z
  .object({
    reservations: z.array(SpendReservationSchema).default([]),
    usageEvents: z.array(SpendUsageEventSchema).default([]),
    settlements: z.array(SpendSettlementSchema).default([]),
  })
  .strict();
export type SpendLedgerInput = z.input<typeof SpendLedgerInputSchema>;

export const SpendAttributionSchema = z
  .object({
    actualMicros: NonNegativeMicros,
    units: NonNegativeUnits,
    events: z.number().int().min(0),
  })
  .strict();
export type SpendAttribution = z.infer<typeof SpendAttributionSchema>;

/**
 * A point-in-time spend snapshot.
 *
 * - `committedMicros` is the sum of every reservation's requested cost: the amount
 *   admitted for review work.
 * - `reservedMicros` is the still-open reservation amount.
 * - `actualMicros` is the sum of usage event costs as they occur.
 * - `settledMicros`, `overageMicros` and `releasedMicros` come from finalized
 *   settlements.
 *
 * Model and tool attribution comes from the usage event `details`; costs on an event
 * whose kind is model/tool but whose attribution is missing are counted separately.
 */
export const SpendSnapshotSchema = z
  .object({
    committedMicros: NonNegativeMicros,
    reservedMicros: NonNegativeMicros,
    actualMicros: NonNegativeMicros,
    settledMicros: NonNegativeMicros,
    overageMicros: NonNegativeMicros,
    releasedMicros: NonNegativeMicros,
    byModel: z.record(z.string().min(1), SpendAttributionSchema),
    byTool: z.record(z.string().min(1), SpendAttributionSchema),
    unattributedModelMicros: NonNegativeMicros,
    unattributedToolMicros: NonNegativeMicros,
  })
  .strict();
export type SpendSnapshot = z.infer<typeof SpendSnapshotSchema>;

function addAttribution(
  target: Map<string, SpendAttribution>,
  key: string,
  event: SpendUsageEvent,
): void {
  const current = target.get(key) ?? { actualMicros: 0, units: 0, events: 0 };
  target.set(key, {
    actualMicros: current.actualMicros + event.costMicros,
    units: current.units + event.units,
    events: current.events + 1,
  });
}

function sortedRecord(
  map: ReadonlyMap<string, SpendAttribution>,
): Record<string, SpendAttribution> {
  return Object.fromEntries(
    [...map.entries()].sort(([left], [right]) => left.localeCompare(right)),
  );
}

/** Aggregate ledger rows into a deterministic spend snapshot. */
export function computeSpendSnapshot(input: SpendLedgerInput): SpendSnapshot {
  const parsed = SpendLedgerInputSchema.parse(input);
  let committedMicros = 0;
  let reservedMicros = 0;
  let actualMicros = 0;
  let settledMicros = 0;
  let overageMicros = 0;
  let releasedMicros = 0;
  let unattributedModelMicros = 0;
  let unattributedToolMicros = 0;
  const byModel = new Map<string, SpendAttribution>();
  const byTool = new Map<string, SpendAttribution>();

  for (const reservation of parsed.reservations) {
    committedMicros += reservation.requestedCostMicros;
    if (reservation.status === 'reserved') {
      reservedMicros += reservation.reservedCostMicros;
    }
  }

  for (const event of parsed.usageEvents) {
    actualMicros += event.costMicros;
    if (event.kind === 'model') {
      if (event.details.model === undefined) {
        unattributedModelMicros += event.costMicros;
      } else {
        addAttribution(byModel, event.details.model, event);
      }
    } else if (event.kind === 'tool') {
      if (event.details.tool === undefined) {
        unattributedToolMicros += event.costMicros;
      } else {
        addAttribution(byTool, event.details.tool, event);
      }
    }
  }

  for (const settlement of parsed.settlements) {
    settledMicros += settlement.settledCostMicros;
    overageMicros += settlement.overageCostMicros;
    releasedMicros += settlement.releasedCostMicros;
  }

  return SpendSnapshotSchema.parse({
    committedMicros,
    reservedMicros,
    actualMicros,
    settledMicros,
    overageMicros,
    releasedMicros,
    byModel: sortedRecord(byModel),
    byTool: sortedRecord(byTool),
    unattributedModelMicros,
    unattributedToolMicros,
  });
}

export const SpendAnomalyCodeSchema = z.enum([
  'actual_exceeds_committed',
  'overage',
  'unattributed_model_spend',
  'unattributed_tool_spend',
  'model_concentration',
  'tool_concentration',
]);
export type SpendAnomalyCode = z.infer<typeof SpendAnomalyCodeSchema>;

export const SpendAnomalySchema = z
  .object({
    code: SpendAnomalyCodeSchema,
    severity: z.enum(['warning', 'critical']),
    message: z.string().min(1),
    actualMicros: NonNegativeMicros.optional(),
    committedMicros: NonNegativeMicros.optional(),
    overageMicros: NonNegativeMicros.optional(),
    unattributedMicros: NonNegativeMicros.optional(),
    attributedMicros: NonNegativeMicros.optional(),
    share: z.number().min(0).max(1).optional(),
    model: z.string().min(1).optional(),
    tool: z.string().min(1).optional(),
  })
  .strict();
export type SpendAnomaly = z.infer<typeof SpendAnomalySchema>;

export const SpendAnomalyPolicySchema = z
  .object({
    maxModelShare: z.number().min(0).max(1).default(0.9),
    maxToolShare: z.number().min(0).max(1).default(0.9),
    minShareMicros: NonNegativeMicros.default(1_000_000),
    alertOnOverage: z.boolean().default(true),
    alertOnUnattributed: z.boolean().default(true),
  })
  .strict();
export type SpendAnomalyPolicyInput = z.input<typeof SpendAnomalyPolicySchema>;
export type SpendAnomalyPolicy = z.infer<typeof SpendAnomalyPolicySchema>;

/**
 * Detect operator-facing spend anomalies. The result is deterministic: alerts are
 * sorted by code and then by model/tool, and all configured thresholds are inclusive
 * bounds (`share > maxShare` triggers; an equal share does not).
 */
export function detectSpendAnomalies(
  snapshot: SpendSnapshot,
  policy: SpendAnomalyPolicyInput = {},
): SpendAnomaly[] {
  const parsedSnapshot = SpendSnapshotSchema.parse(snapshot);
  const parsedPolicy = SpendAnomalyPolicySchema.parse(policy);
  const anomalies: SpendAnomaly[] = [];

  if (parsedSnapshot.actualMicros > parsedSnapshot.committedMicros) {
    anomalies.push(
      SpendAnomalySchema.parse({
        code: 'actual_exceeds_committed',
        severity: 'critical',
        message: `Actual spend ${parsedSnapshot.actualMicros} micros exceeds committed spend ${parsedSnapshot.committedMicros} micros.`,
        actualMicros: parsedSnapshot.actualMicros,
        committedMicros: parsedSnapshot.committedMicros,
      }),
    );
  }

  if (parsedPolicy.alertOnOverage && parsedSnapshot.overageMicros > 0) {
    anomalies.push(
      SpendAnomalySchema.parse({
        code: 'overage',
        severity: 'warning',
        message: `Settled usage includes ${parsedSnapshot.overageMicros} micros of overage above reserved spend.`,
        actualMicros: parsedSnapshot.actualMicros,
        overageMicros: parsedSnapshot.overageMicros,
      }),
    );
  }

  if (parsedPolicy.alertOnUnattributed && parsedSnapshot.unattributedModelMicros > 0) {
    anomalies.push(
      SpendAnomalySchema.parse({
        code: 'unattributed_model_spend',
        severity: 'warning',
        message: `${parsedSnapshot.unattributedModelMicros} micros of model spend has no model attribution.`,
        actualMicros: parsedSnapshot.actualMicros,
        unattributedMicros: parsedSnapshot.unattributedModelMicros,
      }),
    );
  }

  if (parsedPolicy.alertOnUnattributed && parsedSnapshot.unattributedToolMicros > 0) {
    anomalies.push(
      SpendAnomalySchema.parse({
        code: 'unattributed_tool_spend',
        severity: 'warning',
        message: `${parsedSnapshot.unattributedToolMicros} micros of tool spend has no tool attribution.`,
        actualMicros: parsedSnapshot.actualMicros,
        unattributedMicros: parsedSnapshot.unattributedToolMicros,
      }),
    );
  }

  if (parsedSnapshot.actualMicros > 0) {
    for (const [model, attribution] of Object.entries(parsedSnapshot.byModel)) {
      if (attribution.actualMicros < parsedPolicy.minShareMicros) {
        continue;
      }
      const share = attribution.actualMicros / parsedSnapshot.actualMicros;
      if (share > parsedPolicy.maxModelShare) {
        anomalies.push(
          SpendAnomalySchema.parse({
            code: 'model_concentration',
            severity: 'warning',
            message: `Model ${model} accounts for ${(share * 100).toFixed(1)}% of actual spend.`,
            actualMicros: parsedSnapshot.actualMicros,
            attributedMicros: attribution.actualMicros,
            share,
            model,
          }),
        );
      }
    }

    for (const [tool, attribution] of Object.entries(parsedSnapshot.byTool)) {
      if (attribution.actualMicros < parsedPolicy.minShareMicros) {
        continue;
      }
      const share = attribution.actualMicros / parsedSnapshot.actualMicros;
      if (share > parsedPolicy.maxToolShare) {
        anomalies.push(
          SpendAnomalySchema.parse({
            code: 'tool_concentration',
            severity: 'warning',
            message: `Tool ${tool} accounts for ${(share * 100).toFixed(1)}% of actual spend.`,
            actualMicros: parsedSnapshot.actualMicros,
            attributedMicros: attribution.actualMicros,
            share,
            tool,
          }),
        );
      }
    }
  }

  return anomalies.sort(
    (left, right) =>
      left.code.localeCompare(right.code) ||
      (left.model ?? left.tool ?? '').localeCompare(right.model ?? right.tool ?? ''),
  );
}

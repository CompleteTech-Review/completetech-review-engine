import {
  CompleteRoutingRecordSchema,
  evaluateAdditiveRouter,
  recordRoutingDecision,
  type AdditiveRouterInput,
  type CompleteRoutingRecord,
} from '@ctr/core';
import type { RoutingDecisionKey, RoutingDecisionStore } from '@ctr/db';

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, entry: unknown) => {
    if (entry && typeof entry === 'object' && !Array.isArray(entry))
      return Object.fromEntries(
        Object.entries(entry).sort(([left], [right]) => left.localeCompare(right)),
      );
    return entry;
  });

export interface CompleteRoutingHandoffInput {
  readonly key: RoutingDecisionKey;
  readonly floorDepth: number;
  readonly modelId: string;
  readonly modelVersion: number;
  readonly routing: AdditiveRouterInput;
  /** Trusted final facts. Every selected agent must have an explicit tier. */
  readonly metadata: {
    readonly risk: CompleteRoutingRecord['risk'];
    readonly policy?: string;
    readonly tiers: Readonly<Record<string, string>>;
    readonly fusionGroups: readonly (readonly string[])[];
  };
}

export interface CompleteRoutingHandoffDependencies {
  readonly store: RoutingDecisionStore;
}

/** Records a complete decision under trusted run/input identity and pinned model metadata. */
export async function recordCompleteRoutingHandoff(
  input: CompleteRoutingHandoffInput,
  dependencies: CompleteRoutingHandoffDependencies,
): Promise<CompleteRoutingRecord> {
  const decision = recordRoutingDecision(evaluateAdditiveRouter(input.routing), {
    ...input.metadata,
    tiers: { ...input.metadata.tiers },
    fusionGroups: input.metadata.fusionGroups.map((group) => [...group]),
  });
  const complete = CompleteRoutingRecordSchema.parse(decision);
  if (
    !Number.isSafeInteger(input.floorDepth) ||
    input.floorDepth < 0 ||
    complete.depth < input.floorDepth ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(input.modelId) ||
    !Number.isSafeInteger(input.modelVersion) ||
    input.modelVersion < 1
  ) {
    throw new TypeError('Invalid floor depth or pinned model metadata');
  }

  const expected = {
    floorDepth: input.floorDepth,
    modelId: input.modelId,
    modelVersion: input.modelVersion,
    decision: complete,
  };
  const acknowledged = await dependencies.store.record(input.key, expected);
  if (
    acknowledged.floorDepth !== expected.floorDepth ||
    acknowledged.modelId !== expected.modelId ||
    acknowledged.modelVersion !== expected.modelVersion ||
    canonical(acknowledged.decision) !== canonical(complete)
  ) {
    throw new Error('Routing decision store acknowledgement does not match the complete decision');
  }
  return complete;
}

import { validateIndependentPools } from './independence.js';
import type { TierMappingScope, TierScopeReadbackSnapshot } from './tier-scope-readback.js';

export interface TierRevisionConsumer {
  readonly agentId: string;
  readonly tier: string;
  readonly sourceScope: TierMappingScope;
  readonly poolId: string;
  readonly poolVersion: number;
  readonly position: 'primary' | 'fallback';
  /** Zero based within the pool; the primary is always zero. */
  readonly memberIndex: number;
}

export interface TierMappingRevisionConsumers {
  readonly mappingId: string;
  readonly mappingVersion: number;
  readonly consumers: readonly TierRevisionConsumer[];
}

export interface TierModelRevisionConsumers {
  readonly modelId: string;
  readonly modelVersion: number;
  readonly modelIdentity: string;
  readonly providerFingerprint: string;
  readonly consumers: readonly (TierRevisionConsumer & {
    readonly mappingId: string;
    readonly mappingVersion: number;
  })[];
}

export interface TierRevisionConsumerIndex {
  readonly mappings: readonly TierMappingRevisionConsumers[];
  readonly models: readonly TierModelRevisionConsumers[];
}

const fail = (): never => {
  throw new TypeError('Invalid tier revision consumer index');
};

/** Builds exact reverse membership lists from a validated scoped readback snapshot. */
export function buildTierRevisionConsumerIndex(
  snapshot: TierScopeReadbackSnapshot,
): TierRevisionConsumerIndex {
  if (!snapshot || !Array.isArray(snapshot.groups) || snapshot.groups.length < 1) fail();

  const mappings = new Map<
    string,
    {
      mappingId: string;
      mappingVersion: number;
      signature: string;
      consumers: TierRevisionConsumer[];
    }
  >();
  const models = new Map<
    string,
    {
      modelId: string;
      modelVersion: number;
      modelIdentity: string;
      providerFingerprint: string;
      consumers: (TierRevisionConsumer & { mappingId: string; mappingVersion: number })[];
    }
  >();
  const agents = new Set<string>();

  for (const group of snapshot.groups) {
    if (!group || typeof group.agentId !== 'string' || agents.has(group.agentId)) fail();
    agents.add(group.agentId);
    if (!Array.isArray(group.mappings) || group.mappings.length < 1) fail();
    validateIndependentPools(
      group.mappings.map((mapping) => ({
        tier: mapping.tier,
        members: mapping.members.map(({ modelIdentity, providerFingerprint }) => ({
          modelIdentity,
          providerFingerprint,
        })),
      })),
      [],
    );

    for (const mapping of group.mappings) {
      if (!mapping || !Array.isArray(mapping.members) || mapping.members.length < 1) fail();
      const mappingKey = JSON.stringify([mapping.id, mapping.version]);
      const signature = JSON.stringify([
        mapping.tier,
        mapping.poolId,
        mapping.poolVersion,
        mapping.sourceScope,
        mapping.members.map((member) => [
          member.modelId,
          member.modelVersion,
          member.modelIdentity,
          member.providerFingerprint,
        ]),
      ]);
      const existingMapping = mappings.get(mappingKey);
      if (existingMapping && existingMapping.signature !== signature) fail();
      const mappingEntry = existingMapping ?? {
        mappingId: mapping.id,
        mappingVersion: mapping.version,
        signature,
        consumers: [],
      };
      if (!existingMapping) mappings.set(mappingKey, mappingEntry);

      mapping.members.forEach((member, memberIndex) => {
        const consumer: TierRevisionConsumer = {
          agentId: group.agentId,
          tier: mapping.tier,
          sourceScope: mapping.sourceScope,
          poolId: mapping.poolId,
          poolVersion: mapping.poolVersion,
          position: memberIndex === 0 ? 'primary' : 'fallback',
          memberIndex,
        };
        mappingEntry.consumers.push(consumer);

        const modelKey = JSON.stringify([member.modelId, member.modelVersion]);
        const existingModel = models.get(modelKey);
        if (
          existingModel &&
          (existingModel.modelIdentity !== member.modelIdentity ||
            existingModel.providerFingerprint !== member.providerFingerprint)
        )
          fail();
        const modelEntry = existingModel ?? {
          modelId: member.modelId,
          modelVersion: member.modelVersion,
          modelIdentity: member.modelIdentity,
          providerFingerprint: member.providerFingerprint,
          consumers: [],
        };
        if (!existingModel) models.set(modelKey, modelEntry);
        modelEntry.consumers.push({
          ...consumer,
          mappingId: mapping.id,
          mappingVersion: mapping.version,
        });
      });
    }
  }

  const freezeConsumers = <T extends TierRevisionConsumer>(items: readonly T[]) =>
    Object.freeze(
      items.map((consumer) =>
        Object.freeze({ ...consumer, sourceScope: Object.freeze({ ...consumer.sourceScope }) }),
      ),
    );
  return Object.freeze({
    mappings: Object.freeze(
      [...mappings.values()].map((mapping) =>
        Object.freeze({
          mappingId: mapping.mappingId,
          mappingVersion: mapping.mappingVersion,
          consumers: freezeConsumers(mapping.consumers),
        }),
      ),
    ),
    models: Object.freeze(
      [...models.values()].map((model) =>
        Object.freeze({
          modelId: model.modelId,
          modelVersion: model.modelVersion,
          modelIdentity: model.modelIdentity,
          providerFingerprint: model.providerFingerprint,
          consumers: freezeConsumers(model.consumers),
        }),
      ),
    ),
  });
}

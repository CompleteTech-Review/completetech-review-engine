import type { FusionRun } from './fusion-quality-comparison.js';
import {
  comparePairedFusionInputs,
  type PairedFusionComparison,
  type PairedFusionFixture,
} from './paired-fusion-inputs.js';

type RunCase = FusionRun['cases'][number];
type CaseInputBinding = PairedFusionFixture['caseInputs'][number];

/** One shard's paired-fusion fixture record together with its shard identity. */
export interface FusionShardRecord {
  shardId: string;
  fixture: PairedFusionFixture;
}

/** Caller-supplied complete shard inventory for one execution mode. */
export interface FusionShardInventory {
  expectedShardIds: string[];
  shards: FusionShardRecord[];
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function uniqueIdSet(ids: unknown, label: string): Set<string> {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error(`Invalid ${label}: expected a nonempty array of IDs`);
  }
  const result = new Set<string>();
  for (const id of ids) {
    if (!validId(id)) {
      throw new Error(`Invalid ${label}: contains empty or malformed ID`);
    }
    if (result.has(id)) {
      throw new Error(`Invalid ${label}: duplicate ID "${id}"`);
    }
    result.add(id);
  }
  return result;
}

function assembleMode(
  mode: 'dedicated' | 'fused',
  expectedCases: Set<string>,
  inventory: FusionShardInventory | undefined,
): PairedFusionFixture {
  if (!inventory || typeof inventory !== 'object') {
    throw new Error(`Missing ${mode} shard inventory`);
  }
  const expectedShards = uniqueIdSet(inventory.expectedShardIds, `${mode} expectedShardIds`);
  if (!Array.isArray(inventory.shards)) {
    throw new Error(`Invalid ${mode} shard inventory: shards must be an array`);
  }

  const seenShards = new Set<string>();
  const casesById = new Map<string, RunCase>();
  const digestsById = new Map<string, CaseInputBinding>();
  let corpusRevision: string | undefined;

  for (const shard of inventory.shards) {
    if (!shard || typeof shard !== 'object' || !validId(shard.shardId)) {
      throw new Error(`Invalid ${mode} shard record: missing shardId`);
    }
    if (!expectedShards.has(shard.shardId)) {
      throw new Error(`Unexpected ${mode} shard ID "${shard.shardId}"`);
    }
    if (seenShards.has(shard.shardId)) {
      throw new Error(`Duplicate ${mode} shard ID "${shard.shardId}"`);
    }
    seenShards.add(shard.shardId);

    const { fixture } = shard;
    if (!fixture || typeof fixture !== 'object') {
      throw new Error(`Missing ${mode} fixture for shard "${shard.shardId}"`);
    }
    if (!validId(fixture.corpusRevision)) {
      throw new Error(`Invalid ${mode} corpus revision in shard "${shard.shardId}"`);
    }
    if (corpusRevision === undefined) {
      corpusRevision = fixture.corpusRevision;
    } else if (corpusRevision !== fixture.corpusRevision) {
      throw new Error(
        `Conflicting corpus revision in ${mode} shard "${shard.shardId}": expected "${corpusRevision}", got "${fixture.corpusRevision}"`,
      );
    }
    if (!fixture.run || !Array.isArray(fixture.run.cases) || !Array.isArray(fixture.caseInputs)) {
      throw new Error(`Invalid ${mode} fixture payload in shard "${shard.shardId}"`);
    }

    const shardCaseIds = new Set<string>();
    for (const item of fixture.run.cases) {
      if (!item || !validId(item.caseId)) {
        throw new Error(`Invalid ${mode} case record in shard "${shard.shardId}"`);
      }
      if (!expectedCases.has(item.caseId)) {
        throw new Error(`Unexpected case "${item.caseId}" in ${mode} shard "${shard.shardId}"`);
      }
      if (casesById.has(item.caseId)) {
        throw new Error(`Overlapping case "${item.caseId}" in ${mode} shard "${shard.shardId}"`);
      }
      shardCaseIds.add(item.caseId);
      casesById.set(item.caseId, item);
    }

    const shardInputIds = new Set<string>();
    for (const binding of fixture.caseInputs) {
      if (!binding || !validId(binding.caseId) || !validId(binding.inputDigest)) {
        throw new Error(`Invalid ${mode} input binding in shard "${shard.shardId}"`);
      }
      if (shardInputIds.has(binding.caseId) || digestsById.has(binding.caseId)) {
        throw new Error(
          `Duplicate input binding for case "${binding.caseId}" in ${mode} shard "${shard.shardId}"`,
        );
      }
      if (!shardCaseIds.has(binding.caseId)) {
        throw new Error(
          `Input binding for case "${binding.caseId}" has no matching run case in ${mode} shard "${shard.shardId}"`,
        );
      }
      shardInputIds.add(binding.caseId);
      digestsById.set(binding.caseId, {
        caseId: binding.caseId,
        inputDigest: binding.inputDigest,
      });
    }

    if (shardInputIds.size !== shardCaseIds.size) {
      throw new Error(`Missing input binding in ${mode} shard "${shard.shardId}"`);
    }
  }

  for (const shardId of expectedShards) {
    if (!seenShards.has(shardId)) {
      throw new Error(`Incomplete shard set for ${mode}: missing shard "${shardId}"`);
    }
  }

  for (const caseId of expectedCases) {
    if (!casesById.has(caseId)) {
      throw new Error(`Missing expected case "${caseId}" in ${mode} run`);
    }
  }

  const orderedCaseIds = [...casesById.keys()].sort(compareIds);
  return {
    corpusRevision: corpusRevision!,
    run: {
      cases: orderedCaseIds.map((caseId) => casesById.get(caseId)!),
    },
    caseInputs: orderedCaseIds.map((caseId) => digestsById.get(caseId)!),
  };
}

/**
 * Collect differently partitioned dedicated and fused shard inventories against a common
 * expected case roster, then invoke comparePairedFusionInputs once across the whole corpus.
 */
export function compareShardedFusionRuns(
  expectedCaseIds: string[],
  dedicated: FusionShardInventory | undefined,
  fused: FusionShardInventory | undefined,
  tolerance: number,
): PairedFusionComparison {
  const expectedCases = uniqueIdSet(expectedCaseIds, 'expectedCaseIds');
  const assembledDedicated = assembleMode('dedicated', expectedCases, dedicated);
  const assembledFused = assembleMode('fused', expectedCases, fused);

  if (assembledDedicated.corpusRevision !== assembledFused.corpusRevision) {
    throw new Error(
      `Conflicting corpus revision between dedicated ("${assembledDedicated.corpusRevision}") and fused ("${assembledFused.corpusRevision}") runs`,
    );
  }

  return comparePairedFusionInputs(assembledDedicated, assembledFused, tolerance);
}

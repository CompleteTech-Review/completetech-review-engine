import { FindingSchema } from '@ctr/core';
import { z } from 'zod';
import { buildWorkflowTurnContext } from './workflow-turn-context.js';

const MAX_BYTES = 8_388_608;
const MAX_DEPENDENCIES = 128;
const MAX_FINDINGS = 1000;

const text = z.string().min(1).max(1024);
const bindingSchema = z.strictObject({
  tenantId: text,
  runId: text,
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
});
const modelSchema = z.strictObject({
  provider: text,
  model: text,
  modelRevision: text,
});
const strictFindingSchema = FindingSchema.strict();

const predecessorBatchSchema = z.strictObject({
  nodeId: text,
  binding: bindingSchema,
  findings: z.array(strictFindingSchema).max(MAX_FINDINGS),
});

const inputSchema = z.strictObject({
  binding: bindingSchema,
  base: z.strictObject({
    formatVersion: z.literal(1),
    encodedContext: z.string().max(MAX_BYTES),
    contextHash: z.string().regex(/^[0-9a-f]{64}$/),
    byteLength: z.number().int().nonnegative(),
  }),
  turn: z.strictObject({
    id: text,
    dependsOn: z.array(text).max(MAX_DEPENDENCIES),
    model: modelSchema,
  }),
  budgetBytes: z.number().int().min(1).max(MAX_BYTES),
  predecessors: z.array(predecessorBatchSchema).max(MAX_DEPENDENCIES),
});

function sameBinding(a: z.infer<typeof bindingSchema>, b: z.infer<typeof bindingSchema>): boolean {
  return a.tenantId === b.tenantId && a.runId === b.runId && a.headSha === b.headSha;
}

/**
 * Pure internal handoff that validates each independently supplied predecessor
 * findings batch against the turn's declared dependencies, tenant, run, and head
 * before delegating to `buildWorkflowTurnContext` in `findings-only` mode.
 *
 * Callers remain responsible for authenticating predecessor provenance and
 * authorizing all supplied inputs.
 */
export function buildFindingsOnlyPredecessorContext(
  input: unknown,
): Readonly<{ encodedContext: string; byteLength: number }> {
  const value = inputSchema.parse(input);
  const { binding, base, turn, budgetBytes, predecessors } = value;

  const declaredDependencies = new Set<string>();
  for (const dependencyId of turn.dependsOn) {
    if (dependencyId === turn.id) {
      throw new Error('predecessor_mismatch');
    }
    if (declaredDependencies.has(dependencyId)) {
      throw new Error('duplicate_dependency');
    }
    declaredDependencies.add(dependencyId);
  }

  const batchesByNodeId = new Map<string, z.infer<typeof predecessorBatchSchema>>();
  for (const batch of predecessors) {
    if (!declaredDependencies.has(batch.nodeId)) {
      throw new Error('unexpected_predecessor');
    }
    if (batchesByNodeId.has(batch.nodeId)) {
      throw new Error('duplicate_predecessor');
    }
    if (
      !sameBinding(binding, batch.binding) ||
      batch.findings.some((record) => record.headSha !== binding.headSha)
    ) {
      throw new Error('binding_mismatch');
    }
    batchesByNodeId.set(batch.nodeId, batch);
  }

  for (const dependencyId of turn.dependsOn) {
    if (!batchesByNodeId.has(dependencyId)) {
      throw new Error('missing_predecessor');
    }
  }

  const records: z.infer<typeof strictFindingSchema>[] = [];
  const seenFindingIds = new Set<string>();
  for (const dependencyId of turn.dependsOn) {
    const batch = batchesByNodeId.get(dependencyId)!;
    for (const record of batch.findings) {
      if (seenFindingIds.has(record.id)) {
        throw new Error('conflicting_finding_identity');
      }
      seenFindingIds.add(record.id);
      records.push(record);
    }
  }

  return buildWorkflowTurnContext({
    mode: 'findings-only',
    binding,
    base,
    turn,
    budgetBytes,
    findings: {
      binding,
      records,
    },
  });
}

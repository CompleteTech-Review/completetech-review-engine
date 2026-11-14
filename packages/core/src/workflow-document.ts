import { z } from 'zod';
import { RoleKeySchema } from './roles.js';

/** Replacement engineering contract v1; see docs/architecture/workflow-document.md. */
export const WORKFLOW_NODE_TYPES = [
  'trigger',
  'routing',
  'shared_scanner',
  'specialist_agent',
  'model_turn',
  'context_transform',
  'parallel_branch',
  'consensus',
  'arbitrator',
  'budget',
  'human',
  'publisher',
  're_review',
  'finish',
] as const;

const key = z
  .string()
  .min(1)
  .max(63)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const reference = z.string().min(1).max(128);
const positiveInteger = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const manifestVersion = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+$/);
const boundedWork = {
  timeoutMs: z.number().int().min(1).max(3_600_000),
  maxCostMicrousd: positiveInteger,
};
const agent = { agent: key, manifestVersion, ...boundedWork };
const base = { id: key, dependsOn: z.array(key).max(128) };

export const WorkflowNodeSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...base,
    type: z.literal('trigger'),
    config: z.strictObject({ event: z.literal('pull_request') }),
  }),
  z.strictObject({ ...base, type: z.literal('routing'), config: z.strictObject({ preset: key }) }),
  z.strictObject({
    ...base,
    type: z.literal('shared_scanner'),
    config: z.strictObject({ scanner: key, ...boundedWork }),
  }),
  z.strictObject({ ...base, type: z.literal('specialist_agent'), config: z.strictObject(agent) }),
  z.strictObject({
    ...base,
    type: z.literal('model_turn'),
    config: z.strictObject({
      provider: key,
      model: reference,
      modelRevision: reference,
      context: z.enum(['fresh', 'continued']),
      maxOutputTokens: z.number().int().min(1).max(1_000_000),
      ...boundedWork,
    }),
  }),
  z.strictObject({
    ...base,
    type: z.literal('context_transform'),
    config: z.strictObject({
      transform: z.enum(['redact', 'truncate']),
      maxCharacters: z.number().int().min(1).max(1_000_000),
    }),
  }),
  z.strictObject({
    ...base,
    type: z.literal('parallel_branch'),
    config: z.strictObject({ maxConcurrency: z.number().int().min(1).max(32) }),
  }),
  z.strictObject({
    ...base,
    type: z.literal('consensus'),
    config: z.strictObject({ strategy: z.enum(['all', 'majority']) }),
  }),
  z.strictObject({ ...base, type: z.literal('arbitrator'), config: z.strictObject(agent) }),
  z.strictObject({
    ...base,
    type: z.literal('budget'),
    config: z.strictObject({
      maxCostMicrousd: positiveInteger,
      exhaustion: z.enum(['stop_optional', 'stop_run']),
    }),
  }),
  z.strictObject({
    ...base,
    type: z.literal('human'),
    config: z.strictObject({
      requiredRole: RoleKeySchema,
      timeoutMs: z.number().int().min(1).max(604_800_000),
    }),
  }),
  z.strictObject({
    ...base,
    type: z.literal('publisher'),
    config: z.strictObject({
      channel: z.literal('github'),
      mode: z.enum(['dry_run', 'live']),
      timeoutMs: boundedWork.timeoutMs,
    }),
  }),
  z.strictObject({
    ...base,
    type: z.literal('re_review'),
    config: z.strictObject({
      maxIterations: z.number().int().min(1).max(3),
      scope: z.enum(['changed_files', 'affected_agents']),
      ...boundedWork,
    }),
  }),
  z.strictObject({ ...base, type: z.literal('finish'), config: z.strictObject({}) }),
]);

/** JSON Schema describes shape; WorkflowDocumentSchema additionally checks graph semantics. */
export const WorkflowDocumentShapeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  key,
  // Matches workflow_versions.version (PostgreSQL integer) for future persistence.
  version: z.number().int().min(1).max(2_147_483_647),
  nodes: z.array(WorkflowNodeSchema).min(2).max(128),
});

export const WorkflowDocumentSchema = WorkflowDocumentShapeSchema.superRefine((document, ctx) => {
  const error = (message: string) => ctx.addIssue({ code: 'custom', path: ['nodes'], message });
  const nodes = new Map(document.nodes.map((node) => [node.id, node]));
  if (nodes.size !== document.nodes.length) {
    error('Node ids must be unique');
    return;
  }
  const triggers = document.nodes.filter((node) => node.type === 'trigger');
  const finishes = document.nodes.filter((node) => node.type === 'finish');
  if (triggers.length !== 1 || finishes.length !== 1) {
    error('Exactly one trigger and one finish are required');
    return;
  }
  let invalidEdges = false;
  for (const node of document.nodes) {
    if (new Set(node.dependsOn).size !== node.dependsOn.length) {
      error(`Duplicate dependency on ${node.id}`);
      invalidEdges = true;
    }
    if ((node.type === 'trigger') !== (node.dependsOn.length === 0)) {
      error('Only the trigger may have no dependencies');
      invalidEdges = true;
    }
    for (const dependency of node.dependsOn) {
      if (!nodes.has(dependency) || dependency === node.id) {
        error(`Unknown or self dependency on ${node.id}`);
        invalidEdges = true;
      }
    }
    if (node.type === 'consensus' && node.dependsOn.length < 2) {
      error('Consensus requires at least two inputs');
      invalidEdges = true;
    }
    if (node.type === 'model_turn' && node.config.context === 'continued') {
      if (node.dependsOn.length !== 1) {
        error('Continued context requires exactly one model-turn predecessor');
        invalidEdges = true;
      } else {
        const prior = nodes.get(node.dependsOn[0]!);
        if (
          prior?.type !== 'model_turn' ||
          prior.config.provider !== node.config.provider ||
          prior.config.model !== node.config.model ||
          prior.config.modelRevision !== node.config.modelRevision
        ) {
          error('Continued context requires the same pinned provider and model predecessor');
          invalidEdges = true;
        }
      }
    }
  }
  if (invalidEdges) return;

  // Iterative topological traversal avoids recursion on untrusted documents.
  const complete = new Set<string>();
  for (let pass = 0; pass < document.nodes.length; pass += 1) {
    let progress = false;
    for (const node of document.nodes) {
      if (!complete.has(node.id) && node.dependsOn.every((id) => complete.has(id))) {
        complete.add(node.id);
        progress = true;
      }
    }
    if (!progress) break;
  }
  if (complete.size !== nodes.size) {
    error('Workflow dependencies must be acyclic');
    return;
  }
  const ancestors = new Set<string>();
  const pending = [finishes[0]!.id];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (ancestors.has(id)) continue;
    ancestors.add(id);
    pending.push(...nodes.get(id)!.dependsOn);
  }
  if (ancestors.size !== nodes.size) error('Every node must contribute to the finish node');
});

export const WorkflowDocumentJsonSchema = z.toJSONSchema(WorkflowDocumentShapeSchema);
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;
export type WorkflowDocument = z.infer<typeof WorkflowDocumentSchema>;

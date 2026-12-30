import { createHash } from 'node:crypto';
import { FindingSchema } from '@ctr/core';
import { z } from 'zod';
import { encodeBoundedJson } from './bounded-json.js';

const MAX_BYTES = 8_388_608;
const BASE_DOMAIN = 'ctr-shared-pr-context-v1\n';
const DOMAIN = 'ctr-workflow-turn-context-v1\n';
const text = z.string().min(1).max(1024);
const bindingSchema = z.strictObject({
  tenantId: text,
  runId: text,
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
});
const modelSchema = z.strictObject({ provider: text, model: text, modelRevision: text });
const sharedBindingSchema = z.strictObject({
  tenantId: z.string().min(1),
  runId: z.string().min(1),
  snapshotId: z.string().min(1),
  repositoryId: z.string().min(1),
  pullNumber: z.number().int().positive(),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
  app: z.enum(['review', 'planner']),
  installationId: z.string().min(1),
  githubAppId: z.number().int().positive(),
  githubInstallationId: z.number().int().positive(),
  githubRepositoryId: z.number().int().positive(),
  owner: z.string().min(1),
  repo: z.string().min(1),
});
const storedBindingSchema = z.union([bindingSchema, sharedBindingSchema]);
const minimalBasePayloadSchema = z.strictObject({
  formatVersion: z.literal(1),
  binding: storedBindingSchema,
});
const sharedBasePayloadSchema = z.strictObject({
  formatVersion: z.literal(1),
  binding: storedBindingSchema,
  captureContentHash: z.string().regex(/^[0-9a-f]{64}$/),
  // The capture and auxiliary text is opaque here; its producer owns validation.
  diff: z.string(),
  headFiles: z.array(z.unknown()),
  auxiliary: z.strictObject({
    symbols: z.unknown(),
    requirements: z.unknown(),
    evidence: z.unknown(),
  }),
});
const common = {
  binding: bindingSchema,
  base: z.strictObject({
    formatVersion: z.literal(1),
    encodedContext: z.string().max(MAX_BYTES),
    contextHash: z.string().regex(/^[0-9a-f]{64}$/),
    byteLength: z.number().int().nonnegative(),
  }),
  turn: z.strictObject({ id: text, dependsOn: z.array(text).max(128), model: modelSchema }),
  budgetBytes: z.number().int().min(1).max(MAX_BYTES),
};
const inputSchema = z.discriminatedUnion('mode', [
  z.strictObject({ ...common, mode: z.literal('fresh') }),
  z.strictObject({
    ...common,
    mode: z.literal('continued'),
    prior: z.strictObject({
      binding: bindingSchema,
      turnId: text,
      model: modelSchema,
      transcript: z
        .array(
          z.strictObject({
            role: z.enum(['user', 'assistant']),
            content: z.string().max(MAX_BYTES),
          }),
        )
        .max(1000),
    }),
  }),
  z.strictObject({
    ...common,
    mode: z.literal('findings-only'),
    findings: z.strictObject({
      binding: bindingSchema,
      records: z.array(FindingSchema.strict()).max(1000),
    }),
  }),
]);

function sameBinding(a: z.infer<typeof bindingSchema>, b: z.infer<typeof bindingSchema>): boolean {
  return a.tenantId === b.tenantId && a.runId === b.runId && a.headSha === b.headSha;
}

/** Pure composition only. The caller authenticates all bindings and authorizes every source. */
export function buildWorkflowTurnContext(
  input: unknown,
): Readonly<{ encodedContext: string; byteLength: number }> {
  const value = inputSchema.parse(input);
  const { base, binding, turn } = value;
  if (
    !base.encodedContext.startsWith(BASE_DOMAIN) ||
    Buffer.byteLength(base.encodedContext) !== base.byteLength ||
    base.byteLength > MAX_BYTES ||
    createHash('sha256').update(base.encodedContext).digest('hex') !== base.contextHash
  )
    throw new Error('invalid_base');
  let payload: unknown;
  try {
    payload = JSON.parse(base.encodedContext.slice(BASE_DOMAIN.length));
  } catch {
    throw new Error('invalid_base');
  }
  const stored = z.union([minimalBasePayloadSchema, sharedBasePayloadSchema]).safeParse(payload);
  if (!stored.success || !sameBinding(binding, stored.data.binding))
    throw new Error('binding_mismatch');

  let material: object = {};
  if (value.mode === 'continued') {
    const { prior } = value;
    if (
      !sameBinding(binding, prior.binding) ||
      turn.dependsOn.length !== 1 ||
      turn.dependsOn[0] !== prior.turnId ||
      turn.id === prior.turnId ||
      turn.model.provider !== prior.model.provider ||
      turn.model.model !== prior.model.model ||
      turn.model.modelRevision !== prior.model.modelRevision
    )
      throw new Error('predecessor_mismatch');
    material = { transcript: prior.transcript };
  } else if (value.mode === 'findings-only') {
    if (
      !sameBinding(binding, value.findings.binding) ||
      value.findings.records.some((record) => record.headSha !== binding.headSha)
    )
      throw new Error('binding_mismatch');
    material = { findings: value.findings.records };
  }
  const encodedContext = encodeBoundedJson(
    { formatVersion: 1, mode: value.mode, base: base.encodedContext, ...material },
    DOMAIN,
    value.budgetBytes,
    () => {
      throw new Error('budget_exceeded');
    },
  );
  const byteLength = Buffer.byteLength(encodedContext, 'utf8');
  return Object.freeze({ encodedContext, byteLength });
}

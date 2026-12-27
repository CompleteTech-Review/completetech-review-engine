import { createHash } from 'node:crypto';
import { WorkflowNodeSchema } from '@ctr/core';
import { z } from 'zod';

const MAX_INPUT = 8_388_608;
const identity = z.string().min(1).max(1024);
const bindingSchema = z.strictObject({
  tenantId: identity,
  runId: identity,
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
});
const inputSchema = z.strictObject({
  binding: bindingSchema,
  node: WorkflowNodeSchema,
  source: z.strictObject({
    binding: bindingSchema,
    nodeId: identity,
    content: z.string().max(MAX_INPUT),
  }),
});

/** Caller must authorize the source, verify provenance and supply a trusted redactor. */
export function transformWorkflowContext(input: unknown, redact?: (content: string) => string) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success || parsed.data.node.type !== 'context_transform')
    throw new Error('invalid_transform');
  const { binding, node, source } = parsed.data;
  if (
    binding.tenantId !== source.binding.tenantId ||
    binding.runId !== source.binding.runId ||
    binding.headSha !== source.binding.headSha ||
    node.dependsOn.length !== 1 ||
    node.dependsOn[0] !== source.nodeId ||
    node.id === source.nodeId
  )
    throw new Error('binding_mismatch');

  let content = source.content;
  if (node.config.transform === 'redact') {
    if (typeof redact !== 'function') throw new Error('redactor_unavailable');
    try {
      content = redact(content);
      if (typeof content !== 'string' || content.length > MAX_INPUT) throw new Error();
    } catch {
      throw new Error('redactor_failed');
    }
  }
  let end = Math.min(content.length, node.config.maxCharacters);
  if (end < content.length && end > 0) {
    const last = content.charCodeAt(end - 1);
    const next = content.charCodeAt(end);
    if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
  }
  const omitted = end < content.length;
  content = content.slice(0, end);
  const metadata = Object.freeze({
    binding: Object.freeze({ ...binding }),
    nodeId: node.id,
    predecessorId: source.nodeId,
    transform: node.config.transform,
    omitted,
    byteLength: Buffer.byteLength(content, 'utf8'),
    sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
  });
  return Object.freeze({ content, metadata });
}

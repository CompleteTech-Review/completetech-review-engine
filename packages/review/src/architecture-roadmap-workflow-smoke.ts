import { createHash } from 'node:crypto';
import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { z } from 'zod';

// SHA-256 of JSON.stringify of the parsed v1 example. This pins this runner's
// deliberately narrow node semantics, not a general document canonicalization.
const DOCUMENT_DIGEST = '3a1792f52e4da6619adb60c8ff5d312630919e6708d7928e6fbfbb3f2eb3dcc8';
const nonblank = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0, 'Must not be blank');
const identifier = nonblank(80);
const inputSchema = z.strictObject({
  document: z.unknown(),
  change: z.strictObject({ id: identifier, description: nonblank(2000) }),
  projectRecords: z
    .array(
      z.strictObject({
        id: identifier,
        changeId: identifier,
        kind: z.enum(['issue', 'roadmap']),
        text: nonblank(2000),
      }),
    )
    .max(50),
});
const responseSchema = z.strictObject({ summary: nonblank(2000) });
export type SmokeInput = z.input<typeof inputSchema>;
type SpecialistInput = { change: SmokeInput['change']; evidence: SmokeInput['projectRecords'] };
type Handler = (input: SpecialistInput) => Promise<{ summary: string }>;

/** An offline fixture runner, not an admission or production execution boundary. */
export async function runArchitectureRoadmapSmoke(
  raw: SmokeInput,
  handlers: { archGuard: Handler; specTrace: Handler },
) {
  const input = inputSchema.parse(raw);
  const document = WorkflowDocumentSchema.parse(input.document);
  const digest = createHash('sha256').update(JSON.stringify(document)).digest('hex');
  if (digest !== DOCUMENT_DIGEST) throw new Error('Unexpected workflow fixture');
  if (
    new Set(input.projectRecords.map((record) => record.id)).size !== input.projectRecords.length
  ) {
    throw new Error('Duplicate project record id');
  }
  const ledger: WorkflowCompletionLedger = {
    key: document.key,
    version: document.version,
    contentDigest: digest,
    records: [],
  };
  const trace: string[] = [];
  const graph = () => replayWorkflowGraph(document, digest, ledger);
  const record = (nodeId: string, status: 'succeeded' | 'failed') => {
    if (!graph().ready.includes(nodeId)) throw new Error(`Node is not ready: ${nodeId}`);
    trace.push(nodeId);
    ledger.records.push({ nodeId, status });
    graph();
  };
  record('start', 'succeeded');
  const evidence = input.projectRecords.filter((item) => item.changeId === input.change.id);
  if (evidence.length === 0) {
    record('project-evidence', 'failed');
    return { outcome: 'failed' as const, trace, ledger, graph: graph(), joined: undefined };
  }
  record('project-evidence', 'succeeded');
  record('parallel', 'succeeded');
  const invoke = async (nodeId: 'arch-guard' | 'spec-trace', handler: Handler) => {
    try {
      const result = responseSchema.parse(
        await handler(structuredClone({ change: input.change, evidence })),
      );
      record(nodeId, 'succeeded');
      return {
        specialist: nodeId,
        evidenceIds: evidence.map((item) => item.id),
        summary: result.summary,
      };
    } catch {
      record(nodeId, 'failed');
      return undefined;
    }
  };
  const [arch, spec] = await Promise.all([
    invoke('arch-guard', handlers.archGuard),
    invoke('spec-trace', handlers.specTrace),
  ]);
  if (!arch || !spec)
    return { outcome: 'failed' as const, trace, ledger, graph: graph(), joined: undefined };
  record('join', 'succeeded');
  record('finish', 'succeeded');
  return { outcome: 'completed' as const, trace, ledger, graph: graph(), joined: [arch, spec] };
}

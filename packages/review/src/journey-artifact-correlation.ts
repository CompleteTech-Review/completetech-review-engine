import { createHash } from 'node:crypto';
import { z } from 'zod';
import { assessJourneyWiseCi } from './journey-wise-ci.js';

const safeId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);
const caseId = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const executionSchema = scopeSchema.extend({
  runId: safeId,
  attempt: z.number().int().positive().safe(),
  project: safeId,
  caseId,
  findingId: safeId,
  outcome: z.enum(['observed', 'test_reproduced', 'runtime_verified']),
});
const attachmentSchema = scopeSchema.extend({
  ref: safeId,
  kind: z.enum(['screenshot', 'trace']),
  runId: safeId,
  attempt: z.number().int().positive().safe(),
  project: safeId,
  caseId,
  findingId: safeId,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: safeId,
    headSha: sha,
    evidenceLevel: z.literal('model_inferred'),
  }),
  sourceVerified: z.literal(true),
  complete: z.boolean(),
  executions: z.array(executionSchema).max(1000),
  attachments: z.array(attachmentSchema).max(2000),
});

type Execution = z.infer<typeof executionSchema>;
type Attachment = z.infer<typeof attachmentSchema>;
type CorrelatedEvidence = {
  installationId: number;
  repositoryId: number;
  headSha: string;
  findingId: string;
  kind: 'playwright-journey' | 'screenshot' | 'trace';
  tier: 1 | 2;
  outcome: 'observed' | 'test_reproduced' | 'runtime_verified';
  evidenceRef: string;
};

function executionKey(record: Pick<Execution, 'runId' | 'attempt' | 'project' | 'caseId'>): string {
  return JSON.stringify([record.runId, record.attempt, record.project, record.caseId]);
}

function executionRef(record: Execution): string {
  const digest = createHash('sha256').update(executionKey(record)).digest('hex');
  return `journey:${digest}`;
}

function attachmentBinding(record: Attachment): string {
  return JSON.stringify([
    record.installationId,
    record.repositoryId,
    record.headSha,
    record.runId,
    record.attempt,
    record.project,
    record.caseId,
    record.findingId,
    record.kind,
  ]);
}

/** Correlates a caller-verified normalized inventory; it does not verify the source or artifacts. */
export function correlateJourneyWiseArtifacts(input: unknown) {
  const parsed = inputSchema.parse(input);
  if (parsed.executions.length + parsed.attachments.length > 2000) {
    throw new Error('JourneyWise artifact inventory exceeds the evidence limit.');
  }
  if (parsed.finding.headSha !== parsed.scope.headSha) {
    throw new Error('JourneyWise artifact finding head mismatch.');
  }

  for (const record of [...parsed.executions, ...parsed.attachments]) {
    if (
      record.installationId !== parsed.scope.installationId ||
      record.repositoryId !== parsed.scope.repositoryId ||
      record.headSha !== parsed.scope.headSha
    ) {
      throw new Error('JourneyWise artifact inventory scope mismatch.');
    }
  }

  const executions = new Map<string, Execution>();
  const conflictingExecutions = new Set<string>();
  let complete = parsed.complete;
  for (const execution of parsed.executions) {
    const key = executionKey(execution);
    const previous = executions.get(key);
    if (conflictingExecutions.has(key)) continue;
    if (previous && JSON.stringify(previous) !== JSON.stringify(execution)) {
      complete = false;
      conflictingExecutions.add(key);
      executions.delete(key);
    } else executions.set(key, execution);
  }

  const refBindings = new Map<string, Set<string>>();
  for (const attachment of parsed.attachments) {
    const bindings = refBindings.get(attachment.ref) ?? new Set<string>();
    bindings.add(attachmentBinding(attachment));
    refBindings.set(attachment.ref, bindings);
  }

  const evidence: CorrelatedEvidence[] = parsed.executions.map((execution) => ({
    ...parsed.scope,
    findingId: execution.findingId,
    kind: 'playwright-journey' as const,
    tier: 1 as const,
    outcome: execution.outcome,
    evidenceRef: executionRef(execution),
  }));
  for (const attachment of parsed.attachments) {
    if (refBindings.get(attachment.ref)?.size !== 1) {
      complete = false;
      continue;
    }
    const key = executionKey(attachment);
    const execution = executions.get(key);
    if (!execution || execution.findingId !== attachment.findingId) {
      complete = false;
      continue;
    }
    evidence.push({
      ...parsed.scope,
      findingId: attachment.findingId,
      kind: attachment.kind,
      tier: 2,
      outcome: 'observed',
      evidenceRef: attachment.ref,
    });
  }

  const assessment = assessJourneyWiseCi({
    scope: parsed.scope,
    finding: parsed.finding,
    complete,
    evidence,
  });
  return { assessment, complete };
}

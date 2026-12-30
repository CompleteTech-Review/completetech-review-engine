import { z } from 'zod';

const scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
});
const identity = z.string().min(1).max(200).regex(/\S/);
const path = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.includes('\\') &&
      value.split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
      [...value].every((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && code !== 127;
      }),
  );
const status = z.enum([
  'broken',
  'passed',
  'skipped-domain',
  'transient-timeout',
  'restricted-resource',
  'unresolved-redirect',
]);
const target = z.strictObject({
  findingId: identity,
  sourcePath: path,
  sourceLine: z.number().int().positive().safe(),
  destinationId: identity,
});
const attempt = scope.extend(target.shape).extend({
  source: z.enum(['static_tool', 'test', 'runtime']),
  attemptId: identity,
  status,
});
const selection = scope.extend(target.shape).extend({ attemptId: identity });
const inputSchema = z.strictObject({
  scope,
  findings: z
    .array(
      z.strictObject({
        id: identity,
        evidenceLevel: z.string(),
        source: z.strictObject({ path, line: z.number().int().positive().safe() }),
        destinationId: identity,
      }),
    )
    .max(1000),
  attempts: z.array(attempt).max(2000),
  selections: z.array(selection).max(2000),
});
export type DocSmithLinkAttemptSelectionInput = z.input<typeof inputSchema>;

type WithheldReason = 'stale-selection' | 'selected-attempt-absent' | 'contradictory-attempt';

const targetKey = (value: z.infer<typeof target>) =>
  JSON.stringify([value.findingId, value.sourcePath, value.sourceLine, value.destinationId]);
const scopeMatches = (a: z.infer<typeof scope>, b: z.infer<typeof scope>) =>
  a.installationId === b.installationId &&
  a.repositoryId === b.repositoryId &&
  a.headSha === b.headSha;

/**
 * Selects caller-authorized normalized attempts for exact finding/location/destination targets.
 * It neither fetches destinations nor decides whether a retry should be made.
 */
export function selectDocSmithLinkAttempts(input: DocSmithLinkAttemptSelectionInput) {
  const parsed = inputSchema.parse(input);
  const findingIds = new Set(parsed.findings.map(({ id }) => id));
  if (findingIds.size !== parsed.findings.length) throw new Error('duplicate finding id');

  const findingTargets = new Set(
    parsed.findings.map((finding) =>
      targetKey({
        findingId: finding.id,
        sourcePath: finding.source.path,
        sourceLine: finding.source.line,
        destinationId: finding.destinationId,
      }),
    ),
  );
  const uniqueSelections = new Map<string, z.infer<typeof selection>>();
  for (const selected of parsed.selections) {
    const key = `${targetKey(selected)}:${selected.attemptId}`;
    uniqueSelections.set(key, selected);
  }
  const byTarget = new Map<string, z.infer<typeof selection>[]>();
  for (const selected of uniqueSelections.values()) {
    const key = targetKey(selected);
    byTarget.set(key, [...(byTarget.get(key) ?? []), selected]);
  }

  const checks: Array<{
    installationId: number;
    repositoryId: number;
    headSha: string;
    findingId: string;
    source: 'static_tool' | 'test' | 'runtime';
    sourcePath: string;
    sourceLine: number;
    destinationId: string;
    status: z.infer<typeof status>;
  }> = [];
  const withheld: Array<{
    findingId: string;
    sourcePath: string;
    sourceLine: number;
    destinationId: string;
    reason: WithheldReason;
  }> = [];

  for (const [key, choices] of byTarget) {
    const selected = choices[0]!;
    const report = (reason: WithheldReason) =>
      withheld.push({
        findingId: selected.findingId,
        sourcePath: selected.sourcePath,
        sourceLine: selected.sourceLine,
        destinationId: selected.destinationId,
        reason,
      });
    if (!scopeMatches(selected, parsed.scope) || !findingTargets.has(key)) {
      report('stale-selection');
      continue;
    }
    if (choices.length !== 1) {
      report('contradictory-attempt');
      continue;
    }

    const matching = parsed.attempts.filter(
      (candidate) => targetKey(candidate) === key && candidate.attemptId === selected.attemptId,
    );
    if (matching.length === 0) {
      report('selected-attempt-absent');
      continue;
    }
    if (matching.some((candidate) => !scopeMatches(candidate, parsed.scope))) {
      report('stale-selection');
      continue;
    }
    const uniqueResults = new Map(
      matching.map((candidate) => [
        JSON.stringify([candidate.source, candidate.status]),
        candidate,
      ]),
    );
    if (uniqueResults.size !== 1) {
      report('contradictory-attempt');
      continue;
    }
    const chosen = uniqueResults.values().next().value!;
    checks.push({
      installationId: chosen.installationId,
      repositoryId: chosen.repositoryId,
      headSha: chosen.headSha,
      findingId: chosen.findingId,
      source: chosen.source,
      sourcePath: chosen.sourcePath,
      sourceLine: chosen.sourceLine,
      destinationId: chosen.destinationId,
      status: chosen.status,
    });
  }

  return { checks, withheld };
}

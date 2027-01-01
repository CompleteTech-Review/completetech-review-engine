import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import { evaluateDocSmithCi } from './docsmith-ci.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const repoPath = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\\?#:]+$/)
  .refine(
    (path) =>
      !path.startsWith('/') &&
      path.split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
      Array.from(path).every((character) => {
        const codePoint = character.codePointAt(0) ?? 0;
        return codePoint >= 32 && !(codePoint >= 127 && codePoint <= 159);
      }),
    {
      message: 'expected canonical repository-relative path',
    },
  );
const diagnostic = z.strictObject({
  tool: z.enum(['typedoc-build', 'sphinx-build']),
  document: repoPath,
  line: z.number().int().positive().safe(),
  column: z.number().int().positive().safe().nullable(),
  code: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9._:-]+$/),
});
const finding = z.strictObject({
  id: z.string().min(1).max(200).regex(/\S/),
  evidenceLevel: EvidenceLevelSchema,
  document: repoPath,
  line: z.number().int().positive().safe(),
  column: z.number().int().positive().safe().nullable(),
});
const inputSchema = z.strictObject({
  scope,
  reviewedScope: scope,
  buildId: z.string().min(1).max(200).regex(/\S/),
  collection: z.enum(['complete', 'failed']),
  findings: z.array(finding).max(1000),
  diagnostics: z.array(diagnostic).max(2000),
});

export type DocSmithBuildDiagnosticsInput = z.input<typeof inputSchema>;

/**
 * Projects already sanitized TypeDoc and Sphinx diagnostics for one caller-trusted
 * build identity. This function does not authenticate the build or establish that
 * its scope is current; callers must do that before invoking it.
 */
export function evaluateDocSmithBuildDiagnostics(input: DocSmithBuildDiagnosticsInput) {
  const parsed = inputSchema.parse(input);
  if (
    parsed.scope.installationId !== parsed.reviewedScope.installationId ||
    parsed.scope.repositoryId !== parsed.reviewedScope.repositoryId ||
    parsed.scope.headSha !== parsed.reviewedScope.headSha
  ) {
    throw new Error('DocSmith build scope mismatch');
  }
  const findingIds = new Set(parsed.findings.map(({ id }) => id));
  if (findingIds.size !== parsed.findings.length) throw new Error('duplicate finding id');

  const matched = new Map<number, string>();
  const unmatchedDiagnostics = [] as typeof parsed.diagnostics;
  parsed.diagnostics.forEach((item, index) => {
    const match = parsed.findings.find(
      (candidate) =>
        candidate.document === item.document &&
        candidate.line === item.line &&
        candidate.column === item.column,
    );
    if (match) matched.set(index, match.id);
    else unmatchedDiagnostics.push(item);
  });

  if (parsed.collection === 'failed') {
    return {
      summary: 'CI evidence availability is unknown.',
      cards: parsed.findings.map(({ id, evidenceLevel }) => ({
        id,
        evidenceLevel,
        ciEvidence: 'CI evidence availability is unknown.',
      })),
      buildId: parsed.buildId,
      unmatchedDiagnostics,
      collection: parsed.collection,
    };
  }

  const seen = new Set<string>();
  const evidence = parsed.diagnostics.flatMap((item, index) => {
    const findingId = matched.get(index);
    const key = `${item.tool}\0${item.document}\0${item.line}\0${item.column}\0${item.code}\0${findingId}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [
      {
        ...parsed.scope,
        tool: item.tool,
        tier: 1 as const,
        source: 'static_tool' as const,
        outcome: 'failed' as const,
        findingId: findingId ?? null,
      },
    ];
  });

  return {
    ...evaluateDocSmithCi({
      scope: parsed.scope,
      complete: true,
      findings: parsed.findings.map(({ id, evidenceLevel }) => ({ id, evidenceLevel })),
      evidence,
    }),
    buildId: parsed.buildId,
    unmatchedDiagnostics,
    collection: parsed.collection,
  };
}

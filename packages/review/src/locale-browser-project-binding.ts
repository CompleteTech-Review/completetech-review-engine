import { z } from 'zod';
import { assessLocaleRerunEvidence } from './locale-rerun-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/u);
const projectId = z.string().trim().min(1).max(200);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const ownershipSchema = scopeSchema.extend({ project: projectId });
const scopedProjectRecord = scopeSchema.extend({ project: projectId });
const associationSchema = scopedProjectRecord.extend({
  caseId: z.string().min(1).max(200).regex(/\S/u),
  tool: z.enum(['playwright-pseudolocalization', 'playwright-rtl-tests']),
  locale: z.string().trim().min(1).max(100),
  direction: z.enum(['ltr', 'rtl']),
  findingId: z.string().min(1).max(200).regex(/\S/u),
  source: z.enum(['test', 'runtime']),
  evidenceRef: z.string().min(1).max(200).regex(/\S/u),
});
const attemptSchema = scopedProjectRecord.extend({
  caseId: z.string().min(1).max(200).regex(/\S/u),
  tool: z.enum(['playwright-pseudolocalization', 'playwright-rtl-tests']),
  locale: z.string().trim().min(1).max(100),
  direction: z.enum(['ltr', 'rtl']),
  attemptId: z.string().min(1).max(200).regex(/\S/u),
  attemptNumber: z.number().int().min(1).max(100),
  attemptCount: z.number().int().min(1).max(100),
  finalAttemptId: z.string().min(1).max(200).regex(/\S/u),
});
const observationSchema = scopedProjectRecord.extend({
  caseId: z.string().min(1).max(200).regex(/\S/u),
  tool: z.enum(['playwright-pseudolocalization', 'playwright-rtl-tests']),
  locale: z.string().trim().min(1).max(100),
  direction: z.enum(['ltr', 'rtl']),
  attemptId: z.string().min(1).max(200).regex(/\S/u),
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: z.string().min(1).max(200).regex(/\S/u),
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  }),
  projectOwnership: z.array(ownershipSchema).min(1).max(100),
  requestedProject: projectId,
  complete: z.boolean(),
  associations: z.array(associationSchema).max(1000),
  attempts: z.array(attemptSchema).max(2000),
  observations: z.array(observationSchema).max(2000),
});

type ScopedProjectRecord = z.infer<typeof scopedProjectRecord>;

function assertScopeMatch(scope: z.infer<typeof scopeSchema>, item: z.infer<typeof scopeSchema>) {
  if (
    item.installationId !== scope.installationId ||
    item.repositoryId !== scope.repositoryId ||
    item.headSha !== scope.headSha
  ) {
    throw new TypeError('Locale browser project binding scope mismatch');
  }
}

function assertOwnedProject(project: string, owned: Set<string>) {
  if (!owned.has(project)) throw new TypeError('Locale browser project has no trusted ownership');
}

/** Selects one trusted browser project before delegating to the locale rerun assessor. */
export function assessLocaleBrowserProjectBinding(input: unknown) {
  const parsed = inputSchema.parse(input);
  const { scope, finding, projectOwnership, requestedProject } = parsed;

  if (finding.headSha !== scope.headSha) {
    throw new TypeError('Locale browser project binding scope mismatch');
  }

  const ownedProjects = new Set<string>();
  for (const owner of projectOwnership) {
    assertScopeMatch(scope, owner);
    if (ownedProjects.has(owner.project)) {
      throw new TypeError('Ambiguous trusted browser project ownership');
    }
    ownedProjects.add(owner.project);
  }
  assertOwnedProject(requestedProject, ownedProjects);

  const records: ScopedProjectRecord[] = [
    ...parsed.associations,
    ...parsed.attempts,
    ...parsed.observations,
  ];
  for (const record of records) {
    assertScopeMatch(scope, record);
    assertOwnedProject(record.project, ownedProjects);
  }

  return assessLocaleRerunEvidence({
    scope,
    finding,
    complete: parsed.complete,
    associations: parsed.associations
      .filter((item) => item.project === requestedProject)
      .map(({ project: _project, ...item }) => item),
    attempts: parsed.attempts
      .filter((item) => item.project === requestedProject)
      .map(({ project: _project, ...item }) => item),
    observations: parsed.observations
      .filter((item) => item.project === requestedProject)
      .map(({ project: _project, ...item }) => item),
  });
}

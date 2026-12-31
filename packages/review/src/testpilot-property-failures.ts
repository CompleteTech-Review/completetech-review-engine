import { createHash } from 'node:crypto';
import { z } from 'zod';
import { evaluateTestPilotCi } from './test-pilot-ci.js';

const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});

const Id = z.string().min(1).max(200).regex(/\S/u);
const Tool = z.enum(['hypothesis', 'fast-check']);
const Tier = z.union([z.literal(1), z.literal(2)]);
const Level = z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']);
const PropertyStatus = z.enum([
  'failed_confirmed',
  'shrink_failed',
  'passed',
  'skipped',
  'exhausted',
  'interrupted',
  'infrastructure_error',
]);

const SuiteSchema = Scope.extend({
  suiteId: Id,
  tool: Tool,
});

const RunSchema = Scope.extend({
  runId: Id,
  suiteId: Id,
  tool: Tool,
  sequence: z.number().int().positive().safe(),
  attested: z.boolean(),
});

const CaseSchema = Scope.extend({
  caseId: Id,
  suiteId: Id,
  tool: Tool,
  propertyName: Id,
});

const AttemptSchema = Scope.extend({
  tool: Tool,
  tier: Tier,
  suiteId: Id,
  runId: Id,
  caseId: Id,
  propertyName: Id,
  attempt: z.number().int().positive().safe(),
  status: PropertyStatus,
  counterexampleConfirmed: z.boolean(),
  attested: z.boolean(),
  matchedFindingId: Id.nullable(),
});

const SnapshotSchema = z.strictObject({
  scope: Scope,
  complete: z.literal(true),
  findings: z.array(z.strictObject({ id: Id, evidenceLevel: Level })).max(1000),
  suites: z.array(SuiteSchema).max(500),
  runs: z.array(RunSchema).max(1000),
  cases: z.array(CaseSchema).max(2000),
  attempts: z.array(AttemptSchema).max(2000),
});

type ScopeRecord = z.infer<typeof Scope>;
type AttemptRecord = z.infer<typeof AttemptSchema>;
type RunRecord = z.infer<typeof RunSchema>;

export type TestPilotPropertySnapshot = z.input<typeof SnapshotSchema>;

export type TestPilotPropertyClassification =
  | 'confirmed_failure'
  | 'unattested_failure'
  | 'shrink_failed'
  | 'passed'
  | 'skipped'
  | 'exhausted'
  | 'interrupted'
  | 'infrastructure_error';

export interface ProjectedPropertyEvidence {
  evidenceId: string;
  tool: z.infer<typeof Tool>;
  tier: z.infer<typeof Tier>;
  suiteId: string;
  runId: string;
  caseId: string;
  propertyName: string;
  matchedFindingId: string | null;
  latestAttempt: number;
  classification: TestPilotPropertyClassification;
  attested: boolean;
  promoted: boolean;
}

function assertSameScope(actual: ScopeRecord, expected: ScopeRecord, label: string): void {
  if (
    actual.installationId !== expected.installationId ||
    actual.repositoryId !== expected.repositoryId ||
    actual.headSha !== expected.headSha
  ) {
    throw new TypeError(`${label} scope mismatch`);
  }
}

function propertyEvidenceId(attempt: AttemptRecord): string {
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        attempt.installationId,
        attempt.repositoryId,
        attempt.headSha,
        attempt.tool,
        attempt.suiteId,
        attempt.runId,
        attempt.caseId,
        attempt.attempt,
      ]),
    )
    .digest('hex')
    .slice(0, 32);
  return `prop:${attempt.tool}:${digest}`;
}

function attemptSignature(attempt: AttemptRecord): string {
  return JSON.stringify([
    attempt.tier,
    attempt.propertyName,
    attempt.status,
    attempt.counterexampleConfirmed,
    attempt.attested,
    attempt.matchedFindingId,
  ]);
}

function compareIdentity(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function classifyAttempt(
  attempt: AttemptRecord,
  run: RunRecord,
): {
  classification: TestPilotPropertyClassification;
  source: 'test' | 'context';
  outcome: 'failed' | 'passed' | 'skipped';
} {
  if (attempt.status === 'failed_confirmed') {
    if (attempt.attested && run.attested && attempt.counterexampleConfirmed) {
      return { classification: 'confirmed_failure', source: 'test', outcome: 'failed' };
    }
    return { classification: 'unattested_failure', source: 'context', outcome: 'skipped' };
  }
  if (attempt.status === 'passed') {
    return { classification: 'passed', source: 'test', outcome: 'passed' };
  }
  return { classification: attempt.status, source: 'test', outcome: 'skipped' };
}

/**
 * Projects normalized, bounded Hypothesis and fast-check property runs into
 * {@link evaluateTestPilotCi}. Each property is bound to a verified suite, run,
 * case and optional finding independently of generated examples. Examples,
 * seeds and exception text are rejected by strict schemas and never retained.
 */
export function evaluateTestPilotPropertyFailures(input: TestPilotPropertySnapshot) {
  const snapshot = SnapshotSchema.parse(input);
  const { scope } = snapshot;

  const findingIds = new Set<string>();
  for (const finding of snapshot.findings) {
    if (findingIds.has(finding.id)) throw new TypeError('Duplicate finding ID');
    findingIds.add(finding.id);
  }

  const suitesById = new Map<string, z.infer<typeof SuiteSchema>>();
  for (const suite of snapshot.suites) {
    assertSameScope(suite, scope, 'Suite');
    if (suitesById.has(suite.suiteId)) throw new TypeError('Duplicate suite ID');
    suitesById.set(suite.suiteId, suite);
  }

  const runsById = new Map<string, RunRecord>();
  for (const run of snapshot.runs) {
    assertSameScope(run, scope, 'Run');
    if (runsById.has(run.runId)) throw new TypeError('Duplicate run ID');
    const suite = suitesById.get(run.suiteId);
    if (!suite) throw new TypeError('Missing verified suite association for run');
    if (suite.tool !== run.tool) throw new TypeError('Run tool does not match suite tool');
    runsById.set(run.runId, run);
  }

  const casesById = new Map<string, z.infer<typeof CaseSchema>>();
  for (const propertyCase of snapshot.cases) {
    assertSameScope(propertyCase, scope, 'Case');
    if (casesById.has(propertyCase.caseId)) throw new TypeError('Duplicate case ID');
    const suite = suitesById.get(propertyCase.suiteId);
    if (!suite) throw new TypeError('Missing verified suite association for case');
    if (suite.tool !== propertyCase.tool) {
      throw new TypeError('Case tool does not match suite tool');
    }
    casesById.set(propertyCase.caseId, propertyCase);
  }

  const byExactKey = new Map<string, string>();
  const bySequenceKey = new Map<string, string>();
  const latestByProperty = new Map<string, { attempt: AttemptRecord; run: RunRecord }>();

  for (const attempt of snapshot.attempts) {
    assertSameScope(attempt, scope, 'Property attempt');

    if (attempt.status === 'failed_confirmed' && !attempt.counterexampleConfirmed) {
      throw new TypeError('Confirmed property failure requires counterexampleConfirmed');
    }
    if (attempt.status !== 'failed_confirmed' && attempt.counterexampleConfirmed) {
      throw new TypeError('Only failed_confirmed may set counterexampleConfirmed');
    }

    const suite = suitesById.get(attempt.suiteId);
    if (!suite) throw new TypeError('Missing verified suite association');
    const run = runsById.get(attempt.runId);
    if (!run) throw new TypeError('Missing verified run association');
    const propertyCase = casesById.get(attempt.caseId);
    if (!propertyCase) throw new TypeError('Missing verified case association');

    if (
      suite.tool !== attempt.tool ||
      run.tool !== attempt.tool ||
      run.suiteId !== attempt.suiteId ||
      propertyCase.tool !== attempt.tool ||
      propertyCase.suiteId !== attempt.suiteId ||
      propertyCase.propertyName !== attempt.propertyName
    ) {
      throw new TypeError('Mismatched suite, run or case association');
    }

    if (attempt.matchedFindingId !== null && !findingIds.has(attempt.matchedFindingId)) {
      throw new TypeError('Missing verified finding association');
    }

    const signature = attemptSignature(attempt);
    const exactKey = JSON.stringify([
      attempt.tool,
      attempt.suiteId,
      attempt.runId,
      attempt.caseId,
      attempt.attempt,
    ]);
    const previousExact = byExactKey.get(exactKey);
    if (previousExact !== undefined) {
      if (previousExact !== signature) {
        throw new TypeError('Conflicting property attempt record');
      }
      continue;
    }
    byExactKey.set(exactKey, signature);

    const sequenceKey = JSON.stringify([
      attempt.tool,
      attempt.suiteId,
      attempt.caseId,
      run.sequence,
      attempt.attempt,
    ]);
    const previousSequence = bySequenceKey.get(sequenceKey);
    if (previousSequence !== undefined && previousSequence !== signature) {
      throw new TypeError('Conflicting property attempt record');
    }
    bySequenceKey.set(sequenceKey, signature);

    const propertyKey = JSON.stringify([attempt.tool, attempt.suiteId, attempt.caseId]);
    const current = latestByProperty.get(propertyKey);
    if (
      !current ||
      run.sequence > current.run.sequence ||
      (run.sequence === current.run.sequence && attempt.attempt > current.attempt.attempt) ||
      (run.sequence === current.run.sequence &&
        attempt.attempt === current.attempt.attempt &&
        compareIdentity(run.runId, current.run.runId) < 0)
    ) {
      latestByProperty.set(propertyKey, { attempt, run });
    }
  }

  const properties: ProjectedPropertyEvidence[] = [];
  const ciEvidence: Parameters<typeof evaluateTestPilotCi>[0]['evidence'] = [];

  const latestProperties = [...latestByProperty.values()].sort(
    (left, right) =>
      compareIdentity(left.attempt.tool, right.attempt.tool) ||
      compareIdentity(left.attempt.suiteId, right.attempt.suiteId) ||
      compareIdentity(left.attempt.caseId, right.attempt.caseId),
  );

  for (const { attempt, run } of latestProperties) {
    const evidenceId = propertyEvidenceId(attempt);
    const { classification, source, outcome } = classifyAttempt(attempt, run);
    const attested = attempt.attested && run.attested;
    properties.push({
      evidenceId,
      tool: attempt.tool,
      tier: attempt.tier,
      suiteId: attempt.suiteId,
      runId: attempt.runId,
      caseId: attempt.caseId,
      propertyName: attempt.propertyName,
      matchedFindingId: attempt.matchedFindingId,
      latestAttempt: attempt.attempt,
      classification,
      attested,
      promoted: classification === 'confirmed_failure' && attempt.matchedFindingId !== null,
    });
    ciEvidence.push({
      ...scope,
      id: evidenceId,
      kind: attempt.tool,
      tier: attempt.tier,
      source,
      outcome,
      matchedFindingId: attempt.matchedFindingId,
    });
  }

  const projection = evaluateTestPilotCi({
    scope,
    complete: true,
    findings: snapshot.findings,
    evidence: ciEvidence,
  });

  return {
    scope: { ...scope },
    findings: projection.findings,
    summary: projection.summary,
    properties,
  };
}

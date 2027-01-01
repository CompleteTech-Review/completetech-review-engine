import {
  evaluateSpecTraceParameterizedInvariant,
  type SpecTraceParameterizedCase,
} from './spectrace-parameterized-invariants.js';
import type { NormalizedJunit, NormalizedTestCase } from './junit.js';
import {
  evaluateSpecTraceCi,
  type SpecTraceCiFinding,
  type SpecTraceCiScope,
} from './spectrace-ci.js';

const SHA = /^[0-9a-f]{40}$/u;
const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= max &&
  ![...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });
const validId = (value: unknown): value is string => validText(value, 256);
const key = (classname: string | null, name: string): string => JSON.stringify([classname, name]);

export interface SpecTraceExpectedShard {
  readonly shardId: string;
  readonly runId: string;
  readonly scope: SpecTraceCiScope;
  /** `complete` may have zero report copies; `incomplete` cannot establish absence. */
  readonly collection: 'complete' | 'incomplete';
}
export interface SpecTraceShardedCase extends SpecTraceParameterizedCase {
  readonly shardId: string;
}
export interface SpecTraceShardReport {
  readonly shardId: string;
  readonly runId: string;
  readonly scope: SpecTraceCiScope;
  readonly report: NormalizedJunit;
}

/** Join only the caller-authorized shard inventory and exact normalized JUnit identities. */
export function evaluateSpecTraceShardedCaseCoverage<T extends SpecTraceCiFinding>(input: {
  readonly scope: SpecTraceCiScope;
  readonly invariantId: string;
  readonly finding: T;
  readonly shards: readonly SpecTraceExpectedShard[];
  readonly roster: readonly SpecTraceShardedCase[];
  readonly reports: readonly SpecTraceShardReport[];
  readonly complete: boolean;
}) {
  const invalid = (): never => {
    throw new Error('Invalid SpecTrace sharded case coverage input');
  };
  const validScope = (scope: SpecTraceCiScope): boolean =>
    !!scope &&
    validId(scope.tenantId) &&
    Number.isSafeInteger(scope.installationId) &&
    scope.installationId > 0 &&
    Number.isSafeInteger(scope.repositoryId) &&
    scope.repositoryId > 0 &&
    typeof scope.headSha === 'string' &&
    SHA.test(scope.headSha);
  const sameScope = (left: SpecTraceCiScope, right: SpecTraceCiScope): boolean =>
    left.tenantId === right.tenantId &&
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha;
  const validReport = (report: NormalizedJunit): boolean =>
    !!report &&
    report.format === 'junit-xml' &&
    report.source === 'test' &&
    report.evidenceLevel === 'test_reproduced' &&
    [0, 1, 2].includes(report.tier) &&
    !!report.tool &&
    validText(report.tool.name, 256) &&
    validText(report.tool.version, 128) &&
    Array.isArray(report.testCases) &&
    report.testCases.length <= 20_000 &&
    report.testCases.every(
      (test: NormalizedTestCase) =>
        !!test &&
        (test.classname === null || validText(test.classname, 1024)) &&
        validText(test.name, 1024) &&
        ['passed', 'failed', 'error', 'skipped'].includes(test.status),
    );

  if (
    !input ||
    !validScope(input.scope) ||
    !validId(input.invariantId) ||
    !input.finding ||
    input.finding.invariantId !== input.invariantId ||
    !Array.isArray(input.shards) ||
    input.shards.length === 0 ||
    input.shards.length > 100 ||
    !Array.isArray(input.roster) ||
    input.roster.length === 0 ||
    input.roster.length > 20_000 ||
    !Array.isArray(input.reports) ||
    input.reports.length > 100 ||
    typeof input.complete !== 'boolean'
  )
    return invalid();

  const shardById = new Map<string, SpecTraceExpectedShard>();
  for (const shard of input.shards) {
    if (
      !shard ||
      !validId(shard.shardId) ||
      !validId(shard.runId) ||
      !validScope(shard.scope) ||
      !sameScope(shard.scope, input.scope) ||
      !['complete', 'incomplete'].includes(shard.collection) ||
      shardById.has(shard.shardId)
    )
      return invalid();
    shardById.set(shard.shardId, shard);
  }
  const roster: SpecTraceParameterizedCase[] = [];
  const casesByShard = new Map<string, Set<string>>();
  const caseIds = new Set<string>();
  for (const item of input.roster) {
    if (
      !item ||
      !validId(item.caseId) ||
      !validId(item.shardId) ||
      !shardById.has(item.shardId) ||
      item.invariantId !== input.invariantId ||
      !(item.classname === null || validText(item.classname, 1024)) ||
      !validText(item.name, 1024) ||
      caseIds.has(item.caseId)
    )
      return invalid();
    caseIds.add(item.caseId);
    const identities = casesByShard.get(item.shardId) ?? new Set<string>();
    const identity = key(item.classname, item.name);
    if (identities.has(identity)) return invalid();
    identities.add(identity);
    casesByShard.set(item.shardId, identities);
    roster.push({
      caseId: item.caseId,
      classname: item.classname,
      name: item.name,
      invariantId: item.invariantId,
    });
  }

  const reports = [] as { scope: SpecTraceCiScope; report: NormalizedJunit }[];
  let totalCases = 0;
  for (const item of input.reports) {
    if (
      !item ||
      !validId(item.shardId) ||
      !validId(item.runId) ||
      !validScope(item.scope) ||
      !validReport(item.report)
    )
      return invalid();
    const shard = shardById.get(item.shardId);
    if (!shard || item.runId !== shard.runId || !sameScope(item.scope, shard.scope))
      return invalid();
    totalCases += item.report.testCases.length;
    if (totalCases > 100_000) return invalid();
    const allowed = casesByShard.get(item.shardId) ?? new Set<string>();
    // Keep report identity, but remove cases assigned to another shard before evaluation.
    const selected = item.report.testCases.filter((test: NormalizedTestCase) =>
      allowed.has(key(test.classname, test.name)),
    );
    if (selected.length)
      reports.push({ scope: item.scope, report: { ...item.report, testCases: selected } });
  }
  const shardIncomplete = input.shards.some((shard) => shard.collection === 'incomplete');
  const delegated = evaluateSpecTraceParameterizedInvariant({
    scope: input.scope,
    invariantId: input.invariantId,
    finding: input.finding,
    roster,
    reports,
    complete: input.complete && !shardIncomplete,
  });
  const failedCaseIds = new Set(
    delegated.cases.filter((item) => item.status === 'failed').map((item) => item.caseId),
  );
  const caseByIdentity = new Map(
    input.roster.map((item) => [key(item.classname, item.name), item]),
  );
  const projection = evaluateSpecTraceCi({
    scope: input.scope,
    findings: [input.finding],
    complete: input.complete && !shardIncomplete,
    reports: reports.map((item) => ({
      ...item,
      links: item.report.testCases.flatMap((testCase, testIndex) => {
        const expected = caseByIdentity.get(key(testCase.classname, testCase.name));
        return expected && failedCaseIds.has(expected.caseId)
          ? [{ testIndex, invariantId: input.invariantId }]
          : [];
      }),
    })),
  });
  const emptyCompleted = input.shards.filter(
    (shard) =>
      shard.collection === 'complete' &&
      !input.reports.some((report) => report.shardId === shard.shardId),
  );
  const explanation =
    emptyCompleted.length && input.complete && !shardIncomplete
      ? `${delegated.explanation} ${emptyCompleted.length} completed shard${emptyCompleted.length === 1 ? ' was' : 's were'} empty.`
      : delegated.explanation;
  return {
    ...delegated,
    finding: projection.findings[0]!,
    card: projection.card,
    summary: projection.summary,
    explanation: explanation.slice(0, 500),
  };
}

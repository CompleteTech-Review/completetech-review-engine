import { z } from 'zod';
import { evaluateApiShieldCi } from './api-shield-ci.js';

const MAX_EXECUTIONS = 200;
const MAX_ASSERTIONS_PER_EXECUTION = 100;
const MAX_TOTAL_ASSERTIONS = 2000;
const MAX_BINDINGS = 500;
const MAX_FINDINGS = 1000;

const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});

const Id = z.string().min(1).max(200).regex(/\S/);
const NonBlankText = z.string().min(1).max(200).regex(/\S/);
const Level = z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']);

const AssertionResult = z.strictObject({
  assertion: NonBlankText,
  skipped: z.boolean(),
  failed: z.boolean(),
});

const ExecutionRecord = z.strictObject({
  collection: NonBlankText,
  item: NonBlankText,
  iteration: z.number().int().nonnegative().safe(),
  status: z.enum(['completed', 'error_before_assertions']),
  assertions: z.array(AssertionResult).max(MAX_ASSERTIONS_PER_EXECUTION),
});

const AssertionBinding = z.strictObject({
  id: Id,
  scope: Scope,
  runId: Id,
  collection: NonBlankText,
  item: NonBlankText,
  iteration: z.number().int().nonnegative().safe(),
  assertion: NonBlankText,
  matchedFindingId: Id.nullable(),
});

const Input = z.strictObject({
  scope: Scope,
  runId: Id,
  complete: z.literal(true),
  findings: z.array(z.strictObject({ id: Id, evidenceLevel: Level })).max(MAX_FINDINGS),
  execution: z.strictObject({
    scope: Scope,
    runId: Id,
    complete: z.literal(true),
    executions: z.array(ExecutionRecord).max(MAX_EXECUTIONS),
  }),
  bindings: z.array(AssertionBinding).max(MAX_BINDINGS),
});

type ScopeValue = z.infer<typeof Scope>;
type Outcome = 'failed' | 'passed' | 'skipped';

function sameScope(left: ScopeValue, right: ScopeValue): boolean {
  return (
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha
  );
}

function requestKey(collection: string, item: string, iteration: number): string {
  return JSON.stringify([collection, item, iteration]);
}

function assertionKey(
  collection: string,
  item: string,
  iteration: number,
  assertion: string,
): string {
  return JSON.stringify([collection, item, iteration, assertion]);
}

/**
 * Offline replay helper that maps a bounded, sanitized subset of decoded Newman
 * execution results into the existing `evaluateApiShieldCi` complete snapshot contract.
 *
 * Callers must independently decode, sanitize, and authenticate the Newman run and
 * supply explicit bindings to the reviewed head, run, and finding. Test results never
 * carry runtime provenance and cannot promote a finding to `runtime_verified`.
 */
export function replayNewmanAssertions(input: z.input<typeof Input>) {
  const parsed = Input.parse(input);

  if (!sameScope(parsed.execution.scope, parsed.scope)) {
    throw new TypeError('Newman execution scope mismatch');
  }
  if (parsed.execution.runId !== parsed.runId) {
    throw new TypeError('Newman execution run mismatch');
  }

  const seenRequests = new Set<string>();
  const outcomes = new Map<string, Outcome>();
  let totalAssertions = 0;

  for (const execution of parsed.execution.executions) {
    const reqKey = requestKey(execution.collection, execution.item, execution.iteration);
    if (seenRequests.has(reqKey)) {
      throw new TypeError('Duplicate Newman request execution identity');
    }
    seenRequests.add(reqKey);

    if (execution.status === 'error_before_assertions') {
      throw new TypeError('Incomplete Newman execution: request errored before assertions ran');
    }

    totalAssertions += execution.assertions.length;
    if (totalAssertions > MAX_TOTAL_ASSERTIONS) {
      throw new TypeError('Newman assertion inventory exceeds maximum bound');
    }

    const seenInRequest = new Set<string>();
    for (const assertion of execution.assertions) {
      if (assertion.skipped && assertion.failed) {
        throw new TypeError('Assertion cannot be both failed and skipped');
      }
      if (seenInRequest.has(assertion.assertion)) {
        throw new TypeError('Ambiguous repeated assertion name in request execution');
      }
      seenInRequest.add(assertion.assertion);

      const outcome: Outcome = assertion.skipped
        ? 'skipped'
        : assertion.failed
          ? 'failed'
          : 'passed';
      outcomes.set(
        assertionKey(
          execution.collection,
          execution.item,
          execution.iteration,
          assertion.assertion,
        ),
        outcome,
      );
    }
  }

  const seenTargets = new Set<string>();
  const evidence = parsed.bindings.map((binding) => {
    if (!sameScope(binding.scope, parsed.scope)) {
      throw new TypeError('Assertion binding scope mismatch');
    }
    if (binding.runId !== parsed.runId) {
      throw new TypeError('Assertion binding run mismatch');
    }

    const targetKey = assertionKey(
      binding.collection,
      binding.item,
      binding.iteration,
      binding.assertion,
    );
    if (seenTargets.has(targetKey)) {
      throw new TypeError('Duplicate Newman assertion binding target');
    }
    seenTargets.add(targetKey);

    const outcome = outcomes.get(targetKey);
    if (outcome === undefined) {
      throw new TypeError('Assertion binding does not match any completed Newman assertion');
    }

    return {
      ...parsed.scope,
      id: binding.id,
      tool: 'newman' as const,
      tier: 1 as const,
      source: 'test' as const,
      outcome,
      matchedFindingId: binding.matchedFindingId,
    };
  });

  return evaluateApiShieldCi({
    scope: parsed.scope,
    complete: true,
    findings: parsed.findings,
    evidence,
  });
}

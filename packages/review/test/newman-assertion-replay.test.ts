import { describe, expect, it } from 'vitest';
import { replayNewmanAssertions } from '../src/newman-assertion-replay.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const staleScope = { ...scope, headSha: 'b'.repeat(40) };
const runId = 'run-1';
const finding = { id: 'finding-1', evidenceLevel: 'static_tool' as const };

function makeBaseInput(): Parameters<typeof replayNewmanAssertions>[0] {
  return {
    scope,
    runId,
    complete: true,
    findings: [finding],
    execution: {
      scope,
      runId,
      complete: true,
      executions: [
        {
          collection: 'orders-api',
          item: 'POST /orders',
          iteration: 0,
          status: 'completed',
          assertions: [
            { assertion: 'status is 201', skipped: false, failed: true },
            { assertion: 'has id header', skipped: false, failed: false },
            { assertion: 'deprecated check', skipped: true, failed: false },
          ],
        },
      ],
    },
    bindings: [
      {
        id: 'ev-1',
        scope,
        runId,
        collection: 'orders-api',
        item: 'POST /orders',
        iteration: 0,
        assertion: 'status is 201',
        matchedFindingId: 'finding-1',
      },
    ],
  };
}

describe('Newman assertion replay', () => {
  it('maps completed failures, passes and skips through evaluateApiShieldCi without runtime promotion', () => {
    const failedResult = replayNewmanAssertions(makeBaseInput());
    expect(failedResult.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'test_reproduced',
        card: 'Matching CI evidence is available for this finding.',
      },
    ]);
    expect(failedResult.summary).toContain('CI evidence matches at least one supplied finding.');

    const passedInput = makeBaseInput();
    passedInput.bindings[0]!.assertion = 'has id header';
    const passedResult = replayNewmanAssertions(passedInput);
    expect(passedResult.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'static_tool',
        card: 'Matching CI evidence is available for this finding.',
      },
    ]);

    const skippedInput = makeBaseInput();
    skippedInput.bindings[0]!.assertion = 'deprecated check';
    const skippedResult = replayNewmanAssertions(skippedInput);
    expect(skippedResult.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'static_tool',
        card: 'Matching CI evidence is available for this finding.',
      },
    ]);
  });

  it('reports no CI evidence when there are no bindings and keeps complete contract', () => {
    const input = makeBaseInput();
    input.bindings = [];
    const result = replayNewmanAssertions(input);
    expect(result.summary).toBe('No CI evidence is available for this head.');
    expect(result.findings[0]?.card).toBe('No CI evidence is available for this head.');
    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('distinguishes duplicate assertion text on two different requests', () => {
    const input = makeBaseInput();
    input.execution.executions = [
      {
        collection: 'orders-api',
        item: 'GET /orders',
        iteration: 0,
        status: 'completed',
        assertions: [{ assertion: 'status is 200', skipped: false, failed: false }],
      },
      {
        collection: 'orders-api',
        item: 'GET /invoices',
        iteration: 0,
        status: 'completed',
        assertions: [{ assertion: 'status is 200', skipped: false, failed: true }],
      },
    ];

    input.bindings = [
      {
        id: 'ev-orders',
        scope,
        runId,
        collection: 'orders-api',
        item: 'GET /orders',
        iteration: 0,
        assertion: 'status is 200',
        matchedFindingId: 'finding-1',
      },
    ];
    expect(replayNewmanAssertions(input).findings[0]?.evidenceLevel).toBe('static_tool');

    input.bindings = [
      {
        id: 'ev-invoices',
        scope,
        runId,
        collection: 'orders-api',
        item: 'GET /invoices',
        iteration: 0,
        assertion: 'status is 200',
        matchedFindingId: 'finding-1',
      },
    ];
    expect(replayNewmanAssertions(input).findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('selects the exact iteration when the same request and assertion run multiple times', () => {
    const input = makeBaseInput();
    input.execution.executions = [
      {
        collection: 'orders-api',
        item: 'POST /orders',
        iteration: 0,
        status: 'completed',
        assertions: [{ assertion: 'status is 201', skipped: false, failed: false }],
      },
      {
        collection: 'orders-api',
        item: 'POST /orders',
        iteration: 1,
        status: 'completed',
        assertions: [{ assertion: 'status is 201', skipped: false, failed: true }],
      },
    ];

    input.bindings[0]!.iteration = 0;
    expect(replayNewmanAssertions(input).findings[0]?.evidenceLevel).toBe('static_tool');

    input.bindings[0]!.iteration = 1;
    expect(replayNewmanAssertions(input).findings[0]?.evidenceLevel).toBe('test_reproduced');

    input.bindings[0]!.iteration = 2;
    expect(() => replayNewmanAssertions(input)).toThrow(/does not match/);
  });

  it('rejects a stale revision on the execution or binding and mismatched run IDs', () => {
    const staleExecution = makeBaseInput();
    staleExecution.execution.scope = staleScope;
    expect(() => replayNewmanAssertions(staleExecution)).toThrow(/scope mismatch/);

    const staleBinding = makeBaseInput();
    staleBinding.bindings[0]!.scope = staleScope;
    expect(() => replayNewmanAssertions(staleBinding)).toThrow(/scope mismatch/);

    const wrongExecutionRun = makeBaseInput();
    wrongExecutionRun.execution.runId = 'run-2';
    expect(() => replayNewmanAssertions(wrongExecutionRun)).toThrow(/run mismatch/);

    const wrongBindingRun = makeBaseInput();
    wrongBindingRun.bindings[0]!.runId = 'run-2';
    expect(() => replayNewmanAssertions(wrongBindingRun)).toThrow(/run mismatch/);
  });

  it('rejects an execution that errored before assertions ran', () => {
    const input = makeBaseInput();
    input.execution.executions = [
      {
        collection: 'orders-api',
        item: 'POST /orders',
        iteration: 0,
        status: 'error_before_assertions' as const,
        assertions: [],
      },
    ];
    expect(() => replayNewmanAssertions(input)).toThrow(/errored before assertions ran/);

    const withAssertions = makeBaseInput();
    withAssertions.execution.executions = [
      {
        collection: 'orders-api',
        item: 'POST /orders',
        iteration: 0,
        status: 'error_before_assertions' as const,
        assertions: [{ assertion: 'status is 201', skipped: false, failed: true }],
      },
    ];
    expect(() => replayNewmanAssertions(withAssertions)).toThrow(/assertions/);
  });

  it('rejects ambiguous repeated request identities, repeated assertions in one request, and duplicate bindings', () => {
    const dupExecution = makeBaseInput();
    dupExecution.execution.executions = [
      dupExecution.execution.executions[0]!,
      { ...dupExecution.execution.executions[0]! },
    ];
    expect(() => replayNewmanAssertions(dupExecution)).toThrow(/Duplicate Newman request/);

    const dupAssertion = makeBaseInput();
    dupAssertion.execution.executions[0]!.assertions = [
      { assertion: 'status is 201', skipped: false, failed: false },
      { assertion: 'status is 201', skipped: false, failed: true },
    ];
    expect(() => replayNewmanAssertions(dupAssertion)).toThrow(/Ambiguous repeated assertion/);

    const dupBindingTarget = makeBaseInput();
    dupBindingTarget.bindings = [
      dupBindingTarget.bindings[0]!,
      { ...dupBindingTarget.bindings[0]!, id: 'ev-2' },
    ];
    expect(() => replayNewmanAssertions(dupBindingTarget)).toThrow(/Duplicate Newman assertion/);
  });

  it('rejects incomplete inventories and contradictory assertion outcomes', () => {
    const incompleteTop = { ...makeBaseInput(), complete: false };
    expect(() => replayNewmanAssertions(incompleteTop as never)).toThrow();

    const incompleteExec = makeBaseInput();
    (incompleteExec.execution as { complete: boolean }).complete = false;
    expect(() => replayNewmanAssertions(incompleteExec as never)).toThrow();

    const failedAndSkipped = makeBaseInput();
    failedAndSkipped.execution.executions[0]!.assertions = [
      { assertion: 'status is 201', skipped: true, failed: true },
    ];
    expect(() => replayNewmanAssertions(failedAndSkipped)).toThrow(/both failed and skipped/);
  });

  it('rejects request bodies, response samples, environment values, and other extra fields', () => {
    const withRequestBody = makeBaseInput();
    expect(() =>
      replayNewmanAssertions({
        ...withRequestBody,
        execution: {
          ...withRequestBody.execution,
          executions: [
            {
              ...withRequestBody.execution.executions[0]!,
              requestBody: '{"secret":"value"}',
            },
          ],
        },
      } as never),
    ).toThrow();

    const withResponseSample = makeBaseInput();
    expect(() =>
      replayNewmanAssertions({
        ...withResponseSample,
        execution: {
          ...withResponseSample.execution,
          executions: [
            {
              ...withResponseSample.execution.executions[0]!,
              responseBody: '{"token":"abc"}',
            },
          ],
        },
      } as never),
    ).toThrow();

    const withEnvironment = makeBaseInput();
    expect(() =>
      replayNewmanAssertions({
        ...withEnvironment,
        execution: {
          ...withEnvironment.execution,
          environment: [{ key: 'API_KEY', value: 'secret' }],
        },
      } as never),
    ).toThrow();

    const withRuntimeSource = makeBaseInput();
    expect(() =>
      replayNewmanAssertions({
        ...withRuntimeSource,
        bindings: [{ ...withRuntimeSource.bindings[0]!, source: 'runtime' }],
      } as never),
    ).toThrow();
  });

  it('keeps unmatched bindings from promoting findings and preserves runtime_verified', () => {
    const input = makeBaseInput();
    input.findings = [{ id: 'finding-1', evidenceLevel: 'runtime_verified' }];
    input.bindings[0]!.matchedFindingId = 'other-finding';
    const result = replayNewmanAssertions(input);
    expect(result.findings[0]).toEqual({
      id: 'finding-1',
      evidenceLevel: 'runtime_verified',
      card: 'No matching CI evidence for this finding.',
    });
    expect(result.summary).toContain('matches none of the supplied findings');
  });

  it('distinguishes names containing delimiters without key collision', () => {
    const input = makeBaseInput();
    input.execution.executions = [
      {
        collection: 'a:b',
        item: 'c',
        iteration: 0,
        status: 'completed',
        assertions: [{ assertion: 'ok', skipped: false, failed: false }],
      },
      {
        collection: 'a',
        item: 'b:c',
        iteration: 0,
        status: 'completed',
        assertions: [{ assertion: 'ok', skipped: false, failed: true }],
      },
    ];
    input.bindings = [
      {
        id: 'ev-1',
        scope,
        runId,
        collection: 'a',
        item: 'b:c',
        iteration: 0,
        assertion: 'ok',
        matchedFindingId: 'finding-1',
      },
    ];
    expect(replayNewmanAssertions(input).findings[0]?.evidenceLevel).toBe('test_reproduced');
  });
});

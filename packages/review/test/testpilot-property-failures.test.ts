import { describe, expect, it } from 'vitest';
import {
  evaluateTestPilotPropertyFailures,
  type TestPilotPropertySnapshot,
} from '../src/testpilot-property-failures.js';

const scope = {
  installationId: 101,
  repositoryId: 202,
  headSha: 'a'.repeat(40),
};

function makeBaseSnapshot(
  overrides: Partial<TestPilotPropertySnapshot> = {},
): TestPilotPropertySnapshot {
  return {
    scope,
    complete: true,
    findings: [{ id: 'finding-1', evidenceLevel: 'model_inferred' }],
    suites: [
      { ...scope, suiteId: 'suite-py', tool: 'hypothesis' },
      { ...scope, suiteId: 'suite-ts', tool: 'fast-check' },
    ],
    runs: [
      {
        ...scope,
        runId: 'run-py-1',
        suiteId: 'suite-py',
        tool: 'hypothesis',
        sequence: 1,
        attested: true,
      },
      {
        ...scope,
        runId: 'run-ts-1',
        suiteId: 'suite-ts',
        tool: 'fast-check',
        sequence: 1,
        attested: true,
      },
    ],
    cases: [
      {
        ...scope,
        caseId: 'case-py-1',
        suiteId: 'suite-py',
        tool: 'hypothesis',
        propertyName: 'roundtrip_preserves_id',
      },
      {
        ...scope,
        caseId: 'case-ts-1',
        suiteId: 'suite-ts',
        tool: 'fast-check',
        propertyName: 'roundtrip_preserves_id',
      },
    ],
    attempts: [
      {
        ...scope,
        tool: 'hypothesis',
        tier: 1,
        suiteId: 'suite-py',
        runId: 'run-py-1',
        caseId: 'case-py-1',
        propertyName: 'roundtrip_preserves_id',
        attempt: 1,
        status: 'failed_confirmed',
        counterexampleConfirmed: true,
        attested: true,
        matchedFindingId: 'finding-1',
      },
    ],
    ...overrides,
  };
}

describe('TestPilot property failure projection', () => {
  it('promotes matched findings for attested confirmed Hypothesis and fast-check failures', () => {
    for (const tool of ['hypothesis', 'fast-check'] as const) {
      const suiteId = tool === 'hypothesis' ? 'suite-py' : 'suite-ts';
      const runId = tool === 'hypothesis' ? 'run-py-1' : 'run-ts-1';
      const caseId = tool === 'hypothesis' ? 'case-py-1' : 'case-ts-1';
      const result = evaluateTestPilotPropertyFailures(
        makeBaseSnapshot({
          attempts: [
            {
              ...scope,
              tool,
              tier: 1,
              suiteId,
              runId,
              caseId,
              propertyName: 'roundtrip_preserves_id',
              attempt: 1,
              status: 'failed_confirmed',
              counterexampleConfirmed: true,
              attested: true,
              matchedFindingId: 'finding-1',
            },
          ],
        }),
      );
      expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
      expect(result.findings[0]?.card).toContain('Matching CI evidence');
      expect(result.summary).toContain('matches at least one');
      expect(result.properties).toHaveLength(1);
      expect(result.properties[0]?.classification).toBe('confirmed_failure');
      expect(result.properties[0]?.promoted).toBe(true);
      expect(result.properties[0]?.evidenceId.length).toBeGreaterThan(0);
      expect(result.properties[0]?.evidenceId.length).toBeLessThanOrEqual(200);
    }
  });

  it('distinguishes confirmed failures from skipped, exhausted, interrupted, infrastructure errors and failed shrinks', () => {
    const nonPromoting = [
      { status: 'skipped' as const, counterexampleConfirmed: false, expected: 'skipped' },
      { status: 'exhausted' as const, counterexampleConfirmed: false, expected: 'exhausted' },
      { status: 'interrupted' as const, counterexampleConfirmed: false, expected: 'interrupted' },
      {
        status: 'infrastructure_error' as const,
        counterexampleConfirmed: false,
        expected: 'infrastructure_error',
      },
      {
        status: 'shrink_failed' as const,
        counterexampleConfirmed: false,
        expected: 'shrink_failed',
      },
      { status: 'passed' as const, counterexampleConfirmed: false, expected: 'passed' },
    ];

    for (const item of nonPromoting) {
      const result = evaluateTestPilotPropertyFailures(
        makeBaseSnapshot({
          attempts: [
            {
              ...scope,
              tool: 'fast-check',
              tier: 1,
              suiteId: 'suite-ts',
              runId: 'run-ts-1',
              caseId: 'case-ts-1',
              propertyName: 'roundtrip_preserves_id',
              attempt: 1,
              status: item.status,
              counterexampleConfirmed: item.counterexampleConfirmed,
              attested: true,
              matchedFindingId: 'finding-1',
            },
          ],
        }),
      );
      expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
      expect(result.properties[0]?.classification).toBe(item.expected);
      expect(result.properties[0]?.promoted).toBe(false);
    }
  });

  it('rejects contradictory status and counterexampleConfirmed combinations', () => {
    expect(() =>
      evaluateTestPilotPropertyFailures(
        makeBaseSnapshot({
          attempts: [
            {
              ...scope,
              tool: 'hypothesis',
              tier: 1,
              suiteId: 'suite-py',
              runId: 'run-py-1',
              caseId: 'case-py-1',
              propertyName: 'roundtrip_preserves_id',
              attempt: 1,
              status: 'failed_confirmed',
              counterexampleConfirmed: false,
              attested: true,
              matchedFindingId: 'finding-1',
            },
          ],
        }),
      ),
    ).toThrow(TypeError);

    expect(() =>
      evaluateTestPilotPropertyFailures(
        makeBaseSnapshot({
          attempts: [
            {
              ...scope,
              tool: 'fast-check',
              tier: 1,
              suiteId: 'suite-ts',
              runId: 'run-ts-1',
              caseId: 'case-ts-1',
              propertyName: 'roundtrip_preserves_id',
              attempt: 1,
              status: 'shrink_failed',
              counterexampleConfirmed: true,
              attested: true,
              matchedFindingId: 'finding-1',
            },
          ],
        }),
      ),
    ).toThrow(TypeError);
  });

  it('keeps duplicate property names in different suites independent', () => {
    const result = evaluateTestPilotPropertyFailures(
      makeBaseSnapshot({
        findings: [
          { id: 'finding-py', evidenceLevel: 'model_inferred' },
          { id: 'finding-ts', evidenceLevel: 'model_inferred' },
        ],
        attempts: [
          {
            ...scope,
            tool: 'hypothesis',
            tier: 1,
            suiteId: 'suite-py',
            runId: 'run-py-1',
            caseId: 'case-py-1',
            propertyName: 'roundtrip_preserves_id',
            attempt: 1,
            status: 'failed_confirmed',
            counterexampleConfirmed: true,
            attested: true,
            matchedFindingId: 'finding-py',
          },
          {
            ...scope,
            tool: 'fast-check',
            tier: 1,
            suiteId: 'suite-ts',
            runId: 'run-ts-1',
            caseId: 'case-ts-1',
            propertyName: 'roundtrip_preserves_id',
            attempt: 1,
            status: 'passed',
            counterexampleConfirmed: false,
            attested: true,
            matchedFindingId: 'finding-ts',
          },
        ],
      }),
    );

    const byId = new Map(result.findings.map((finding) => [finding.id, finding]));
    expect(byId.get('finding-py')?.evidenceLevel).toBe('test_reproduced');
    expect(byId.get('finding-ts')?.evidenceLevel).toBe('model_inferred');
    expect(result.properties).toHaveLength(2);
    expect(result.properties[0]?.evidenceId).not.toBe(result.properties[1]?.evidenceId);
  });

  it('does not promote when a passing rerun supersedes an earlier failure in the same run or a later run', () => {
    const sameRun = evaluateTestPilotPropertyFailures(
      makeBaseSnapshot({
        attempts: [
          {
            ...scope,
            tool: 'hypothesis',
            tier: 1,
            suiteId: 'suite-py',
            runId: 'run-py-1',
            caseId: 'case-py-1',
            propertyName: 'roundtrip_preserves_id',
            attempt: 1,
            status: 'failed_confirmed',
            counterexampleConfirmed: true,
            attested: true,
            matchedFindingId: 'finding-1',
          },
          {
            ...scope,
            tool: 'hypothesis',
            tier: 1,
            suiteId: 'suite-py',
            runId: 'run-py-1',
            caseId: 'case-py-1',
            propertyName: 'roundtrip_preserves_id',
            attempt: 2,
            status: 'passed',
            counterexampleConfirmed: false,
            attested: true,
            matchedFindingId: 'finding-1',
          },
        ],
      }),
    );
    expect(sameRun.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(sameRun.properties[0]?.classification).toBe('passed');
    expect(sameRun.properties[0]?.latestAttempt).toBe(2);
    expect(sameRun.properties[0]?.promoted).toBe(false);

    const laterRun = evaluateTestPilotPropertyFailures(
      makeBaseSnapshot({
        runs: [
          {
            ...scope,
            runId: 'run-py-1',
            suiteId: 'suite-py',
            tool: 'hypothesis',
            sequence: 1,
            attested: true,
          },
          {
            ...scope,
            runId: 'run-py-2',
            suiteId: 'suite-py',
            tool: 'hypothesis',
            sequence: 2,
            attested: true,
          },
        ],
        attempts: [
          {
            ...scope,
            tool: 'hypothesis',
            tier: 1,
            suiteId: 'suite-py',
            runId: 'run-py-1',
            caseId: 'case-py-1',
            propertyName: 'roundtrip_preserves_id',
            attempt: 1,
            status: 'failed_confirmed',
            counterexampleConfirmed: true,
            attested: true,
            matchedFindingId: 'finding-1',
          },
          {
            ...scope,
            tool: 'hypothesis',
            tier: 1,
            suiteId: 'suite-py',
            runId: 'run-py-2',
            caseId: 'case-py-1',
            propertyName: 'roundtrip_preserves_id',
            attempt: 1,
            status: 'passed',
            counterexampleConfirmed: false,
            attested: true,
            matchedFindingId: 'finding-1',
          },
        ],
      }),
    );
    expect(laterRun.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(laterRun.properties).toHaveLength(1);
    expect(laterRun.properties[0]?.runId).toBe('run-py-2');
    expect(laterRun.properties[0]?.classification).toBe('passed');
    expect(laterRun.properties[0]?.promoted).toBe(false);
  });

  it('rejects missing suite, run, case, and finding associations and mismatched bindings', () => {
    const base = makeBaseSnapshot();
    const cases: TestPilotPropertySnapshot[] = [
      makeBaseSnapshot({ suites: [] }),
      makeBaseSnapshot({ runs: [] }),
      makeBaseSnapshot({ cases: [] }),
      makeBaseSnapshot({
        attempts: [{ ...base.attempts[0]!, matchedFindingId: 'missing-finding' }],
      }),
      makeBaseSnapshot({
        attempts: [{ ...base.attempts[0]!, propertyName: 'different_property_name' }],
      }),
      makeBaseSnapshot({
        attempts: [{ ...base.attempts[0]!, suiteId: 'suite-ts' }],
      }),
      makeBaseSnapshot({
        runs: [{ ...base.runs[0]!, suiteId: 'suite-ts' }],
      }),
    ];

    for (const bad of cases) {
      const before = JSON.stringify(bad);
      expect(() => evaluateTestPilotPropertyFailures(bad)).toThrow(TypeError);
      expect(JSON.stringify(bad)).toBe(before);
    }
  });

  it('allows legitimately unmatched properties without promoting any finding', () => {
    const base = makeBaseSnapshot();
    const result = evaluateTestPilotPropertyFailures(
      makeBaseSnapshot({
        attempts: [{ ...base.attempts[0]!, matchedFindingId: null }],
      }),
    );
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.findings[0]?.card).toContain('No matching CI evidence');
    expect(result.summary).toContain('matches none');
    expect(result.properties[0]?.promoted).toBe(false);
  });

  it('rejects conflicting attempt records for the same binding and attempt or sequence', () => {
    const base = makeBaseSnapshot();
    const first = base.attempts[0]!;
    expect(() =>
      evaluateTestPilotPropertyFailures(
        makeBaseSnapshot({
          attempts: [first, { ...first, status: 'passed', counterexampleConfirmed: false }],
        }),
      ),
    ).toThrow(TypeError);

    expect(() =>
      evaluateTestPilotPropertyFailures(
        makeBaseSnapshot({
          runs: [
            {
              ...scope,
              runId: 'run-py-1',
              suiteId: 'suite-py',
              tool: 'hypothesis',
              sequence: 1,
              attested: true,
            },
            {
              ...scope,
              runId: 'run-py-2',
              suiteId: 'suite-py',
              tool: 'hypothesis',
              sequence: 1,
              attested: true,
            },
          ],
          attempts: [
            first,
            {
              ...first,
              runId: 'run-py-2',
              status: 'passed',
              counterexampleConfirmed: false,
            },
          ],
        }),
      ),
    ).toThrow(TypeError);
  });

  it('deduplicates identical attempt records idempotently', () => {
    const base = makeBaseSnapshot();
    const first = base.attempts[0]!;
    const result = evaluateTestPilotPropertyFailures(
      makeBaseSnapshot({
        attempts: [first, { ...first }],
      }),
    );
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(result.properties).toHaveLength(1);
  });

  it('does not promote unattested attempts or runs and preserves existing stronger levels', () => {
    const base = makeBaseSnapshot();
    const unattestedAttempt = evaluateTestPilotPropertyFailures(
      makeBaseSnapshot({
        attempts: [{ ...base.attempts[0]!, attested: false }],
      }),
    );
    expect(unattestedAttempt.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(unattestedAttempt.properties[0]?.classification).toBe('unattested_failure');
    expect(unattestedAttempt.properties[0]?.promoted).toBe(false);

    const unattestedRun = evaluateTestPilotPropertyFailures(
      makeBaseSnapshot({
        runs: [{ ...base.runs[0]!, attested: false }],
      }),
    );
    expect(unattestedRun.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(unattestedRun.properties[0]?.classification).toBe('unattested_failure');
    expect(unattestedRun.properties[0]?.promoted).toBe(false);

    const stronger = evaluateTestPilotPropertyFailures(
      makeBaseSnapshot({
        findings: [{ id: 'finding-1', evidenceLevel: 'runtime_verified' }],
      }),
    );
    expect(stronger.findings[0]?.evidenceLevel).toBe('runtime_verified');
  });

  it('rejects stale head, wrong repository, wrong installation and incomplete snapshots without mutating input', () => {
    const base = makeBaseSnapshot();
    const staleHead = makeBaseSnapshot({
      runs: [{ ...base.runs[0]!, headSha: 'b'.repeat(40) }],
    });
    const wrongRepo = makeBaseSnapshot({
      attempts: [{ ...base.attempts[0]!, repositoryId: 999 }],
    });
    const wrongInstall = makeBaseSnapshot({
      suites: [{ ...base.suites[0]!, installationId: 999 }],
    });

    for (const bad of [staleHead, wrongRepo, wrongInstall]) {
      const before = JSON.stringify(bad);
      expect(() => evaluateTestPilotPropertyFailures(bad)).toThrow(TypeError);
      expect(JSON.stringify(bad)).toBe(before);
    }

    expect(() =>
      evaluateTestPilotPropertyFailures({ ...base, complete: false } as never),
    ).toThrow();
  });

  it('rejects examples, seeds and exception text and omits them from output', () => {
    const base = makeBaseSnapshot();
    const forbiddenFields = [
      { examples: ['secret-example'] },
      { example: 'secret-example' },
      { counterexample: { value: 42 } },
      { seed: 12345 },
      { exception: 'AssertionError: leaked stack' },
      { errorMessage: 'secret failure detail' },
    ];

    for (const extra of forbiddenFields) {
      const input = makeBaseSnapshot({
        attempts: [{ ...base.attempts[0]!, ...extra } as never],
      });
      expect(() => evaluateTestPilotPropertyFailures(input)).toThrow();
    }

    const serialized = JSON.stringify(evaluateTestPilotPropertyFailures(base));
    for (const key of ['example', 'examples', 'counterexample', 'seed', 'exception', 'error']) {
      expect(serialized).not.toContain(`"${key}"`);
    }
  });

  it('reports empty CI evidence plainly on both card and summary', () => {
    const result = evaluateTestPilotPropertyFailures(makeBaseSnapshot({ attempts: [] }));
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.findings[0]?.card).toBe('No CI evidence is available for this head.');
    expect(result.summary).toBe('No CI evidence is available for this head.');
    expect(result.properties).toEqual([]);
  });

  it('handles bounded fixture limits and preserves opaque whitespace-sensitive IDs', () => {
    const padded = ' suite-1 ';
    const result = evaluateTestPilotPropertyFailures({
      scope,
      complete: true,
      findings: [{ id: ' finding-1 ', evidenceLevel: 'static_tool' }],
      suites: [{ ...scope, suiteId: padded, tool: 'fast-check' }],
      runs: [
        {
          ...scope,
          runId: ' run-1 ',
          suiteId: padded,
          tool: 'fast-check',
          sequence: 1,
          attested: true,
        },
      ],
      cases: [
        {
          ...scope,
          caseId: ' case-1 ',
          suiteId: padded,
          tool: 'fast-check',
          propertyName: 'prop_alpha',
        },
      ],
      attempts: [
        {
          ...scope,
          tool: 'fast-check',
          tier: 2,
          suiteId: padded,
          runId: ' run-1 ',
          caseId: ' case-1 ',
          propertyName: 'prop_alpha',
          attempt: 1,
          status: 'failed_confirmed',
          counterexampleConfirmed: true,
          attested: true,
          matchedFindingId: ' finding-1 ',
        },
      ],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(result.properties[0]?.suiteId).toBe(padded);
  });
});

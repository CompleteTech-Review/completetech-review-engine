import { describe, expect, it } from 'vitest';
import { inspectHelmJobPolicyExitCodes } from '../src/helm-job-policy-exit-codes.js';

const chart = { name: 'shop', version: '1.0.0' };
const renderRevision = 'render-1';
const path = 'templates/jobs.yaml';
const job = (documentIndex: number, rules: unknown) => ({
  apiVersion: 'batch/v1',
  kind: 'Job',
  namespace: 'shop',
  name: `import-${documentIndex}`,
  documentIndex,
  podFailurePolicy: { rules },
});
const render = (rules: unknown) => ({
  chart,
  renderRevision,
  validation: { chart, renderRevision, report: [] },
  completeness: 'complete' as const,
  templates: [{ path, documents: [job(0, rules)] }],
});
const rule = (action: string, values: unknown, containerName = 'worker') => ({
  action,
  onExitCodes: { operator: 'In', containerName, values },
});
const inspect = (...rules: unknown[]) => inspectHelmJobPolicyExitCodes(render(rules));

describe('Helm Job podFailurePolicy exit codes', () => {
  it('attributes the union to the first covering rules and distinguishes partial overlap', () => {
    const result = inspect(
      rule('Ignore', [42, 11, 42]),
      rule('Count', [42, 7, 7]),
      rule('FailIndex', [7]),
      rule('FailJob', [7, 42, 11, 7]),
    );
    expect(result.ruleAssessments.map((item) => item.status)).toEqual([
      'no-overlap',
      'partial-overlap',
      'shadowed',
      'shadowed',
    ]);
    expect(result.ruleAssessments[1]).toMatchObject({
      coveredCodes: [42],
      uncoveredCodes: [7],
      coveringRuleIndexes: [0],
    });
    expect(result.findings).toEqual([result.ruleAssessments[2], result.ruleAssessments[3]]);
    expect(result.findings[0]).toMatchObject({ ruleIndex: 2, coveringRuleIndexes: [1] });
    expect(result.findings[1]).toEqual({
      templatePath: path,
      documentIndex: 0,
      job: 'import-0',
      namespace: 'shop',
      ruleIndex: 3,
      action: 'FailJob',
      containerName: 'worker',
      status: 'shadowed',
      coveredCodes: [7, 11, 42],
      uncoveredCodes: [],
      coveringRuleIndexes: [0, 1],
      evidenceLevel: 'static_tool',
    });
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
  });

  it('respects declaration order regardless of action and never uses later codes', () => {
    const broad = rule('FailJob', [10, 2]);
    const narrow = rule('Ignore', [2]);
    expect(inspect(broad, narrow).findings).toMatchObject([{ action: 'Ignore', ruleIndex: 1 }]);
    expect(inspect(narrow, broad).findings).toEqual([]);
    expect(inspect(broad, broad).findings).toMatchObject([{ action: 'FailJob', ruleIndex: 1 }]);
    expect(broad.onExitCodes.values).toEqual([10, 2]);
  });

  it('keeps container scopes separate and preserves positions across unknown predicates', () => {
    const condition = { action: 'Ignore', onPodConditions: [{ type: 'DisruptionTarget' }] };
    const unnamed = { action: 'Count', onExitCodes: { operator: 'In', values: [7] } };
    const result = inspect(
      rule('Count', [7], 'sidecar'),
      condition,
      unnamed,
      unnamed,
      {
        action: 'Ignore',
        onExitCodes: { operator: 'NotIn', containerName: 'worker', values: [1] },
      },
      { ...condition, ...rule('Count', [7]) },
      rule('FailJob', [7]),
      rule('Count', [7]),
      unnamed,
    );
    expect(result.ruleAssessments.map((item) => item.ruleIndex)).toEqual([0, 6, 7]);
    expect(result.findings).toMatchObject([{ ruleIndex: 7, coveringRuleIndexes: [6] }]);
    expect(result.diagnostics.map(({ ruleIndex, code }) => [ruleIndex, code])).toEqual([
      [1, 'unsupported-predicate'],
      [2, 'unknown-container'],
      [3, 'unknown-container'],
      [4, 'unsupported-operator'],
      [5, 'unsupported-predicate'],
      [8, 'unknown-container'],
    ]);
  });

  it('isolates malformed rules without taking partial evidence or copying raw fields', () => {
    const result = inspect(
      null,
      {},
      rule('Other', [7]),
      rule('Count', [7], ''),
      rule('Ignore', [7], 'bad name'),
      ...[[], '7', [7, 0], [7, 1.2], [7, '8'], [7, 2 ** 31], [7, null]].map((values) =>
        rule('Count', values),
      ),
      { ...rule('FailJob', [7]), raw: 'discard-me', evidenceLevel: 'runtime_verified' },
    );
    expect(result.diagnostics).toHaveLength(12);
    expect(result.diagnostics.every((item) => item.evidenceLevel === 'static_tool')).toBe(true);
    expect(result.ruleAssessments).toMatchObject([{ ruleIndex: 12, status: 'no-overlap' }]);
    expect(result.findings).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/discard-me|runtime_verified|bad name/);
  });

  it('isolates Jobs, orders sources deterministically and ignores other kinds and API versions', () => {
    const rules = [rule('Ignore', [1]), rule('FailJob', [1])];
    const documents = [
      job(10, rules),
      job(2, rules),
      job(1, [rules[0]]),
      { ...job(3, rules), kind: 'CronJob' },
      { ...job(4, rules), apiVersion: 'other/v1' },
      job(5, []),
      job(6, null),
    ];
    const templates = [
      { path, documents },
      { path: 'a.yaml', documents: [job(0, [rules[0]])] },
    ];
    const result = inspectHelmJobPolicyExitCodes({ ...render([]), templates });
    expect(result.ruleAssessments.map((item) => item.documentIndex)).toEqual([0, 1, 2, 2, 10, 10]);
    expect(result.findings.map((item) => item.documentIndex)).toEqual([2, 10]);
    expect(result.diagnostics).toMatchObject([
      { documentIndex: 5, code: 'invalid-policy' },
      { documentIndex: 6, code: 'invalid-policy' },
    ]);
    expect(
      inspectHelmJobPolicyExitCodes({
        ...render([]),
        templates: [templates[1]!, { path, documents: documents.toReversed() }],
      }),
    ).toEqual(result);
  });

  it.each(['failed', 'incomplete'] as const)(
    'withholds evidence for a %s render',
    (completeness) => {
      expect(
        inspectHelmJobPolicyExitCodes({
          ...render([rule('Count', [7]), rule('Ignore', [7])]),
          completeness,
        }),
      ).toMatchObject({
        status: 'inconclusive',
        completeness,
        findings: [],
        ruleAssessments: [],
        diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
        evidenceCeiling: 'static_tool',
      });
    },
  );

  it('skips absent policies and accepts the rule and value limits inclusively', () => {
    const values = Array.from({ length: 255 }, (_, i) => 255 - i);
    const rules = Array.from({ length: 20 }, () => rule('Count', values));
    const result = inspectHelmJobPolicyExitCodes({
      ...render([]),
      templates: [
        {
          path,
          documents: [
            { apiVersion: 'batch/v1', kind: 'Job', name: 'plain', documentIndex: 0 },
            job(1, rules),
          ],
        },
      ],
    });
    expect(result).toMatchObject({ chart, renderRevision, status: 'complete', diagnostics: [] });
    expect(result.findings).toHaveLength(19);
    expect(result.findings.at(-1)).toMatchObject({
      ruleIndex: 19,
      coveredCodes: values.toReversed(),
      coveringRuleIndexes: [0],
    });
  });

  it('rejects ambiguous sources, mismatched renders and excessive inputs', () => {
    const input = render([]);
    for (const invalid of [
      { ...input, templates: [{ path: '../jobs.yaml', documents: [] }] },
      { ...input, templates: [{ path, documents: [job(0, []), job(0, [])] }] },
      { ...input, validation: { ...input.validation, renderRevision: 'other' } },
      render(Array(21).fill(rule('Count', [1]))),
      render([rule('Count', Array(256).fill(1))]),
      {
        ...input,
        templates: [
          {
            path,
            documents: Array.from({ length: 501 }, (_, i) =>
              job(i, Array(20).fill(rule('Count', [1]))),
            ),
          },
        ],
      },
    ]) {
      expect(() => inspectHelmJobPolicyExitCodes(invalid)).toThrow('invalid normalized input');
    }
  });
});

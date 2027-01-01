import { describe, expect, it } from 'vitest';
import {
  GHERKIN_STEP_ARGUMENT_LOSS_LIMITS,
  GHERKIN_STEP_ARGUMENT_LOSS_VERSION,
  detectGherkinStepArgumentLoss,
  type GherkinStepArgument,
  type GherkinStepArgumentRecord,
  type GherkinStepArgumentRevisionInput,
} from '../src/gherkin-step-argument-loss.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
} from '../src/requirement-trace-links.js';

const ref = (identifier = 'acme/review#42'): RequirementTraceReference => ({
  kind: 'issue',
  identifier,
});

const target = (
  identifier = 'acme/review#42',
  source?: string,
): AuthorizedRequirementTraceTarget => ({
  kind: 'issue',
  identifier,
  ...(source === undefined ? {} : { source }),
});

const makeStep = (
  overrides: Partial<GherkinStepArgumentRecord> & {
    id: string;
    argument: GherkinStepArgument;
  },
): GherkinStepArgumentRecord => ({
  scenarioId: 'sc-1',
  path: 'features/billing.feature',
  line: 10,
  scenarioName: 'Charges are calculated',
  scenarioLine: 8,
  stepText: 'the invoice includes the expected items',
  references: [ref()],
  ...overrides,
});

const makeRevision = (
  steps: readonly GherkinStepArgumentRecord[],
  overrides: Partial<Omit<GherkinStepArgumentRevisionInput, 'steps'>> = {},
): GherkinStepArgumentRevisionInput => ({
  steps,
  authorizedTargets: [target()],
  inventoryComplete: true,
  ...overrides,
});

describe('detectGherkinStepArgumentLoss', () => {
  it('detects removal of a data table and a doc string with unchanged step text', () => {
    const result = detectGherkinStepArgumentLoss({
      previous: makeRevision([
        makeStep({
          id: 'step-table',
          line: 10,
          argument: {
            kind: 'data_table',
            line: 11,
            endLine: 13,
            rowCount: 3,
            dataRowCount: 2,
            columnCount: 2,
          },
        }),
        makeStep({
          id: 'step-doc',
          line: 15,
          stepText: 'the webhook payload is sent',
          argument: { kind: 'doc_string', line: 16, endLine: 19, lineCount: 2 },
        }),
      ]),
      head: makeRevision([
        makeStep({
          id: 'step-table',
          line: 10,
          argument: { kind: 'none' },
        }),
        makeStep({
          id: 'step-doc',
          line: 15,
          stepText: 'the webhook payload is sent',
          argument: { kind: 'none' },
        }),
      ]),
    });

    expect(result.version).toBe(GHERKIN_STEP_ARGUMENT_LOSS_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.representsTestExecution).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.assessedStepIds).toEqual(['step-doc', 'step-table']);
    expect(result.counts).toEqual({
      assessed: 2,
      totalFindings: 2,
      argumentRemoved: 2,
      argumentKindSwitched: 0,
      dataTableEmptied: 0,
      totalUnassessed: 0,
    });
    expect(result.findings).toEqual([
      {
        stepId: 'step-table',
        lossKind: 'argument_removed',
        previousLocation: {
          id: 'step-table',
          path: 'features/billing.feature',
          line: 10,
          scenarioId: 'sc-1',
          scenarioName: 'Charges are calculated',
          scenarioLine: 8,
        },
        headLocation: {
          id: 'step-table',
          path: 'features/billing.feature',
          line: 10,
          scenarioId: 'sc-1',
          scenarioName: 'Charges are calculated',
          scenarioLine: 8,
        },
        previousArgument: {
          kind: 'data_table',
          line: 11,
          endLine: 13,
          rowCount: 3,
          dataRowCount: 2,
          columnCount: 2,
        },
        headArgument: { kind: 'none' },
        affectedRequirements: [{ kind: 'issue', identifier: 'acme/review#42' }],
        evidenceLevel: 'model_inferred',
        representsTestExecution: false,
      },
      {
        stepId: 'step-doc',
        lossKind: 'argument_removed',
        previousLocation: {
          id: 'step-doc',
          path: 'features/billing.feature',
          line: 15,
          scenarioId: 'sc-1',
          scenarioName: 'Charges are calculated',
          scenarioLine: 8,
        },
        headLocation: {
          id: 'step-doc',
          path: 'features/billing.feature',
          line: 15,
          scenarioId: 'sc-1',
          scenarioName: 'Charges are calculated',
          scenarioLine: 8,
        },
        previousArgument: { kind: 'doc_string', line: 16, endLine: 19, lineCount: 2 },
        headArgument: { kind: 'none' },
        affectedRequirements: [{ kind: 'issue', identifier: 'acme/review#42' }],
        evidenceLevel: 'model_inferred',
        representsTestExecution: false,
      },
    ]);
  });

  it('distinguishes switching argument kind in both directions', () => {
    const result = detectGherkinStepArgumentLoss({
      previous: makeRevision([
        makeStep({
          id: 'step-a',
          line: 10,
          argument: { kind: 'data_table', line: 11, rowCount: 2, dataRowCount: 1 },
        }),
        makeStep({
          id: 'step-b',
          line: 15,
          argument: { kind: 'doc_string', line: 16, endLine: 18, lineCount: 1 },
        }),
      ]),
      head: makeRevision([
        makeStep({
          id: 'step-a',
          line: 10,
          argument: { kind: 'doc_string', line: 11, endLine: 13, lineCount: 1 },
        }),
        makeStep({
          id: 'step-b',
          line: 15,
          argument: { kind: 'data_table', line: 16, rowCount: 2, dataRowCount: 1 },
        }),
      ]),
    });

    expect(result.counts).toEqual({
      assessed: 2,
      totalFindings: 2,
      argumentRemoved: 0,
      argumentKindSwitched: 2,
      dataTableEmptied: 0,
      totalUnassessed: 0,
    });
    expect(result.findings.map((finding) => [finding.stepId, finding.lossKind])).toEqual([
      ['step-a', 'argument_kind_switched'],
      ['step-b', 'argument_kind_switched'],
    ]);
  });

  it('distinguishes header-only tables losing all data rows from retained header-only and removed tables', () => {
    const result = detectGherkinStepArgumentLoss({
      previous: makeRevision([
        makeStep({
          id: 'emptied',
          line: 10,
          argument: { kind: 'data_table', line: 11, endLine: 13, rowCount: 3, dataRowCount: 2 },
        }),
        makeStep({
          id: 'already-header-only',
          line: 16,
          argument: { kind: 'data_table', line: 17, endLine: 17, rowCount: 1, dataRowCount: 0 },
        }),
        makeStep({
          id: 'header-only-removed',
          line: 20,
          argument: { kind: 'data_table', line: 21, endLine: 21, rowCount: 1, dataRowCount: 0 },
        }),
      ]),
      head: makeRevision([
        makeStep({
          id: 'emptied',
          line: 10,
          argument: { kind: 'data_table', line: 11, endLine: 11, rowCount: 1, dataRowCount: 0 },
        }),
        makeStep({
          id: 'already-header-only',
          line: 16,
          argument: { kind: 'data_table', line: 17, endLine: 17, rowCount: 1, dataRowCount: 0 },
        }),
        makeStep({
          id: 'header-only-removed',
          line: 20,
          argument: { kind: 'none' },
        }),
      ]),
    });

    expect(result.counts).toEqual({
      assessed: 3,
      totalFindings: 2,
      argumentRemoved: 1,
      argumentKindSwitched: 0,
      dataTableEmptied: 1,
      totalUnassessed: 0,
    });
    expect(result.findings.map((finding) => [finding.stepId, finding.lossKind])).toEqual([
      ['emptied', 'data_table_emptied'],
      ['header-only-removed', 'argument_removed'],
    ]);
  });

  it('tracks identical steps in separate rules independently', () => {
    const sharedText = 'the rule applies a discount';
    const result = detectGherkinStepArgumentLoss({
      previous: makeRevision([
        makeStep({
          id: 'rule-a-step',
          scenarioId: 'sc-rule-a',
          ruleId: 'rule-a',
          scenarioName: 'Discount applies',
          scenarioLine: 8,
          line: 10,
          stepText: sharedText,
          argument: { kind: 'data_table', line: 11, rowCount: 2, dataRowCount: 1 },
        }),
        makeStep({
          id: 'rule-b-step',
          scenarioId: 'sc-rule-b',
          ruleId: 'rule-b',
          scenarioName: 'Discount applies',
          scenarioLine: 20,
          line: 22,
          stepText: sharedText,
          argument: { kind: 'data_table', line: 23, rowCount: 2, dataRowCount: 1 },
        }),
      ]),
      head: makeRevision([
        makeStep({
          id: 'rule-a-step',
          scenarioId: 'sc-rule-a',
          ruleId: 'rule-a',
          scenarioName: 'Discount applies',
          scenarioLine: 8,
          line: 10,
          stepText: sharedText,
          argument: { kind: 'none' },
        }),
        makeStep({
          id: 'rule-b-step',
          scenarioId: 'sc-rule-b',
          ruleId: 'rule-b',
          scenarioName: 'Discount applies',
          scenarioLine: 20,
          line: 22,
          stepText: sharedText,
          argument: { kind: 'data_table', line: 23, rowCount: 2, dataRowCount: 1 },
        }),
      ]),
    });

    expect(result.assessedStepIds).toEqual(['rule-a-step', 'rule-b-step']);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.stepId).toBe('rule-a-step');
    expect(result.findings[0]?.headLocation.ruleId).toBe('rule-a');
  });

  it('preserves identity across moved lines without false positives when arguments remain', () => {
    const result = detectGherkinStepArgumentLoss({
      previous: makeRevision([
        makeStep({
          id: 'moved-retained',
          scenarioLine: 8,
          line: 10,
          argument: { kind: 'doc_string', line: 11, endLine: 14, lineCount: 2 },
        }),
        makeStep({
          id: 'moved-lost',
          scenarioLine: 20,
          line: 22,
          argument: { kind: 'data_table', line: 23, endLine: 25, rowCount: 3, dataRowCount: 2 },
        }),
      ]),
      head: makeRevision([
        makeStep({
          id: 'moved-retained',
          scenarioLine: 18,
          line: 20,
          argument: { kind: 'doc_string', line: 21, endLine: 24, lineCount: 2 },
        }),
        makeStep({
          id: 'moved-lost',
          scenarioLine: 30,
          line: 32,
          argument: { kind: 'none' },
        }),
      ]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.previousLocation.line).toBe(22);
    expect(result.findings[0]?.headLocation.line).toBe(32);
    expect(result.findings[0]?.previousArgument).toEqual({
      kind: 'data_table',
      line: 23,
      endLine: 25,
      rowCount: 3,
      dataRowCount: 2,
    });
  });

  it('pairs repeated step text strictly by stable identity', () => {
    const repeatedText = 'a notification is queued';
    const result = detectGherkinStepArgumentLoss({
      previous: makeRevision([
        makeStep({
          id: 'step-1',
          line: 10,
          stepText: repeatedText,
          argument: { kind: 'doc_string', line: 11, endLine: 13, lineCount: 1 },
        }),
        makeStep({
          id: 'step-2',
          line: 15,
          stepText: repeatedText,
          argument: { kind: 'none' },
        }),
      ]),
      head: makeRevision([
        makeStep({
          id: 'step-1',
          line: 10,
          stepText: repeatedText,
          argument: { kind: 'doc_string', line: 11, endLine: 13, lineCount: 1 },
        }),
        makeStep({
          id: 'step-2',
          line: 15,
          stepText: repeatedText,
          argument: { kind: 'doc_string', line: 16, endLine: 18, lineCount: 1 },
        }),
      ]),
    });

    expect(result.assessedStepIds).toEqual(['step-1', 'step-2']);
    expect(result.findings).toEqual([]);
  });

  it('leaves steps with incomplete argument extraction unassessed', () => {
    const stepLevel = detectGherkinStepArgumentLoss({
      previous: makeRevision([
        makeStep({
          id: 's1',
          argument: { kind: 'data_table', line: 11, rowCount: 2, dataRowCount: 1 },
        }),
      ]),
      head: makeRevision([
        makeStep({
          id: 's1',
          extractionComplete: false,
          argument: { kind: 'none' },
        }),
      ]),
    });

    expect(stepLevel.assessedStepIds).toEqual([]);
    expect(stepLevel.findings).toEqual([]);
    expect(stepLevel.unassessed.map((entry) => [entry.stage, entry.stepId, entry.reason])).toEqual([
      ['head', 's1', 'incomplete_extraction'],
    ]);

    const revisionLevel = detectGherkinStepArgumentLoss({
      previous: makeRevision(
        [
          makeStep({
            id: 's1',
            argument: { kind: 'doc_string', line: 11, endLine: 13, lineCount: 1 },
          }),
        ],
        { extractionComplete: false },
      ),
      head: makeRevision([
        makeStep({
          id: 's1',
          argument: { kind: 'none' },
        }),
      ]),
    });

    expect(revisionLevel.findings).toEqual([]);
    expect(
      revisionLevel.unassessed.map((entry) => [entry.stage, entry.stepId, entry.reason]),
    ).toEqual([['previous', 's1', 'incomplete_extraction']]);
  });

  it('ignores unrelated authorized targets and rejects unstable requirement scope', () => {
    const unrelatedOk = detectGherkinStepArgumentLoss({
      previous: makeRevision(
        [
          makeStep({
            id: 's1',
            references: [ref('acme/review#42')],
            argument: { kind: 'data_table', line: 11, rowCount: 2, dataRowCount: 1 },
          }),
        ],
        {
          authorizedTargets: [target('acme/review#42', 'github'), target('acme/other#99', 'jira')],
        },
      ),
      head: makeRevision(
        [
          makeStep({
            id: 's1',
            references: [ref('acme/review#42')],
            argument: { kind: 'none' },
          }),
        ],
        {
          authorizedTargets: [
            target('acme/review#42', 'github'),
            target('acme/unrelated#100', 'linear'),
          ],
        },
      ),
    });

    expect(unrelatedOk.findings).toHaveLength(1);
    expect(unrelatedOk.findings[0]?.affectedRequirements).toEqual([
      { kind: 'issue', identifier: 'acme/review#42', source: 'github' },
    ]);

    const scopeChanged = detectGherkinStepArgumentLoss({
      previous: makeRevision(
        [
          makeStep({
            id: 's1',
            references: [ref('acme/review#42')],
            argument: { kind: 'data_table', line: 11, rowCount: 2, dataRowCount: 1 },
          }),
        ],
        { authorizedTargets: [target('acme/review#42', 'github')] },
      ),
      head: makeRevision(
        [
          makeStep({
            id: 's1',
            references: [ref('acme/review#42')],
            argument: { kind: 'none' },
          }),
        ],
        { authorizedTargets: [target('acme/review#42', 'project')] },
      ),
    });

    expect(scopeChanged.findings).toEqual([]);
    expect(scopeChanged.unassessed.map((entry) => entry.reason)).toEqual([
      'unstable_requirement_scope',
    ]);

    const unauthorizedOnly = detectGherkinStepArgumentLoss({
      previous: makeRevision(
        [
          makeStep({
            id: 's1',
            references: [ref('acme/unlisted#7')],
            argument: { kind: 'data_table', line: 11, rowCount: 2, dataRowCount: 1 },
          }),
        ],
        { authorizedTargets: [target('acme/other#99')] },
      ),
      head: makeRevision(
        [
          makeStep({
            id: 's1',
            references: [ref('acme/unlisted#7')],
            argument: { kind: 'none' },
          }),
        ],
        { authorizedTargets: [target('acme/other#99')] },
      ),
    });

    expect(unauthorizedOnly.findings).toEqual([]);
  });

  it('never leaks table contents, document text, or step text into output', () => {
    const secretTableValue = 'SENSITIVE_TABLE_CELL_VALUE_123';
    const secretDocText = 'SENSITIVE_DOC_STRING_BODY_456';
    const stepText = 'the secret payload is validated';

    const previousStep = {
      ...makeStep({
        id: 's1',
        stepText,
        argument: { kind: 'data_table', line: 11, endLine: 13, rowCount: 2, dataRowCount: 1 },
      }),
      argument: {
        kind: 'data_table' as const,
        line: 11,
        endLine: 13,
        rowCount: 2,
        dataRowCount: 1,
        rows: [[secretTableValue]],
      },
    };
    const headStep = {
      ...makeStep({
        id: 's1',
        stepText,
        argument: { kind: 'doc_string', line: 11, endLine: 13, lineCount: 1 },
      }),
      argument: {
        kind: 'doc_string' as const,
        line: 11,
        endLine: 13,
        lineCount: 1,
        content: secretDocText,
      },
    };

    const result = detectGherkinStepArgumentLoss({
      previous: makeRevision([previousStep]),
      head: makeRevision([headStep]),
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretTableValue);
    expect(serialized).not.toContain(secretDocText);
    expect(serialized).not.toContain(stepText);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.lossKind).toBe('argument_kind_switched');
  });

  it('leaves ambiguous identities, duplicate locations, ambiguous links, incomplete inventories, and changed text unassessed', () => {
    const result = detectGherkinStepArgumentLoss({
      previous: makeRevision(
        [
          makeStep({
            id: 'dup-id',
            line: 10,
            argument: { kind: 'data_table', line: 11, rowCount: 2, dataRowCount: 1 },
          }),
          makeStep({
            id: 'dup-id',
            line: 15,
            argument: { kind: 'data_table', line: 16, rowCount: 2, dataRowCount: 1 },
          }),
          makeStep({
            id: 'loc-a',
            line: 20,
            argument: { kind: 'data_table', line: 21, rowCount: 2, dataRowCount: 1 },
          }),
          makeStep({
            id: 'loc-b',
            line: 20,
            argument: { kind: 'data_table', line: 21, rowCount: 2, dataRowCount: 1 },
          }),
          makeStep({
            id: 'ambig-link',
            line: 30,
            references: [ref('acme/conflict#1')],
            argument: { kind: 'data_table', line: 31, rowCount: 2, dataRowCount: 1 },
          }),
          makeStep({
            id: 'text-changed',
            line: 40,
            stepText: 'original wording',
            argument: { kind: 'data_table', line: 41, rowCount: 2, dataRowCount: 1 },
          }),
        ],
        {
          authorizedTargets: [
            target('acme/review#42'),
            target('acme/conflict#1', 'github'),
            target('acme/conflict#1', 'jira'),
          ],
        },
      ),
      head: makeRevision(
        [
          makeStep({ id: 'dup-id', line: 10, argument: { kind: 'none' } }),
          makeStep({ id: 'loc-a', line: 20, argument: { kind: 'none' } }),
          makeStep({ id: 'loc-b', line: 25, argument: { kind: 'none' } }),
          makeStep({
            id: 'ambig-link',
            line: 30,
            references: [ref('acme/conflict#1')],
            argument: { kind: 'none' },
          }),
          makeStep({
            id: 'text-changed',
            line: 40,
            stepText: 'updated wording',
            argument: { kind: 'none' },
          }),
        ],
        {
          authorizedTargets: [
            target('acme/review#42'),
            target('acme/conflict#1', 'github'),
            target('acme/conflict#1', 'jira'),
          ],
        },
      ),
    });

    expect(result.findings).toEqual([]);
    const reasons = new Set(result.unassessed.map((entry) => entry.reason));
    expect(reasons).toEqual(
      new Set([
        'ambiguous_step_identity',
        'ambiguous_step_location',
        'ambiguous_link',
        'step_text_changed',
      ]),
    );

    const incompleteInventory = detectGherkinStepArgumentLoss({
      previous: makeRevision(
        [
          makeStep({
            id: 's1',
            argument: { kind: 'data_table', line: 11, rowCount: 2, dataRowCount: 1 },
          }),
        ],
        { inventoryComplete: false },
      ),
      head: makeRevision([
        makeStep({
          id: 's1',
          argument: { kind: 'none' },
        }),
      ]),
    });

    expect(incompleteInventory.findings).toEqual([]);
    expect(incompleteInventory.unassessed.map((entry) => entry.reason)).toEqual([
      'incomplete_inventory',
    ]);
  });

  it('produces deterministic output regardless of input order and enforces bounds', () => {
    const s1Prev = makeStep({
      id: 's1',
      line: 10,
      argument: { kind: 'data_table', line: 11, rowCount: 2, dataRowCount: 1 },
    });
    const s2Prev = makeStep({
      id: 's2',
      line: 20,
      argument: { kind: 'doc_string', line: 21, endLine: 23, lineCount: 1 },
    });
    const s1Head = makeStep({ id: 's1', line: 10, argument: { kind: 'none' } });
    const s2Head = makeStep({ id: 's2', line: 20, argument: { kind: 'none' } });

    const first = detectGherkinStepArgumentLoss({
      previous: makeRevision([s1Prev, s2Prev]),
      head: makeRevision([s1Head, s2Head]),
    });
    const second = detectGherkinStepArgumentLoss({
      previous: makeRevision([s2Prev, s1Prev]),
      head: makeRevision([s2Head, s1Head]),
    });

    expect(second).toEqual(first);

    const tooManySteps = Array.from(
      { length: GHERKIN_STEP_ARGUMENT_LOSS_LIMITS.maxSteps + 1 },
      (_, i) => makeStep({ id: `s-${i}`, line: i + 1, argument: { kind: 'none' } }),
    );
    expect(() =>
      detectGherkinStepArgumentLoss({
        previous: makeRevision(tooManySteps),
        head: makeRevision([]),
      }),
    ).toThrow('Invalid gherkin step argument loss input');

    expect(() =>
      detectGherkinStepArgumentLoss({
        previous: makeRevision([
          makeStep({
            id: 'bad-table',
            argument: { kind: 'data_table', line: 11, rowCount: 1, dataRowCount: 2 },
          }),
        ]),
        head: makeRevision([]),
      }),
    ).toThrow('Invalid gherkin step argument loss input');
  });
});

import { z } from 'zod';
import { bindApiContractCases } from './api-contract-case-binding.js';

const Id = z.string().min(1).max(200).regex(/\S/u);
const Tool = z.enum(['schemathesis', 'pact', 'newman']);
const Outcome = z.enum(['failed', 'passed', 'skipped']);
const Level = z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']);
const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});

const Input = z.strictObject({
  scope: Scope,
  complete: z.literal(true),
  inventory: z.strictObject({
    scope: Scope,
    findings: z.array(z.strictObject({ id: Id, evidenceLevel: Level })).max(1000),
  }),
  reports: z
    .array(
      z.strictObject({
        scope: Scope,
        id: Id,
        tool: Tool,
        cases: z.array(z.strictObject({ id: Id, outcome: Outcome })).max(2000),
      }),
    )
    .max(200),
  selections: z
    .array(
      z.strictObject({
        scope: Scope,
        logicalCaseId: Id,
        tool: Tool,
        reportId: Id,
        caseId: Id,
      }),
    )
    .max(2000),
  associations: z
    .array(
      z.strictObject({
        scope: Scope,
        tool: Tool,
        reportId: Id,
        caseId: Id,
        findingId: Id,
      }),
    )
    .max(2000),
});

type ToolName = z.infer<typeof Tool>;
type OutcomeName = z.infer<typeof Outcome>;

function sameScope(a: z.infer<typeof Scope>, b: z.infer<typeof Scope>) {
  return (
    a.installationId === b.installationId &&
    a.repositoryId === b.repositoryId &&
    a.headSha === b.headSha
  );
}

/**
 * Resolve an explicit, caller-verified selection of API contract test cases across
 * initial and retry reports before delegating to {@link bindApiContractCases}.
 *
 * The caller must independently authenticate the scope, verify which report and case
 * represents each logical test's selected outcome, and authorize finding associations.
 * Execution order is never inferred from report or case IDs, and no CI artifacts are fetched.
 */
export function resolveSelectedApiContractReruns(input: z.input<typeof Input>) {
  const value = Input.parse(input);
  const totalCases = value.reports.reduce((total, report) => total + report.cases.length, 0);
  if (totalCases > 2000) throw new TypeError('Reports exceed 2000 total cases');

  if (!sameScope(value.scope, value.inventory.scope))
    throw new TypeError('Inventory scope mismatch');
  if (value.reports.some((report) => !sameScope(value.scope, report.scope)))
    throw new TypeError('Report scope mismatch');
  if (value.selections.some((selection) => !sameScope(value.scope, selection.scope)))
    throw new TypeError('Selection scope mismatch');
  if (value.associations.some((association) => !sameScope(value.scope, association.scope)))
    throw new TypeError('Association scope mismatch');

  const findingIds = new Set(value.inventory.findings.map((finding) => finding.id));
  if (findingIds.size !== value.inventory.findings.length)
    throw new TypeError('Duplicate finding ID');

  const reportsById = new Map<string, { tool: ToolName; cases: Map<string, OutcomeName> }>();
  for (const report of value.reports) {
    if (reportsById.has(report.id)) throw new TypeError('Duplicate report ID');
    const cases = new Map<string, OutcomeName>();
    for (const testCase of report.cases) {
      if (cases.has(testCase.id)) throw new TypeError('Duplicate report case identity');
      cases.set(testCase.id, testCase.outcome);
    }
    reportsById.set(report.id, { tool: report.tool, cases });
  }

  const logicalKeys = new Set<string>();
  const selectedByReport = new Map<
    string,
    { tool: ToolName; cases: Array<{ id: string; outcome: OutcomeName }> }
  >();
  const selectedTools = new Map<string, ToolName>();

  for (const selection of value.selections) {
    const logicalKey = JSON.stringify([selection.tool, selection.logicalCaseId]);
    if (logicalKeys.has(logicalKey)) throw new TypeError('Ambiguous logical case selection');
    logicalKeys.add(logicalKey);

    const caseKey = JSON.stringify([selection.reportId, selection.caseId]);
    if (selectedTools.has(caseKey)) throw new TypeError('Duplicate selected report case');

    const report = reportsById.get(selection.reportId);
    if (!report) throw new TypeError('Selection references unknown report');
    if (report.tool !== selection.tool) throw new TypeError('Selected report tool mismatch');

    const outcome = report.cases.get(selection.caseId);
    if (outcome === undefined) throw new TypeError('Selection references unknown report case');

    selectedTools.set(caseKey, report.tool);
    let bucket = selectedByReport.get(selection.reportId);
    if (!bucket) {
      bucket = { tool: report.tool, cases: [] };
      selectedByReport.set(selection.reportId, bucket);
    }
    bucket.cases.push({ id: selection.caseId, outcome });
  }

  const seenAssociations = new Set<string>();
  const resolvedAssociations: Array<{
    scope: z.infer<typeof Scope>;
    reportId: string;
    caseId: string;
    findingId: string;
  }> = [];

  for (const association of value.associations) {
    const caseKey = JSON.stringify([association.reportId, association.caseId]);
    const selectedTool = selectedTools.get(caseKey);
    if (selectedTool === undefined)
      throw new TypeError('Association must reference a selected report case');
    if (selectedTool !== association.tool) throw new TypeError('Association tool mismatch');
    if (!findingIds.has(association.findingId))
      throw new TypeError('Association references unknown finding');
    if (seenAssociations.has(caseKey))
      throw new TypeError('Duplicate or conflicting case association');
    seenAssociations.add(caseKey);
    resolvedAssociations.push({
      scope: association.scope,
      reportId: association.reportId,
      caseId: association.caseId,
      findingId: association.findingId,
    });
  }

  const resolvedReports = [...selectedByReport.entries()].map(([id, report]) => ({
    id,
    tool: report.tool,
    cases: report.cases,
  }));

  return bindApiContractCases({
    scope: value.scope,
    inventory: value.inventory,
    snapshot: {
      scope: value.scope,
      complete: true,
      reports: resolvedReports,
    },
    associations: resolvedAssociations,
  });
}

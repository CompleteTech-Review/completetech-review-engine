import { createShipReadySummary, type AgentDecision, type WorkflowStateDecision } from '@ctr/core';
import { boundCheckOutputText, CHECK_OUTPUT_TEXT_LIMIT } from './check-output-bounds.js';
import type { CheckRunOutput } from './check-run.js';
import { BoundedCheckOutputSchema } from './publication-schema.js';
import { explainShipReadyWithRequiredChecks } from './shipready-check-explanation.js';
import type { ShipReadyCheckBinding } from './shipready-check-snapshot.js';
import type { ShipReadyHeadRevalidationReaders } from './shipready-head-revalidation.js';

type Section = readonly [heading: string, content: string | readonly string[]];
const TRUNCATION_NOTICE = Array.from('\n… [truncated]');

// One extra code point is enough to detect overflow, even for a very long list.
function sectionPoints(content: Section[1]): string[] {
  const points: string[] = [];
  const lines = typeof content === 'string' ? [content] : content;
  for (const line of lines) {
    if (points.length) points.push('\n');
    if (typeof content !== 'string') points.push('-', ' ');
    for (const point of line) {
      points.push(point);
      if (points.length > CHECK_OUTPUT_TEXT_LIMIT) return points;
    }
  }
  return points;
}

function renderField(intro: string, sections: Section[]): string {
  const parts = sections
    .filter(([, content]) => content.length > 0)
    .map(([heading, content]) => ({
      heading: `### ${heading}\n\n`,
      points: sectionPoints(content),
      list: typeof content !== 'string',
    }));
  const fixed = [intro, ...parts.map((part) => part.heading)].filter(Boolean).join('\n\n');
  let remaining = CHECK_OUTPUT_TEXT_LIMIT - Array.from(fixed).length;

  // Satisfy small sections first, then share the remaining space among large
  // sections. Render in the original priority order, even when all lists overflow.
  const bySize = [...parts].sort((a, b) => a.points.length - b.points.length);
  for (const [index, { list, points }] of bySize.entries()) {
    const share = Math.floor(remaining / (bySize.length - index));
    if (points.length > share) {
      const end = share - TRUNCATION_NOTICE.length;
      // Keep list entries whole, including integration and ruleset provenance.
      points.length = list ? Math.max(0, points.lastIndexOf('\n', end)) : end;
      points.push(...TRUNCATION_NOTICE);
    }
    remaining -= points.length;
  }

  return boundCheckOutputText(
    [intro, ...parts.map((part) => part.heading + part.points.join(''))]
      .filter(Boolean)
      .join('\n\n'),
  );
}

/** Render trusted policy results for an already authorized binding. Only the
 * projections sanitize display fields. The publisher retains conclusion selection. */
export async function createShipReadyCheckOutput(
  input: Readonly<{ decision: AgentDecision; workflow: WorkflowStateDecision }>,
  binding: ShipReadyCheckBinding,
  readers: ShipReadyHeadRevalidationReaders,
): Promise<CheckRunOutput> {
  const { summary, requiredChecks } = await explainShipReadyWithRequiredChecks(
    createShipReadySummary(input),
    binding,
    readers,
  );
  const coverage = summary.coverage.map(
    ({ specialist, required, status }) =>
      `${status} ${required ? 'required' : 'optional'} specialist: ${specialist}`,
  );
  const passed = requiredChecks.checks
    .filter((check) => check.status === 'passed')
    .map((check) => {
      const integration =
        check.integrationId === null ? 'any integration' : `integration ${check.integrationId}`;
      return `passed required check: ${check.context} (${integration}, ruleset ${check.rulesetId}, ${check.rulesetSourceType} ${check.rulesetSource})`;
    });

  const decision = `**Workflow state: ${summary.state}** · Blocking: ${summary.blocking} · Requires human review: ${summary.requiresHuman}`;
  return BoundedCheckOutputSchema.parse({
    title: `ShipReady: ${summary.state}`,
    summary: renderField(`${decision}\n\n${requiredChecks.narrative}`, [
      ['Unresolved workflow blockers', summary.blockers],
      ['Missing or failed required checks', requiredChecks.missingOrFailed],
      ['Workflow explanation', summary.narrative],
    ]),
    text: renderField('', [
      ['Pending required checks', requiredChecks.pending],
      // With no inventory the summary already explains unavailable coverage.
      ['Uncertain required checks', requiredChecks.checks.length ? requiredChecks.uncertain : []],
      ['Incomplete work', summary.incomplete],
      ['Specialist coverage', coverage.length ? coverage : 'No specialist results supplied.'],
      ['Passed required checks', passed],
    ]),
  });
}

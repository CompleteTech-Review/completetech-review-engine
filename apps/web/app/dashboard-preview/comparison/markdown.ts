import { sanitizePublishedText } from '@ctr/core';
import type { Assessment, Finding } from './comparison';

const POLICY_DECISION_UNAVAILABLE = 'Policy decision unavailable';
const EVIDENCE_PRESENT = 'Present (destination omitted pending disclosure approval)';
const EVIDENCE_UNAVAILABLE = 'Unavailable';

function sanitizeCell(value: string): string {
  return sanitizePublishedText(value, { singleLine: true })
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .trim();
}

function sanitizeLabel(value: string, fallback: string): string {
  const sanitized = sanitizeCell(value);
  return sanitized === '' ? fallback : sanitized;
}

function formatPolicyDecision(decision: string | null): string {
  if (decision === null) return POLICY_DECISION_UNAVAILABLE;
  return sanitizeLabel(decision, POLICY_DECISION_UNAVAILABLE);
}

function formatFindingCell(assessment: Assessment, finding: Finding | undefined): string {
  if (!finding) {
    return assessment.status === 'Completed'
      ? 'Not reported'
      : 'Not yet reported; assessment is incomplete';
  }

  const vote = sanitizeLabel(finding.vote, 'Unavailable');
  const title = sanitizeLabel(finding.title, 'Untitled finding');
  const reason = sanitizeLabel(finding.reason, 'Not provided');
  const evidence = finding.evidence ? EVIDENCE_PRESENT : EVIDENCE_UNAVAILABLE;

  return `Vote: ${vote}; Title: ${title}; Reason: ${reason}; Evidence: ${evidence}`;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * Pure, deterministic Markdown renderer for the synthetic comparison preview.
 *
 * Uses the existing {@link Assessment} pair, aligns findings by identity,
 * separates model votes from policy decisions, sanitizes every displayed value
 * for review threads, and omits evidence destinations and raw evidence pending
 * owner disclosure approval.
 */
export function renderComparisonMarkdown(assessments: readonly [Assessment, Assessment]): string {
  const [first, second] = assessments;
  const firstName = sanitizeLabel(first.name, 'Assessment 1');
  const secondName = sanitizeLabel(second.name, 'Assessment 2');
  const firstStatus = sanitizeLabel(first.status, 'Unknown');
  const secondStatus = sanitizeLabel(second.status, 'Unknown');

  const ids = [...new Set([...first.findings, ...second.findings].map((item) => item.id))].sort(
    compareCodeUnits,
  );

  const lines: string[] = [
    '## Independent assessment comparison (synthetic preview)',
    '',
    'Synthetic preview data only. Offline Markdown output; not connected to GitHub and does not include evidence destinations or raw evidence pending owner disclosure approval.',
    '',
    '### Policy decisions',
    '',
    'Model votes are independent model assessments and are separate from policy decisions.',
    '',
    '| Assessment | Status | Policy decision |',
    '| --- | --- | --- |',
    `| ${firstName} | ${firstStatus} | ${formatPolicyDecision(first.policyDecision)} |`,
    `| ${secondName} | ${secondStatus} | ${formatPolicyDecision(second.policyDecision)} |`,
    '',
    '### Findings comparison',
    '',
    'Matches use the supplied finding identity. An incomplete assessment may report more findings. Evidence destinations and raw evidence are omitted pending owner disclosure approval.',
    '',
  ];

  if (ids.length === 0) {
    lines.push('No findings reported.');
    return lines.join('\n');
  }

  lines.push(
    `| Finding ID | Alignment | ${firstName} (model vote) | ${secondName} (model vote) |`,
    '| --- | --- | --- | --- |',
  );

  for (const id of ids) {
    const left = first.findings.find((item) => item.id === id);
    const right = second.findings.find((item) => item.id === id);
    const overlap = left !== undefined && right !== undefined;
    const alignment = overlap
      ? left.vote !== right.vote
        ? 'Overlap · Disagreement'
        : 'Overlap'
      : `Only in ${left !== undefined ? firstName : secondName}`;

    lines.push(
      `| ${sanitizeLabel(id, 'Unavailable')} | ${alignment} | ${formatFindingCell(first, left)} | ${formatFindingCell(second, right)} |`,
    );
  }

  return lines.join('\n');
}

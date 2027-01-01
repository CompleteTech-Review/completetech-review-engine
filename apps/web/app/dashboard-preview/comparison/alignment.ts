export type Finding = {
  id: string;
  title: string;
  vote: 'Agree' | 'Disagree' | 'Abstain';
  reason: string;
  evidence: { label: string; href: string } | null;
};

export type Assessment = {
  name: string;
  status: 'Completed' | 'Running';
  policyDecision: string | null;
  findings: Finding[];
};

type FindingPair = [Finding | undefined, Finding | undefined];

type Alignment =
  | { available: true; rows: ReadonlyMap<string, Readonly<FindingPair>> }
  | { available: false; message: string };

// Map insertion order gives the view its first-seen order. Each raw ID has one
// slot per assessment, so an overlap cannot mask a duplicate on either side.
export function alignFindings(assessments: readonly [Assessment, Assessment]): Alignment {
  const rows = new Map<string, FindingPair>();
  for (const side of [0, 1] as const) {
    for (const finding of assessments[side].findings) {
      const pair = rows.get(finding.id) ?? [undefined, undefined];
      if (pair[side] !== undefined) {
        return {
          available: false,
          message: 'Comparison unavailable. An assessment contains duplicate finding IDs.',
        };
      }
      pair[side] = finding;
      rows.set(finding.id, pair);
    }
  }
  return { available: true, rows };
}

export function alignmentLabel(
  [left, right]: Readonly<FindingPair>,
  firstName: string,
  secondName: string,
): string {
  if (!left) return `Only in ${secondName}`;
  if (!right) return `Only in ${firstName}`;
  return left.vote === right.vote ? 'Overlap' : 'Overlap · Disagreement';
}

export function missingFindingText(status: Assessment['status']): string {
  return status === 'Completed' ? 'Not reported' : 'Not yet reported; assessment is incomplete';
}

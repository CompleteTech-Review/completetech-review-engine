import type { Assessment, Finding } from './comparison';

export type AlignedFinding = {
  id: string;
  left: Finding[];
  right: Finding[];
  classification: 'overlap' | 'disagreement' | 'left-only' | 'right-only' | 'ambiguous';
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function findingOrderKey(finding: Finding): string {
  return JSON.stringify([
    finding.title,
    finding.vote,
    finding.reason,
    finding.evidence?.label ?? '',
    finding.evidence?.href ?? '',
  ]);
}

function validateAssessment(assessment: Assessment, index: number): Map<string, Finding[]> {
  if (!Array.isArray(assessment.findings)) {
    throw new TypeError(`Assessment ${index + 1} findings must be an array`);
  }

  const findingsById = new Map<string, Finding[]>();
  for (const finding of assessment.findings) {
    if (typeof finding.id !== 'string' || finding.id.length === 0) {
      throw new TypeError(`Assessment ${index + 1} contains a finding with an invalid identity`);
    }
    const matches = findingsById.get(finding.id) ?? [];
    matches.push(finding);
    findingsById.set(finding.id, matches);
  }

  for (const matches of findingsById.values()) {
    matches.sort((left, right) => compareCodeUnits(findingOrderKey(left), findingOrderKey(right)));
  }
  return findingsById;
}

/** Independently validates both assessments and deterministically groups every finding. */
export function alignAssessments(assessments: readonly [Assessment, Assessment]): AlignedFinding[] {
  const first = validateAssessment(assessments[0], 0);
  const second = validateAssessment(assessments[1], 1);
  const ids = [...new Set([...first.keys(), ...second.keys()])].sort(compareCodeUnits);

  return ids.map((id) => {
    const left = first.get(id) ?? [];
    const right = second.get(id) ?? [];
    let classification: AlignedFinding['classification'];
    if (left.length > 1 || right.length > 1) {
      classification = 'ambiguous';
    } else if (left.length === 1 && right.length === 1) {
      classification = left[0]!.vote === right[0]!.vote ? 'overlap' : 'disagreement';
    } else if (left.length === 1) {
      classification = 'left-only';
    } else {
      classification = 'right-only';
    }

    return { id, left, right, classification };
  });
}

export function alignmentLabel(row: AlignedFinding, firstName: string, secondName: string): string {
  switch (row.classification) {
    case 'ambiguous':
      return 'Ambiguous identity';
    case 'overlap':
      return 'Overlap';
    case 'disagreement':
      return 'Overlap · Disagreement';
    case 'left-only':
      return `Only in ${firstName}`;
    case 'right-only':
      return `Only in ${secondName}`;
  }
}

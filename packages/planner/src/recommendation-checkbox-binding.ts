import {
  applyRecommendationDecisions,
  digestRecommendationDraft,
  type RecommendationDraft,
  type RecommendationSelection,
} from './recommendation-decisions.js';

const MAX_CHECKLIST_BYTES = 65_536;
const MAX_RECOMMENDATIONS = 1_000;

export interface RecommendationChecklist {
  readonly version: string;
  readonly digest: string;
  readonly markdown: string;
}

export interface BoundRecommendationEdit {
  readonly selection: RecommendationSelection;
  readonly result: ReturnType<typeof applyRecommendationDecisions>;
}

function assertBounded(text: string): void {
  if (Buffer.byteLength(text, 'utf8') > MAX_CHECKLIST_BYTES) {
    throw new Error('recommendation checklist exceeds size limit');
  }
}

/** Render a deterministic, bounded Markdown checklist from a validated draft. */
export function renderRecommendationChecklist(draft: RecommendationDraft): RecommendationChecklist {
  const digest = digestRecommendationDraft(draft);
  const version = draft.version;
  const snapshot = applyRecommendationDecisions(draft, { version, digest, checkedIds: [] });
  if (draft.recommendations.length > MAX_RECOMMENDATIONS) {
    throw new Error('recommendation checklist exceeds item limit');
  }
  if (/[\r\n\u2028\u2029]/u.test(version)) {
    throw new Error('draft version must not contain line separators');
  }
  const lines = [
    `Recommendation checklist · version ${JSON.stringify(version)}`,
    `Draft digest: ${digest}`,
    '',
  ];
  for (const candidate of snapshot.requirements.slice(draft.requirements.length)) {
    if (!('recommendationId' in candidate) || !('recommendation' in candidate)) {
      throw new Error('invalid rendered recommendation identity');
    }
    const { recommendationId: id, recommendation } = candidate;
    if (!id || !('specialistId' in recommendation)) {
      throw new Error('invalid rendered recommendation identity');
    }
    const metadata = JSON.stringify({
      id,
      specialist: recommendation.specialistId,
      label: recommendation.label,
      ...(recommendation.source === undefined ? {} : { source: recommendation.source }),
    });
    lines.push(`- [ ] ${metadata}`);
    // Prefix every text line so multiline Markdown cannot impersonate a checklist row.
    for (const line of recommendation.text.split('\n')) lines.push(`  | ${line}`);
  }
  const markdown = lines.join('\n');
  assertBounded(markdown);
  return { version, digest, markdown };
}

/** Bind an edited checklist to its exact canonical rendering and current draft. */
export function bindRecommendationChecklistEdit(
  draft: RecommendationDraft,
  originalMarkdown: string,
  editedMarkdown: string,
): BoundRecommendationEdit {
  assertBounded(originalMarkdown);
  assertBounded(editedMarkdown);
  const checklist = renderRecommendationChecklist(draft);
  if (originalMarkdown !== checklist.markdown) {
    throw new Error('original checklist does not match current draft');
  }
  if (/[\r\u2028\u2029]/u.test(editedMarkdown)) {
    throw new Error('edited checklist has invalid line separators');
  }
  const originalLines = checklist.markdown.split('\n');
  const editedLines = editedMarkdown.split('\n');
  if (originalLines.length !== editedLines.length) {
    throw new Error('edited checklist changed outside checkbox markers');
  }
  const checkedIds: string[] = [];
  for (let index = 0; index < originalLines.length; index++) {
    const expected = originalLines[index]!;
    const actual = editedLines[index]!;
    const row = /^- \[ \] (.+)$/u.exec(expected);
    if (!row) {
      if (actual !== expected) throw new Error('edited checklist changed outside checkbox markers');
      continue;
    }
    const editedRow = /^- \[([ xX])\] (.+)$/u.exec(actual);
    if (!editedRow || editedRow[2] !== row[1]) {
      throw new Error('edited checklist changed outside checkbox markers');
    }
    if (editedRow[1] !== ' ') {
      const metadata: unknown = JSON.parse(row[1]!);
      if (
        !metadata ||
        typeof metadata !== 'object' ||
        !('id' in metadata) ||
        typeof metadata.id !== 'string'
      ) {
        throw new Error('invalid rendered recommendation identity');
      }
      checkedIds.push(metadata.id);
    }
  }
  const selection: RecommendationSelection = {
    version: checklist.version,
    digest: checklist.digest,
    checkedIds,
  };
  return { selection, result: applyRecommendationDecisions(draft, selection) };
}

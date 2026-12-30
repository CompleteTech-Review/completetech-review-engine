import {
  summarizeSpecialistEngagement,
  type SpecialistEngagementSummaryInput,
} from './specialist-engagement-summary.js';
import {
  compareSpecialistsFieldReadback,
  type SpecialistsFieldObservation,
} from './specialist-field-readback.js';
import type { ProjectInventory } from './project-additions.js';
import type { SpecialistsFieldInput } from './specialists-field-values.js';

export type EngagedSpecialistsItemAudit = Readonly<{
  globalContributorCount: number;
  items: readonly Readonly<{
    itemId: string;
    assignedSpecialistsWithoutContribution: readonly string[];
    fieldStatus: 'verified' | 'mismatch' | 'pending';
    missingOptionIds: readonly string[];
    unexpectedOptionIds: readonly string[];
  }>[];
  complete: boolean;
  verified: boolean;
}>;

/** Compare observed contributions with approved per-item assignments and field readback. */
export function auditEngagedSpecialistsByItem(
  assignments: SpecialistsFieldInput,
  engagement: SpecialistEngagementSummaryInput,
  inventory: ProjectInventory,
  observations: readonly SpecialistsFieldObservation[],
): EngagedSpecialistsItemAudit {
  const summary = summarizeSpecialistEngagement(engagement);
  const contributors = new Set(summary.specialistIds);
  const assignmentByItem = new Map(
    assignments.assignments.map(({ itemId, specialistIds }) => [itemId, specialistIds]),
  );
  const readback = compareSpecialistsFieldReadback(assignments, inventory, observations);
  const items = readback.items.map((item) => ({
    itemId: item.itemId,
    assignedSpecialistsWithoutContribution: (assignmentByItem.get(item.itemId) ?? [])
      .filter((specialistId) => !contributors.has(specialistId))
      .sort(),
    fieldStatus: item.status,
    missingOptionIds: item.missingOptionIds,
    unexpectedOptionIds: item.unexpectedOptionIds,
  }));
  return {
    globalContributorCount: summary.specialistCount,
    items,
    complete: readback.complete,
    verified:
      readback.verified &&
      items.every(
        ({ assignedSpecialistsWithoutContribution }) =>
          assignedSpecialistsWithoutContribution.length === 0,
      ),
  };
}

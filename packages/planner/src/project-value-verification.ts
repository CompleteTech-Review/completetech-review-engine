import {
  comparePlannerReleaseReadback,
  type PlannerReleaseReadback,
  type ReleaseFieldObservation,
} from './planner-release-readback.js';
import {
  compareSpecialistsFieldReadback,
  type SpecialistsFieldObservation,
  type SpecialistsFieldReadback,
} from './specialist-field-readback.js';
import type { ProjectInventory } from './project-additions.js';
import type { ReleaseFieldInput, ReleaseMilestoneObservation } from './release-field-values.js';
import type { SpecialistsFieldInput } from './specialists-field-values.js';

export type ProjectValueVerificationInput = Readonly<{
  releaseInput: ReleaseFieldInput;
  milestones: ReleaseMilestoneObservation;
  specialistsInput: SpecialistsFieldInput;
  inventory: ProjectInventory;
  releaseObservations: readonly ReleaseFieldObservation[];
  specialistsObservations: readonly SpecialistsFieldObservation[];
}>;

export type ProjectValueVerification = Readonly<{
  complete: boolean;
  verified: boolean;
  release: PlannerReleaseReadback;
  specialists: SpecialistsFieldReadback;
}>;

function sameItemScope(left: readonly string[], right: readonly string[]): boolean {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return (
    leftSet.size === left.length &&
    rightSet.size === right.length &&
    leftSet.size === rightSet.size &&
    [...leftSet].every((itemId) => rightSet.has(itemId))
  );
}

/** Verify approved Release and Specialists values against one complete Project inventory. */
export function compareProjectValueVerification(
  input: ProjectValueVerificationInput,
): ProjectValueVerification {
  if (
    !input ||
    input.releaseInput.projectId !== input.specialistsInput.projectId ||
    input.releaseInput.projectId !== input.inventory.projectId
  )
    throw new Error('Project scope mismatch');
  if (!sameItemScope(input.releaseInput.itemIds, input.specialistsInput.itemIds))
    throw new Error('item scope mismatch');

  const release = comparePlannerReleaseReadback(
    input.releaseInput,
    input.milestones,
    input.inventory,
    input.releaseObservations,
  );
  const specialists = compareSpecialistsFieldReadback(
    input.specialistsInput,
    input.inventory,
    input.specialistsObservations,
  );
  const complete = release.complete && specialists.complete;
  return {
    complete,
    verified: complete && release.mismatches.length === 0 && specialists.verified,
    release,
    specialists,
  };
}

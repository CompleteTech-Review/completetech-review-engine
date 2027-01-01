import type { AriaRangeLocation, AriaRangeValueObservation } from './aria-range-consistency.js';
import { ARIA_RULE_EVIDENCE_MAX_ITEMS } from './aria-rule-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';

export const ARIA_SLIDER_BOUND_ORDER_VERSION = '1.0.0';
const MAX_GROUP_SIZE = 32;

export interface AriaSliderThumb {
  readonly groupId: string;
  readonly thumbId: string;
  readonly location: AriaRangeLocation;
  readonly min: AriaRangeValueObservation;
  readonly max: AriaRangeValueObservation;
  readonly now: AriaRangeValueObservation;
}

export interface AriaSliderOrder {
  readonly groupId: string;
  /** Stable thumb IDs in ascending value order, shared by both snapshots. */
  readonly orderedThumbIds: readonly string[];
  readonly allowEqual: boolean;
}

export interface AriaSliderBoundOrderInput {
  readonly baseline: readonly AriaSliderThumb[];
  readonly current: readonly AriaSliderThumb[];
  readonly constraints: readonly AriaSliderOrder[];
}

interface Endpoint {
  readonly thumbId: string;
  readonly location: AriaRangeLocation;
  readonly value: number;
}

interface CrossingEndpoint extends Endpoint {
  readonly baselineValue: number;
  readonly baselineLocation: AriaRangeLocation;
}

export type AriaSliderBoundOrderDiagnostic = {
  readonly groupId: string;
  readonly allowEqual: boolean;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
} & (
  | {
      readonly code: 'newly_crossed';
      readonly earlier: CrossingEndpoint;
      readonly later: CrossingEndpoint;
    }
  | { readonly code: 'impossible_range'; readonly earlier: Endpoint; readonly later: Endpoint }
);

export interface AriaSliderBoundOrderResult {
  readonly validatorVersion: typeof ARIA_SLIDER_BOUND_ORDER_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly incompleteGroups: number;
  readonly diagnostics: readonly AriaSliderBoundOrderDiagnostic[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validId(id: string): boolean {
  return typeof id === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u.test(id);
}

function checkList(items: readonly unknown[], limit = ARIA_RULE_EVIDENCE_MAX_ITEMS): void {
  if (!Array.isArray(items) || items.length > limit) invalid();
  for (let i = 0; i < items.length; i++) {
    if (!Object.hasOwn(items, i)) invalid();
  }
}

function locationOf(location: AriaRangeLocation): AriaRangeLocation {
  if (!location || typeof location.path !== 'string' || location.path.length > 512) invalid();
  const { line, column } = location;
  if (
    !Number.isSafeInteger(line) ||
    line < 1 ||
    (column !== undefined && (!Number.isSafeInteger(column) || column < 1))
  )
    invalid();
  try {
    const path = repositoryRelativePath(location.path, 'invalid_input');
    return column === undefined ? { path, line } : { path, line, column };
  } catch {
    invalid();
  }
}

function numeric(observation: AriaRangeValueObservation): number | undefined {
  switch (observation?.kind) {
    case 'number':
      if (!Number.isFinite(observation.value)) invalid();
      return observation.value === 0 ? 0 : observation.value;
    case 'missing':
    case 'dynamic':
    case 'unsupported':
      return undefined;
    default:
      invalid();
  }
}

interface ThumbValues {
  readonly thumbId: string;
  readonly location: AriaRangeLocation;
  readonly min: number | undefined;
  readonly max: number | undefined;
  readonly now: number | undefined;
}

function indexSnapshot(thumbs: readonly AriaSliderThumb[]) {
  checkList(thumbs);
  const groups = new Map<string, Map<string, ThumbValues>>();
  for (const thumb of thumbs) {
    if (!thumb || !validId(thumb.groupId) || !validId(thumb.thumbId)) invalid();
    const { groupId, thumbId } = thumb;
    const group = groups.get(groupId) ?? new Map<string, ThumbValues>();
    if (group.has(thumbId)) invalid();
    group.set(thumbId, {
      thumbId,
      location: locationOf(thumb.location),
      min: numeric(thumb.min),
      max: numeric(thumb.max),
      now: numeric(thumb.now),
    });
    groups.set(groupId, group);
  }
  return groups;
}

function orderedGroups(constraints: readonly AriaSliderOrder[]) {
  checkList(constraints);
  const groups = new Set<string>();
  let total = 0;
  for (const order of constraints) {
    if (
      !order ||
      !validId(order.groupId) ||
      groups.has(order.groupId) ||
      typeof order.allowEqual !== 'boolean'
    )
      invalid();
    groups.add(order.groupId);
    const ids = order.orderedThumbIds;
    checkList(ids, MAX_GROUP_SIZE);
    total += ids.length;
    if (
      total > ARIA_RULE_EVIDENCE_MAX_ITEMS ||
      ids.length < 2 ||
      !ids.every(validId) ||
      new Set(ids).size !== ids.length
    )
      invalid();
  }
  return constraints.toSorted((a, b) =>
    a.groupId < b.groupId ? -1 : a.groupId > b.groupId ? 1 : 0,
  );
}

/** Compare only caller-declared orders. Source position never establishes membership or order. */
export function evaluateAriaSliderBoundOrder(
  input: AriaSliderBoundOrderInput,
): AriaSliderBoundOrderResult {
  if (!input) invalid();
  const baseline = indexSnapshot(input.baseline);
  const current = indexSnapshot(input.current);
  const diagnostics: AriaSliderBoundOrderDiagnostic[] = [];
  let incompleteGroups = 0;

  for (const { groupId, orderedThumbIds, allowEqual } of orderedGroups(input.constraints)) {
    const evidence = {
      groupId,
      allowEqual,
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    } as const;
    const ordered = (a: number, b: number) => (allowEqual ? a <= b : a < b);
    const minima: Endpoint[] = [];
    const values: CrossingEndpoint[] = [];
    let incomplete = false;

    for (const thumbId of orderedThumbIds) {
      const before = baseline.get(groupId)?.get(thumbId);
      const after = current.get(groupId)?.get(thumbId);
      if (!after) {
        incomplete = true;
        continue;
      }
      const { location, min, max, now } = after;
      if (min === undefined || max === undefined) incomplete = true;

      // A later maximum must accommodate every earlier minimum, even across unknowns.
      if (max !== undefined) {
        const later = { thumbId, location, value: max };
        for (const earlier of minima) {
          if (!ordered(earlier.value, max)) {
            diagnostics.push({ ...evidence, code: 'impossible_range', earlier, later });
          }
        }
        // A thumb's own interval is inclusive even when the group order is strict.
        if (min !== undefined && min > max) {
          diagnostics.push({
            ...evidence,
            code: 'impossible_range',
            earlier: { thumbId, location, value: min },
            later,
          });
        }
      }
      if (min !== undefined) minima.push({ thumbId, location, value: min });

      if (before?.now === undefined || now === undefined) {
        incomplete = true;
        continue;
      }
      const later = {
        thumbId,
        location,
        value: now,
        baselineValue: before.now,
        baselineLocation: before.location,
      };
      for (const earlier of values) {
        if (ordered(earlier.baselineValue, before.now) && !ordered(earlier.value, now)) {
          diagnostics.push({ ...evidence, code: 'newly_crossed', earlier, later });
        }
      }
      values.push(later);
    }
    if (incomplete) incompleteGroups++;
  }

  return {
    validatorVersion: ARIA_SLIDER_BOUND_ORDER_VERSION,
    evidenceCeiling: 'static_tool',
    incompleteGroups,
    diagnostics,
  };
}

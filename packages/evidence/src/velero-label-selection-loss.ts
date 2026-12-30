/** Offline comparison of normalized Velero resource labels and schedule selectors. */
export const VELERO_LABEL_SELECTION_LOSS_VERSION = '1.0.0';

import { reviewBackupSchedules, type VeleroScheduleObservation } from './backup-schedule-review.js';

const ITEM_LIMIT = 1000;
const LABEL_LIMIT = 100;
const LABEL_REF_LIMIT = 10000;

export interface VeleroRequiredLabelTarget {
  readonly targetId: string;
  readonly namespace: string;
}

export interface VeleroLabelResource {
  readonly targetId: string;
  readonly namespace: string;
  readonly eligible: boolean;
  readonly labels: Readonly<Record<string, string>>;
}

export type VeleroLabelSelector =
  | { readonly kind: 'matchLabels'; readonly values: Readonly<Record<string, string>> }
  | { readonly kind: 'unsupported' };

export interface VeleroLabelSchedule {
  readonly namespace: string;
  readonly name: string;
  readonly paused: boolean | 'unknown';
  readonly selector: VeleroLabelSelector;
}

export interface VeleroLabelSelectionLossInput {
  readonly beforeInventoryComplete: boolean;
  readonly afterInventoryComplete: boolean;
  readonly requiredTargets: readonly VeleroRequiredLabelTarget[];
  readonly beforeResources: readonly VeleroLabelResource[];
  readonly afterResources: readonly VeleroLabelResource[];
  readonly beforeSchedules: readonly VeleroLabelSchedule[];
  readonly afterSchedules: readonly VeleroLabelSchedule[];
}

export interface VeleroScheduleMatchEvidence {
  readonly scheduleId: string;
  readonly beforeMatched: boolean;
  readonly afterMatched: boolean;
}

export interface VeleroLabelSelectionAssessment {
  readonly targetId: string;
  readonly namespace: string;
  readonly before: ReturnType<typeof reviewBackupSchedules>['targets'][number];
  readonly after: ReturnType<typeof reviewBackupSchedules>['targets'][number];
}

export interface VeleroLabelSelectionLoss {
  readonly targetId: string;
  readonly namespace: string;
  readonly reason: 'selector-or-resource-membership-changed';
  readonly beforeSchedules: ReturnType<
    typeof reviewBackupSchedules
  >['targets'][number]['activeSchedules'];
  readonly afterStatus: ReturnType<typeof reviewBackupSchedules>['targets'][number]['status'];
  readonly evidence: readonly VeleroScheduleMatchEvidence[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroLabelSelectionLossReport {
  readonly checkerVersion: typeof VELERO_LABEL_SELECTION_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroLabelSelectionAssessment[];
  readonly losses: readonly VeleroLabelSelectionLoss[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Only exact matchLabels selectors are evaluated; unsupported selector expressions remain unknown.',
  'Inputs are caller-normalized snapshots. No cluster access, backup execution, restore validation, or recovery guarantee is provided.',
  'Resource eligibility, namespace resolution, inventory completeness, and provenance must be established by the caller.',
]);

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isDenseArray = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
};
const isIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizedLabels(value: unknown): Readonly<Record<string, string>> {
  if (!isRecord(value) || Object.keys(value).length > LABEL_LIMIT) return fail();
  const result: Record<string, string> = {};
  for (const key of Object.keys(value).sort(compareText)) {
    const labelValue = value[key];
    if (
      typeof labelValue !== 'string' ||
      key.length > 253 ||
      !/^[A-Za-z0-9](?:[A-Za-z0-9._/-]*[A-Za-z0-9])?$/.test(key) ||
      labelValue.length > 63 ||
      (labelValue !== '' && !/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(labelValue))
    )
      return fail();
    result[key] = labelValue;
  }
  return result;
}

function validate(input: VeleroLabelSelectionLossInput): void {
  if (
    !isRecord(input) ||
    typeof input.beforeInventoryComplete !== 'boolean' ||
    typeof input.afterInventoryComplete !== 'boolean'
  )
    return fail();
  for (const list of [
    input.requiredTargets,
    input.beforeResources,
    input.afterResources,
    input.beforeSchedules,
    input.afterSchedules,
  ]) {
    if (!isDenseArray(list) || list.length > ITEM_LIMIT) return fail();
  }
  const targetIds = new Set<string>();
  for (const target of input.requiredTargets) {
    if (
      !isRecord(target) ||
      !isIdentifier(target.targetId) ||
      !isIdentifier(target.namespace) ||
      targetIds.has(target.targetId)
    )
      return fail();
    targetIds.add(target.targetId);
  }
  let refs = 0;
  for (const inventory of [input.beforeResources, input.afterResources]) {
    const ids = new Set<string>();
    for (const resource of inventory) {
      if (
        !isRecord(resource) ||
        !isIdentifier(resource.targetId) ||
        !isIdentifier(resource.namespace) ||
        typeof resource.eligible !== 'boolean' ||
        ids.has(resource.targetId)
      )
        return fail();
      ids.add(resource.targetId);
      refs += Object.keys(normalizedLabels(resource.labels)).length;
    }
  }
  for (const schedules of [input.beforeSchedules, input.afterSchedules]) {
    for (const schedule of schedules) {
      if (
        !isRecord(schedule) ||
        !isIdentifier(schedule.namespace) ||
        !isIdentifier(schedule.name) ||
        (schedule.paused !== true && schedule.paused !== false && schedule.paused !== 'unknown') ||
        !isRecord(schedule.selector)
      )
        return fail();
      if (schedule.selector.kind === 'unsupported') continue;
      if (schedule.selector.kind !== 'matchLabels') return fail();
      refs += Object.keys(normalizedLabels(schedule.selector.values)).length;
    }
  }
  if (refs > LABEL_REF_LIMIT) return fail();
}

function matches(
  resource: VeleroLabelResource | undefined,
  target: VeleroRequiredLabelTarget,
  selector: VeleroLabelSelector,
): boolean {
  if (
    !resource ||
    !resource.eligible ||
    resource.namespace !== target.namespace ||
    selector.kind !== 'matchLabels'
  )
    return false;
  return Object.entries(selector.values).every(([key, value]) => resource.labels[key] === value);
}

function project(
  requiredTargets: readonly VeleroRequiredLabelTarget[],
  resources: readonly VeleroLabelResource[],
  schedules: readonly VeleroLabelSchedule[],
  inventoryComplete: boolean,
) {
  const byId = new Map(resources.map((resource) => [resource.targetId, resource]));
  const observations: VeleroScheduleObservation[] = schedules.map((schedule) => ({
    namespace: schedule.namespace,
    name: schedule.name,
    paused: schedule.paused,
    targets:
      schedule.selector.kind === 'unsupported'
        ? { kind: 'unknown' }
        : {
            kind: 'explicit',
            targetIds: requiredTargets
              .filter((target) => matches(byId.get(target.targetId), target, schedule.selector))
              .map((target) => target.targetId),
          },
  }));
  return reviewBackupSchedules({
    inventoryComplete,
    requiredTargets: requiredTargets.map(({ targetId }) => ({ targetId })),
    schedules: observations,
  });
}

/** Detects required targets that lose all confirmed active schedule coverage between snapshots. */
export function reviewVeleroLabelSelectionLoss(
  input: VeleroLabelSelectionLossInput,
): VeleroLabelSelectionLossReport {
  validate(input);
  const before = project(
    input.requiredTargets,
    input.beforeResources,
    input.beforeSchedules,
    input.beforeInventoryComplete,
  );
  const after = project(
    input.requiredTargets,
    input.afterResources,
    input.afterSchedules,
    input.afterInventoryComplete,
  );
  const beforeById = new Map(before.targets.map((item) => [item.targetId, item]));
  const afterById = new Map(after.targets.map((item) => [item.targetId, item]));
  const beforeResources = new Map(input.beforeResources.map((item) => [item.targetId, item]));
  const afterResources = new Map(input.afterResources.map((item) => [item.targetId, item]));
  const beforeSchedules = new Map(
    input.beforeSchedules.map((item) => [`${item.namespace}/${item.name}`, item]),
  );
  const afterSchedules = new Map(
    input.afterSchedules.map((item) => [`${item.namespace}/${item.name}`, item]),
  );
  const assessments: VeleroLabelSelectionAssessment[] = [];
  const losses: VeleroLabelSelectionLoss[] = [];
  for (const target of [...input.requiredTargets].sort((a, b) =>
    compareText(a.targetId, b.targetId),
  )) {
    const prior = beforeById.get(target.targetId)!;
    const current = afterById.get(target.targetId)!;
    assessments.push({
      targetId: target.targetId,
      namespace: target.namespace,
      before: prior,
      after: current,
    });
    if (prior.status !== 'active' || current.status === 'active' || current.status === 'unknown')
      continue;
    const scheduleIds = new Set([...beforeSchedules.keys(), ...afterSchedules.keys()]);
    const evidence = [...scheduleIds].sort(compareText).flatMap((id) => {
      const left = beforeSchedules.get(id);
      const right = afterSchedules.get(id);
      const beforeMatched =
        !!left && matches(beforeResources.get(target.targetId), target, left.selector);
      const afterMatched =
        !!right && matches(afterResources.get(target.targetId), target, right.selector);
      return beforeMatched || afterMatched ? [{ scheduleId: id, beforeMatched, afterMatched }] : [];
    });
    losses.push({
      targetId: target.targetId,
      namespace: target.namespace,
      reason: 'selector-or-resource-membership-changed',
      beforeSchedules: prior.activeSchedules,
      afterStatus: current.status,
      evidence,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    checkerVersion: VELERO_LABEL_SELECTION_LOSS_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
    losses,
    limitations: [...LIMITATIONS],
  };
}

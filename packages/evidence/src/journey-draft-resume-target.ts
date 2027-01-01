/** Offline comparison of retained draft checkpoint resume targets in normalized journey graphs. */
export const JOURNEY_DRAFT_RESUME_TARGET_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_CHECKPOINTS = 10_000;
const MAX_FIELDS = 50_000;

export interface JourneyDraftResumeSource {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export interface JourneyDraftResumeState {
  readonly id: string;
  /** Earlier input field names required by this step when restored. */
  readonly requiredFields?: readonly string[];
  readonly source?: JourneyDraftResumeSource;
}

export interface JourneyDraftCheckpoint {
  readonly id: string;
  /** Explicit draft schema or storage version scoping this checkpoint. */
  readonly draftVersion: string;
  /** State where the draft checkpoint is saved. */
  readonly saveStateId: string;
  /** Explicit supplied set of field names saved by this checkpoint. */
  readonly savedFields?: readonly string[];
  /** State into which this checkpoint restores. */
  readonly restoreStateId: string;
  /** Explicit field names supplied by a migration when restoring this retained draft. */
  readonly migratedFields?: readonly string[];
  readonly source?: JourneyDraftResumeSource;
}

export interface JourneyDraftResumeFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly inventoryStatus?: 'complete' | 'unknown';
  readonly states: readonly JourneyDraftResumeState[];
  readonly checkpoints: readonly JourneyDraftCheckpoint[];
}

export interface JourneyDraftResumeRevision {
  readonly flows: readonly JourneyDraftResumeFlow[];
}

export interface JourneyDraftResumeWitness {
  readonly saveStateId: string;
  readonly restoredStateId: string;
  readonly missingFields: readonly string[];
}

export interface JourneyDraftResumeFinding {
  readonly code: 'draft-resume-missing-required-inputs';
  readonly flowId: string;
  readonly draftVersion: string;
  readonly checkpointId: string;
  readonly saveStateId: string;
  readonly restoredStateId: string;
  readonly missingFields: readonly string[];
  readonly witness: JourneyDraftResumeWitness;
  readonly source?: JourneyDraftResumeSource;
  readonly evidenceLevel: 'model_inferred';
}

export type JourneyDraftResumeInconclusiveReason =
  | 'missing-flow'
  | 'incomplete-flow'
  | 'incomplete-inventory'
  | 'missing-saved-fields'
  | 'missing-state'
  | 'incompatible-checkpoint-origin';

export interface JourneyDraftResumeInconclusive {
  readonly flowId: string;
  readonly draftVersion?: string;
  readonly checkpointId?: string;
  readonly reason: JourneyDraftResumeInconclusiveReason;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyDraftResumeResult {
  readonly version: typeof JOURNEY_DRAFT_RESUME_TARGET_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly JourneyDraftResumeFinding[];
  readonly inconclusive: readonly JourneyDraftResumeInconclusive[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

const checkpointKey = (draftVersion: string, checkpointId: string): string =>
  JSON.stringify([draftVersion, checkpointId]);

function validSource(value: unknown): value is JourneyDraftResumeSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyDraftResumeSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0 &&
    (source.column === undefined || (Number.isSafeInteger(source.column) && source.column > 0))
  );
}

function validateFieldList(values: unknown, budget: { fields: number }): void {
  if (!Array.isArray(values)) throw new Error('invalid normalized input');
  budget.fields += values.length;
  if (budget.fields > MAX_FIELDS) throw new Error('invalid normalized input');
  const seen = new Set<string>();
  for (const field of values) {
    if (!validId(field) || seen.has(field)) throw new Error('invalid normalized input');
    seen.add(field);
  }
}

function validateRevision(revision: JourneyDraftResumeRevision): void {
  if (
    !revision ||
    typeof revision !== 'object' ||
    Array.isArray(revision) ||
    !Array.isArray(revision.flows) ||
    revision.flows.length > MAX_FLOWS
  ) {
    throw new Error('invalid normalized input');
  }

  const flowIds = new Set<string>();
  let totalStates = 0;
  let totalCheckpoints = 0;
  const budget = { fields: 0 };

  for (const flow of revision.flows) {
    if (
      !flow ||
      typeof flow !== 'object' ||
      Array.isArray(flow) ||
      !validId(flow.id) ||
      flowIds.has(flow.id) ||
      !['complete', 'incomplete', 'ambiguous'].includes(flow.status) ||
      (flow.inventoryStatus !== undefined &&
        flow.inventoryStatus !== 'complete' &&
        flow.inventoryStatus !== 'unknown') ||
      !Array.isArray(flow.states) ||
      !Array.isArray(flow.checkpoints)
    ) {
      throw new Error('invalid normalized input');
    }
    flowIds.add(flow.id);
    totalStates += flow.states.length;
    totalCheckpoints += flow.checkpoints.length;
    if (totalStates > MAX_STATES || totalCheckpoints > MAX_CHECKPOINTS) {
      throw new Error('invalid normalized input');
    }

    const stateIds = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        stateIds.has(state.id) ||
        (state.source !== undefined && !validSource(state.source))
      ) {
        throw new Error('invalid normalized input');
      }
      stateIds.add(state.id);
      if (state.requiredFields !== undefined) validateFieldList(state.requiredFields, budget);
    }

    const checkpointKeys = new Set<string>();
    for (const checkpoint of flow.checkpoints) {
      if (
        !checkpoint ||
        typeof checkpoint !== 'object' ||
        Array.isArray(checkpoint) ||
        !validId(checkpoint.id) ||
        !validId(checkpoint.draftVersion) ||
        !validId(checkpoint.saveStateId) ||
        !validId(checkpoint.restoreStateId) ||
        (checkpoint.source !== undefined && !validSource(checkpoint.source))
      ) {
        throw new Error('invalid normalized input');
      }
      const key = checkpointKey(checkpoint.draftVersion, checkpoint.id);
      if (checkpointKeys.has(key)) throw new Error('invalid normalized input');
      checkpointKeys.add(key);
      if (checkpoint.savedFields !== undefined) validateFieldList(checkpoint.savedFields, budget);
      if (checkpoint.migratedFields !== undefined) {
        validateFieldList(checkpoint.migratedFields, budget);
      }
    }
  }
}

function missingRequired(
  requiredFields: readonly string[] | undefined,
  availableFields: ReadonlySet<string>,
): string[] {
  const missing: string[] = [];
  for (const field of requiredFields ?? []) {
    if (!availableFields.has(field)) missing.push(field);
  }
  missing.sort(compare);
  return missing;
}

/**
 * Compare retained draft checkpoints across two normalized journey snapshots.
 * Flags checkpoints scoped to the same flow and draft version that now restore
 * into a step requiring earlier inputs absent from the retained saved field set
 * (and not supplied by an explicit migration on the head checkpoint).
 */
export function compareJourneyDraftResumeTargets(input: {
  readonly previous: JourneyDraftResumeRevision;
  readonly head: JourneyDraftResumeRevision;
}): JourneyDraftResumeResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !input.previous ||
    !input.head
  ) {
    throw new Error('invalid normalized input');
  }
  validateRevision(input.previous);
  validateRevision(input.head);

  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const headById = new Map(input.head.flows.map((flow) => [flow.id, flow]));
  const allFlowIds = [...new Set([...previousById.keys(), ...headById.keys()])].sort(compare);

  const findings: JourneyDraftResumeFinding[] = [];
  const inconclusive: JourneyDraftResumeInconclusive[] = [];

  for (const flowId of allFlowIds) {
    const previousFlow = previousById.get(flowId);
    const headFlow = headById.get(flowId);
    if (!previousFlow || !headFlow) {
      inconclusive.push({ flowId, reason: 'missing-flow', evidenceLevel: 'model_inferred' });
      continue;
    }
    if (previousFlow.status !== 'complete' || headFlow.status !== 'complete') {
      inconclusive.push({ flowId, reason: 'incomplete-flow', evidenceLevel: 'model_inferred' });
      continue;
    }
    if (previousFlow.inventoryStatus === 'unknown' || headFlow.inventoryStatus === 'unknown') {
      inconclusive.push({
        flowId,
        reason: 'incomplete-inventory',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const previousStates = new Map(previousFlow.states.map((state) => [state.id, state]));
    const headStates = new Map(headFlow.states.map((state) => [state.id, state]));
    const previousCheckpoints = new Map(
      previousFlow.checkpoints.map((cp) => [checkpointKey(cp.draftVersion, cp.id), cp]),
    );
    const headCheckpoints = new Map(
      headFlow.checkpoints.map((cp) => [checkpointKey(cp.draftVersion, cp.id), cp]),
    );

    const retainedKeys = [...previousCheckpoints.keys()]
      .filter((key) => headCheckpoints.has(key))
      .sort(compare);

    for (const key of retainedKeys) {
      const prevCp = previousCheckpoints.get(key)!;
      const headCp = headCheckpoints.get(key)!;

      if (prevCp.saveStateId !== headCp.saveStateId) {
        inconclusive.push({
          flowId,
          draftVersion: prevCp.draftVersion,
          checkpointId: prevCp.id,
          reason: 'incompatible-checkpoint-origin',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (prevCp.savedFields === undefined) {
        inconclusive.push({
          flowId,
          draftVersion: prevCp.draftVersion,
          checkpointId: prevCp.id,
          reason: 'missing-saved-fields',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const prevRestore = previousStates.get(prevCp.restoreStateId);
      const headRestore = headStates.get(headCp.restoreStateId);
      if (
        !previousStates.has(prevCp.saveStateId) ||
        !headStates.has(headCp.saveStateId) ||
        !prevRestore ||
        !headRestore
      ) {
        inconclusive.push({
          flowId,
          draftVersion: prevCp.draftVersion,
          checkpointId: prevCp.id,
          reason: 'missing-state',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const previousAvailable = new Set([...prevCp.savedFields, ...(prevCp.migratedFields ?? [])]);
      const headAvailable = new Set([...prevCp.savedFields, ...(headCp.migratedFields ?? [])]);

      const previousMissing = new Set(
        missingRequired(prevRestore.requiredFields, previousAvailable),
      );
      const headMissing = missingRequired(headRestore.requiredFields, headAvailable);
      const newlyMissing = headMissing.filter((field) => !previousMissing.has(field));

      if (newlyMissing.length > 0) {
        const source = headCp.source ?? headRestore.source;
        findings.push({
          code: 'draft-resume-missing-required-inputs',
          flowId,
          draftVersion: prevCp.draftVersion,
          checkpointId: prevCp.id,
          saveStateId: prevCp.saveStateId,
          restoredStateId: headCp.restoreStateId,
          missingFields: newlyMissing,
          witness: {
            saveStateId: prevCp.saveStateId,
            restoredStateId: headCp.restoreStateId,
            missingFields: newlyMissing,
          },
          ...(source ? { source: { ...source } } : {}),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.draftVersion, b.draftVersion) ||
      compare(a.checkpointId, b.checkpointId),
  );
  inconclusive.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.draftVersion ?? '', b.draftVersion ?? '') ||
      compare(a.checkpointId ?? '', b.checkpointId ?? '') ||
      compare(a.reason, b.reason),
  );

  return {
    version: JOURNEY_DRAFT_RESUME_TARGET_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusive,
  };
}

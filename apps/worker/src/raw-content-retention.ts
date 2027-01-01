export type RawContentClassification =
  'raw_code' | 'prompt' | 'normalized_finding' | 'protected_history' | 'unknown';

export interface RawContentObject {
  readonly tenantId: string;
  readonly objectName: string;
  readonly version: string;
  readonly createdAt: string;
  readonly classification: RawContentClassification;
}

export interface RawContentRetentionDecision {
  readonly authorized: boolean;
  readonly onHold: boolean;
  readonly retentionDays: number;
}

export interface RawContentInventory {
  list(tenantId: string): Promise<readonly RawContentObject[]>;
}

export interface RawContentConditionalDeletion {
  /** The adapter must compare tenant, object name, and version, then run decide against
   * the current object and remove it as one conditional operation. */
  deleteIfCurrent(
    candidate: RawContentObject,
    decide: (current: RawContentObject) => Promise<boolean>,
  ): Promise<boolean>;
}

export interface RawContentRetentionOptions {
  readonly tenants: readonly string[];
  readonly retentionDays: number;
  readonly now: () => Date;
  readonly inventory: RawContentInventory;
  readonly deletion: RawContentConditionalDeletion;
  /** Resolve current authorization and hold state during the adapter's conditional delete. */
  readonly decide: (
    current: RawContentObject,
    now: Date,
  ) => Promise<RawContentRetentionDecision | null | undefined>;
}

export interface RawContentRetentionReport {
  readonly examined: number;
  readonly removed: number;
  readonly retained: number;
  readonly failed: number;
}

const DELETABLE_CLASSIFICATIONS = new Set<RawContentClassification>(['raw_code', 'prompt']);
const DAY_MS = 24 * 60 * 60 * 1000;

function validDays(days: number): boolean {
  return Number.isSafeInteger(days) && days >= 0;
}

function validObject(object: RawContentObject): boolean {
  return (
    typeof object.tenantId === 'string' &&
    object.tenantId.length > 0 &&
    typeof object.objectName === 'string' &&
    object.objectName.length > 0 &&
    typeof object.version === 'string' &&
    object.version.length > 0 &&
    typeof object.createdAt === 'string' &&
    Number.isFinite(Date.parse(object.createdAt)) &&
    ['raw_code', 'prompt', 'normalized_finding', 'protected_history', 'unknown'].includes(
      object.classification,
    )
  );
}

export async function runRawContentRetentionPass(
  options: RawContentRetentionOptions,
): Promise<RawContentRetentionReport> {
  if (!validDays(options.retentionDays))
    throw new TypeError('retentionDays must be a nonnegative integer');
  if (typeof options.now !== 'function' || typeof options.decide !== 'function') {
    throw new TypeError('clock and decision provider are required');
  }

  const now = options.now();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
    throw new TypeError('clock must return a valid date');
  const report = { examined: 0, removed: 0, retained: 0, failed: 0 };

  for (const tenantId of options.tenants) {
    let objects: readonly RawContentObject[];
    try {
      objects = await options.inventory.list(tenantId);
    } catch {
      report.failed += 1;
      continue;
    }
    for (const candidate of objects) {
      report.examined += 1;
      if (!validObject(candidate) || candidate.tenantId !== tenantId) {
        report.retained += 1;
        continue;
      }
      if (!DELETABLE_CLASSIFICATIONS.has(candidate.classification)) {
        report.retained += 1;
        continue;
      }
      const createdAt = Date.parse(candidate.createdAt);
      if (createdAt > now.getTime() || now.getTime() - createdAt < options.retentionDays * DAY_MS) {
        report.retained += 1;
        continue;
      }
      try {
        const removed = await options.deletion.deleteIfCurrent(candidate, async (current) => {
          if (!validObject(current) || current.tenantId !== candidate.tenantId) return false;
          if (
            current.objectName !== candidate.objectName ||
            current.version !== candidate.version ||
            !DELETABLE_CLASSIFICATIONS.has(current.classification)
          ) {
            return false;
          }
          const decision = await options.decide(current, now);
          if (
            !decision ||
            decision.authorized !== true ||
            decision.onHold !== false ||
            !validDays(decision.retentionDays)
          ) {
            return false;
          }
          const currentCreatedAt = Date.parse(current.createdAt);
          return (
            currentCreatedAt <= now.getTime() &&
            now.getTime() - currentCreatedAt >= decision.retentionDays * DAY_MS
          );
        });
        if (removed) report.removed += 1;
        else report.retained += 1;
      } catch {
        report.failed += 1;
      }
    }
  }
  return report;
}

interface LocalState {
  object: RawContentObject;
  decision: RawContentRetentionDecision | null;
}

/** In-memory adapter for offline use and deterministic tests; keys are tenant scoped. */
export function createLocalConditionalDeletionAdapter(objects: readonly RawContentObject[]): {
  list: (tenantId: string) => Promise<readonly RawContentObject[]>;
  deleteIfCurrent: RawContentConditionalDeletion['deleteIfCurrent'];
  setDecision: (
    tenantId: string,
    objectName: string,
    decision: RawContentRetentionDecision | null,
  ) => void;
  getDecision: (tenantId: string, objectName: string) => RawContentRetentionDecision | null;
  replace: (object: RawContentObject) => void;
  snapshot: () => RawContentObject[];
} {
  const key = (tenantId: string, objectName: string) => JSON.stringify([tenantId, objectName]);
  const states = new Map<string, LocalState>();
  for (const object of objects)
    states.set(key(object.tenantId, object.objectName), { object, decision: null });
  return {
    async list(tenantId) {
      return [...states.values()]
        .filter(({ object }) => object.tenantId === tenantId)
        .map(({ object }) => ({ ...object }));
    },
    async deleteIfCurrent(candidate, decide) {
      const stateKey = key(candidate.tenantId, candidate.objectName);
      const state = states.get(stateKey);
      if (!state || state.object.version !== candidate.version) return false;
      const allowed = await decide({ ...state.object });
      if (!allowed || states.get(stateKey) !== state) return false;
      states.delete(stateKey);
      return true;
    },
    setDecision(tenantId, objectName, decision) {
      const state = states.get(key(tenantId, objectName));
      if (state) state.decision = decision;
    },
    getDecision(tenantId, objectName) {
      return states.get(key(tenantId, objectName))?.decision ?? null;
    },
    replace(object) {
      states.set(key(object.tenantId, object.objectName), { object, decision: null });
    },
    snapshot() {
      return [...states.values()].map(({ object }) => ({ ...object }));
    },
  };
}

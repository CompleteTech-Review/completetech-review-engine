/** Compares caller-resolved browser targets with explicit target requirements. */
import type { BrowserTarget } from './browser-support-check.js';

export const BROWSER_TARGET_REMOVALS_VERSION = '1.0.0';

export interface BrowserTargetResolution {
  readonly complete: true;
  readonly sourceRevision: string;
  readonly resolverDataRevision: string;
  readonly targets: readonly BrowserTarget[];
}

export interface BrowserTargetRemovalsInput {
  readonly requiredTargets: readonly BrowserTarget[];
  readonly before: BrowserTargetResolution;
  readonly after: BrowserTargetResolution;
}

export interface BrowserTargetRemovalsResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_TARGET_REMOVALS_VERSION;
    readonly before: {
      readonly sourceRevision: string;
      readonly resolverDataRevision: string;
    };
    readonly after: {
      readonly sourceRevision: string;
      readonly resolverDataRevision: string;
    };
    readonly evidenceLevel: 'static_tool';
  };
  /** Required targets absent from both complete resolutions. */
  readonly preExistingOmissions: readonly BrowserTarget[];
  /** Required targets present before and absent after. */
  readonly newlyDropped: readonly BrowserTarget[];
  /** Required targets absent before and present after. */
  readonly restored: readonly BrowserTarget[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validTarget(value: unknown): value is BrowserTarget {
  return isObject(value) && isIdentifier(value.browser) && isIdentifier(value.version);
}

function targetKey(target: BrowserTarget): string {
  return JSON.stringify([target.browser, target.version]);
}

function targetSet(value: unknown): Map<string, BrowserTarget> {
  if (!Array.isArray(value) || value.length > 1000) return invalid();
  const result = new Map<string, BrowserTarget>();
  for (const target of value) {
    if (!validTarget(target)) return invalid();
    const copy = { browser: target.browser, version: target.version };
    result.set(targetKey(copy), copy);
  }
  return result;
}

function compareTargets(a: BrowserTarget, b: BrowserTarget): number {
  const left = targetKey(a);
  const right = targetKey(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Uses exact string identities and complete resolutions supplied by the caller. */
export function findBrowserTargetRemovals(
  input: BrowserTargetRemovalsInput,
): BrowserTargetRemovalsResult {
  if (!isObject(input) || !isObject(input.before) || !isObject(input.after)) return invalid();

  const { before, after } = input;
  for (const resolution of [before, after]) {
    if (
      resolution.complete !== true ||
      !isIdentifier(resolution.sourceRevision) ||
      !isIdentifier(resolution.resolverDataRevision)
    )
      return invalid();
  }

  const required = targetSet(input.requiredTargets);
  const beforeTargets = targetSet(before.targets);
  const afterTargets = targetSet(after.targets);
  const preExistingOmissions: BrowserTarget[] = [];
  const newlyDropped: BrowserTarget[] = [];
  const restored: BrowserTarget[] = [];

  for (const [key, target] of required) {
    const existedBefore = beforeTargets.has(key);
    const existsAfter = afterTargets.has(key);
    if (!existedBefore && !existsAfter) preExistingOmissions.push(target);
    else if (existedBefore && !existsAfter) newlyDropped.push(target);
    else if (!existedBefore && existsAfter) restored.push(target);
  }

  for (const values of [preExistingOmissions, newlyDropped, restored]) values.sort(compareTargets);

  return {
    provenance: {
      validatorVersion: BROWSER_TARGET_REMOVALS_VERSION,
      before: {
        sourceRevision: before.sourceRevision,
        resolverDataRevision: before.resolverDataRevision,
      },
      after: {
        sourceRevision: after.sourceRevision,
        resolverDataRevision: after.resolverDataRevision,
      },
      evidenceLevel: 'static_tool',
    },
    preExistingOmissions,
    newlyDropped,
    restored,
  };
}

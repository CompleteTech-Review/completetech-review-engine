/** Compares explicit caller-normalized query argument dependencies; it never inspects code. */
export const LOOP_QUERY_PARAMETER_REUSE_VERSION = '1.0.0';

export interface LoopQueryParameterReuseLoop {
  readonly loopIdentity: string;
  /** Explicit maximum iteration count for this loop. */
  readonly upperBound: number | null;
}

export interface LoopQueryParameterReuseArgument {
  readonly argumentIdentity: string;
  /** Enclosing loop identities on which this normalized argument depends. */
  readonly loopDependencies: readonly string[];
}

export interface LoopQueryParameterReuseSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  /** Caller-owned stable identity; query text is neither accepted nor inferred. */
  readonly queryIdentity: string;
  /** True only when the caller has established a stable, read-only query. */
  readonly readOnly: boolean | null;
  /** Whether any intervening write can affect a later read in the loop. */
  readonly readSafety: 'isolated' | 'may-intervene' | 'unknown';
  readonly loops: readonly LoopQueryParameterReuseLoop[];
  /** Null means the caller could not provide complete dependency evidence. */
  readonly arguments: readonly LoopQueryParameterReuseArgument[] | null;
}

export interface LoopQueryParameterReuseSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryParameterReuseSite[];
}

export interface LoopQueryParameterReuseInput {
  readonly before: LoopQueryParameterReuseSnapshot;
  readonly after: LoopQueryParameterReuseSnapshot;
}

interface LoopLocation {
  readonly file: string;
  readonly line: number;
  readonly upperBound: number;
}

export type LoopQueryParameterReuseDiagnostic =
  | {
      readonly code: 'loop-stopped-contributing';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly queryIdentity: string;
      readonly loopIdentity: string;
      readonly functionName: string;
      readonly before: LoopLocation;
      readonly after: LoopLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const LOOP_DEPTH_LIMIT = 256;
const ARGUMENT_LIMIT = 512;

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function normalizeSnapshot(
  value: LoopQueryParameterReuseSnapshot,
): Map<string, LoopQueryParameterReuseSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query parameter reuse inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query parameter reuse inventory');
  const sites = new Map<string, LoopQueryParameterReuseSite>();
  const names = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.functionName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !validText(site.queryIdentity, 512) ||
      (site.readOnly !== true && site.readOnly !== false && site.readOnly !== null) ||
      !['isolated', 'may-intervene', 'unknown'].includes(site.readSafety) ||
      !Array.isArray(site.loops) ||
      site.loops.length > LOOP_DEPTH_LIMIT ||
      (site.arguments !== null &&
        (!Array.isArray(site.arguments) || site.arguments.length > ARGUMENT_LIMIT))
    )
      throw new Error('invalid loop query parameter reuse site');

    const loopIds = new Set<string>();
    for (const loop of site.loops) {
      if (
        !loop ||
        typeof loop !== 'object' ||
        Array.isArray(loop) ||
        !validText(loop.loopIdentity, 512) ||
        (loop.upperBound !== null &&
          (!Number.isSafeInteger(loop.upperBound) || loop.upperBound < 0)) ||
        loopIds.has(loop.loopIdentity)
      )
        throw new Error('invalid loop query parameter reuse loop');
      loopIds.add(loop.loopIdentity);
    }
    if (site.arguments !== null) {
      const argumentIds = new Set<string>();
      for (const argument of site.arguments) {
        if (
          !argument ||
          typeof argument !== 'object' ||
          Array.isArray(argument) ||
          !validText(argument.argumentIdentity, 512) ||
          argumentIds.has(argument.argumentIdentity) ||
          !Array.isArray(argument.loopDependencies)
        )
          throw new Error('invalid query argument dependency');
        argumentIds.add(argument.argumentIdentity);
        const dependencies = new Set<string>();
        for (const dependency of argument.loopDependencies) {
          if (
            !validText(dependency, 512) ||
            !loopIds.has(dependency) ||
            dependencies.has(dependency)
          )
            throw new Error('invalid query argument loop dependency');
          dependencies.add(dependency);
        }
      }
    }
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query parameter reuse site');
    const priorName = names.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query parameter reuse function identity');
    names.set(site.functionIdentity, site.functionName);
    sites.set(key, site);
  }
  return sites;
}

/** Stable identities, purity, dependencies, loop bounds and completeness are caller supplied. */
export function compareLoopQueryParameterReuse(input: LoopQueryParameterReuseInput): {
  readonly validatorVersion: typeof LOOP_QUERY_PARAMETER_REUSE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryParameterReuseDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query parameter reuse input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion:
      LOOP_QUERY_PARAMETER_REUSE_VERSION as typeof LOOP_QUERY_PARAMETER_REUSE_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.before.complete || !input.after.complete) return inconclusive();
  const keys = [...before.keys()].filter((key) => after.has(key)).sort();
  const diagnostics: LoopQueryParameterReuseDiagnostic[] = [];
  for (const key of keys) {
    const previous = before.get(key)!;
    const current = after.get(key)!;
    if (previous.queryIdentity !== current.queryIdentity) continue;
    if (
      previous.readOnly === null ||
      current.readOnly === null ||
      previous.arguments === null ||
      current.arguments === null ||
      previous.readSafety === 'unknown' ||
      current.readSafety === 'unknown'
    )
      return inconclusive();
    if (
      !previous.readOnly ||
      !current.readOnly ||
      previous.readSafety !== 'isolated' ||
      current.readSafety !== 'isolated'
    )
      continue;
    const priorArguments = new Map(
      previous.arguments.map((argument) => [argument.argumentIdentity, argument]),
    );
    const currentArguments = new Map(
      current.arguments.map((argument) => [argument.argumentIdentity, argument]),
    );
    if (
      priorArguments.size === 0 ||
      priorArguments.size !== currentArguments.size ||
      [...priorArguments.keys()].some((id) => !currentArguments.has(id))
    )
      continue;
    for (const priorLoop of previous.loops) {
      const currentLoop = current.loops.find(
        (loop) => loop.loopIdentity === priorLoop.loopIdentity,
      );
      if (!currentLoop || priorLoop.upperBound === null || currentLoop.upperBound === null)
        return inconclusive();
      if (priorLoop.upperBound <= 1 || currentLoop.upperBound <= 1) continue;
      const stoppedContributing =
        [...priorArguments].some(([, argument]) =>
          argument.loopDependencies.includes(priorLoop.loopIdentity),
        ) &&
        [...currentArguments.values()].every(
          (argument) => !argument.loopDependencies.includes(priorLoop.loopIdentity),
        );
      if (!stoppedContributing) continue;
      diagnostics.push({
        code: 'loop-stopped-contributing',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        queryIdentity: current.queryIdentity,
        loopIdentity: priorLoop.loopIdentity,
        functionName: current.functionName,
        before: { file: previous.file, line: previous.line, upperBound: priorLoop.upperBound },
        after: { file: current.file, line: current.line, upperBound: currentLoop.upperBound },
        evidenceLevel: 'model_inferred',
      });
    }
  }
  diagnostics.sort((left, right) => {
    if (left.code === 'inconclusive' || right.code === 'inconclusive') return 0;
    return (
      left.functionIdentity.localeCompare(right.functionIdentity) ||
      left.siteIdentity.localeCompare(right.siteIdentity) ||
      left.loopIdentity.localeCompare(right.loopIdentity)
    );
  });
  return {
    validatorVersion: LOOP_QUERY_PARAMETER_REUSE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

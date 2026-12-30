/** Compares caller-normalized loop read observations; it does not inspect or execute code. */
export const LOOP_READ_DEDUPLICATION_VERSION = '1.0.0';

export type LoopReadRepetition = 'unknown' | 'single' | 'repeated';
export type LoopReadDeduplication = 'unknown' | 'deduplicated' | 'not-deduplicated';

export interface LoopReadSite {
  /** Stable identity of the enclosing loop, including nesting context. */
  readonly loopIdentity: string;
  /** Stable identity of this read site within its loop. */
  readonly siteIdentity: string;
  readonly loopName: string;
  readonly file: string;
  readonly line: number;
  /** Caller-owned identity for the values used as the read key. */
  readonly keyIdentity: string;
  /** Caller-owned query identity; it is never inferred from query text. */
  readonly queryIdentity: string;
  readonly repetition: LoopReadRepetition;
  readonly deduplication: LoopReadDeduplication;
}

export interface LoopReadSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopReadSite[];
}

export interface LoopReadDeduplicationInput {
  readonly before: LoopReadSnapshot;
  readonly after: LoopReadSnapshot;
}

interface ReadLocation {
  readonly file: string;
  readonly line: number;
  readonly keyIdentity: string;
  readonly queryIdentity: string;
  readonly repetition: LoopReadRepetition;
  readonly deduplication: LoopReadDeduplication;
}

export type LoopReadDeduplicationDiagnostic =
  | {
      readonly code: 'deduplication-lost';
      readonly loopIdentity: string;
      readonly siteIdentity: string;
      readonly loopName: string;
      readonly before: ReadLocation;
      readonly after: ReadLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;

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

function siteKey(loopIdentity: string, siteIdentity: string): string {
  return `${loopIdentity.length}:${loopIdentity}${siteIdentity}`;
}

function normalizeSnapshot(value: LoopReadSnapshot): Map<string, LoopReadSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop read inventory');
  if (value.sites.length > SITE_LIMIT) throw new Error('invalid or oversized loop read inventory');

  const sites = new Map<string, LoopReadSite>();
  const loopNames = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.loopIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.loopName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !validText(site.keyIdentity, 512) ||
      !validText(site.queryIdentity, 512) ||
      !['unknown', 'single', 'repeated'].includes(site.repetition) ||
      !['unknown', 'deduplicated', 'not-deduplicated'].includes(site.deduplication)
    )
      throw new Error('invalid loop read site');

    const key = siteKey(site.loopIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop read site');
    const priorName = loopNames.get(site.loopIdentity);
    if (priorName !== undefined && priorName !== site.loopName)
      throw new Error('contradictory loop read identity');
    loopNames.set(site.loopIdentity, site.loopName);
    sites.set(key, {
      loopIdentity: site.loopIdentity,
      siteIdentity: site.siteIdentity,
      loopName: site.loopName,
      file: site.file,
      line: site.line,
      keyIdentity: site.keyIdentity,
      queryIdentity: site.queryIdentity,
      repetition: site.repetition,
      deduplication: site.deduplication,
    });
  }
  return sites;
}

/** Caller establishes identity stability and snapshot completeness; conclusions remain model inferred. */
export function compareLoopReadDeduplication(input: LoopReadDeduplicationInput): {
  readonly validatorVersion: typeof LOOP_READ_DEDUPLICATION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopReadDeduplicationDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop read deduplication input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: LOOP_READ_DEDUPLICATION_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: LoopReadDeduplicationDiagnostic[] = [];
  const retained = [...before.entries()]
    .filter(([key]) => after.has(key))
    .sort(
      ([, left], [, right]) =>
        left.loopIdentity.localeCompare(right.loopIdentity) ||
        left.siteIdentity.localeCompare(right.siteIdentity),
    );
  for (const [key, previous] of retained) {
    const current = after.get(key)!;
    if (
      previous.keyIdentity !== current.keyIdentity ||
      previous.queryIdentity !== current.queryIdentity ||
      previous.deduplication !== 'deduplicated' ||
      current.deduplication !== 'not-deduplicated' ||
      current.repetition !== 'repeated'
    )
      continue;
    diagnostics.push({
      code: 'deduplication-lost',
      loopIdentity: current.loopIdentity,
      siteIdentity: current.siteIdentity,
      loopName: current.loopName,
      before: {
        file: previous.file,
        line: previous.line,
        keyIdentity: previous.keyIdentity,
        queryIdentity: previous.queryIdentity,
        repetition: previous.repetition,
        deduplication: previous.deduplication,
      },
      after: {
        file: current.file,
        line: current.line,
        keyIdentity: current.keyIdentity,
        queryIdentity: current.queryIdentity,
        repetition: current.repetition,
        deduplication: current.deduplication,
      },
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_READ_DEDUPLICATION_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

/** Compares caller-normalized transaction observations without inspecting or executing code. */
export const LOOP_QUERY_TRANSACTION_AMPLIFICATION_VERSION = '1.0.0';

export type TransactionMultiplicity = 'unknown' | 'single' | 'repeated';

export interface LoopQueryTransactionSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: TransactionMultiplicity;
  /** Query operations issued for each workload iteration at this access site. */
  readonly queriesPerIteration: number;
  /** Stable identity shared by accesses enclosed by the same transaction boundary. */
  readonly boundaryIdentity: string;
  /** Fixed number of iterations per transaction, or null when unresolved. */
  readonly groupSize: number | null;
  /** Declared begin/commit round trips per transaction boundary. */
  readonly beginRoundTrips: number | null;
  readonly commitRoundTrips: number | null;
  readonly nesting: 'known' | 'unknown';
  readonly ambientTransaction: boolean;
}

export interface LoopQueryTransactionSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryTransactionSite[];
}

export interface LoopQueryTransactionAmplificationInput {
  readonly before: LoopQueryTransactionSnapshot;
  readonly after: LoopQueryTransactionSnapshot;
  readonly iterationCount: number | null;
}

interface SourceSite {
  readonly file: string;
  readonly line: number;
}

export type LoopQueryTransactionDiagnostic =
  | {
      readonly code: 'transaction-overhead-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: SourceSite & {
        readonly queryCount: number;
        readonly transactionCount: number;
        readonly beginRoundTrips: number;
        readonly commitRoundTrips: number;
      };
      readonly after: SourceSite & {
        readonly queryCount: number;
        readonly transactionCount: number;
        readonly beginRoundTrips: number;
        readonly commitRoundTrips: number;
      };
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
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}
function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function key(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}
function safeNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function safePositive(value: unknown): value is number {
  return safeNonNegative(value) && value >= 1;
}
interface Normalized {
  readonly sites: Map<string, LoopQueryTransactionSite>;
}
function normalize(snapshot: LoopQueryTransactionSnapshot): Normalized {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.sites)
  )
    throw new Error('invalid loop query transaction inventory');
  if (snapshot.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query transaction inventory');
  const sites = new Map<string, LoopQueryTransactionSite>();
  const names = new Map<string, string>();
  const boundaries = new Map<string, string>();
  for (const site of snapshot.sites) {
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
      !['unknown', 'single', 'repeated'].includes(site.multiplicity) ||
      !safeNonNegative(site.queriesPerIteration) ||
      !validText(site.boundaryIdentity, 512) ||
      (site.groupSize !== null && !safePositive(site.groupSize)) ||
      (site.beginRoundTrips !== null && !safeNonNegative(site.beginRoundTrips)) ||
      (site.commitRoundTrips !== null && !safeNonNegative(site.commitRoundTrips)) ||
      !['known', 'unknown'].includes(site.nesting) ||
      typeof site.ambientTransaction !== 'boolean'
    )
      throw new Error('invalid loop query transaction site');
    const id = key(site.functionIdentity, site.siteIdentity);
    if (sites.has(id)) throw new Error('duplicate loop query transaction site');
    const priorName = names.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query transaction function identity');
    names.set(site.functionIdentity, site.functionName);
    const boundary = JSON.stringify([
      site.groupSize,
      site.beginRoundTrips,
      site.commitRoundTrips,
      site.nesting,
      site.ambientTransaction,
    ]);
    const priorBoundary = boundaries.get(site.boundaryIdentity);
    if (priorBoundary !== undefined && priorBoundary !== boundary)
      throw new Error('contradictory shared transaction boundary');
    boundaries.set(site.boundaryIdentity, boundary);
    sites.set(id, { ...site });
  }
  return { sites };
}
function ceilGroups(iterations: number, groupSize: number): number {
  return Math.floor(iterations / groupSize) + (iterations % groupSize === 0 ? 0 : 1);
}
interface Counts {
  queryCount: number;
  transactionCount: number;
  beginRoundTrips: number;
  commitRoundTrips: number;
}
function counts(sites: readonly LoopQueryTransactionSite[], iterations: number): Counts | null {
  let queryCount = 0;
  const boundaries = new Map<string, LoopQueryTransactionSite>();
  for (const site of sites) {
    const queryIncrement = site.queriesPerIteration * iterations;
    if (!Number.isSafeInteger(queryIncrement) || !Number.isSafeInteger(queryCount + queryIncrement))
      return null;
    queryCount += queryIncrement;
    if (site.multiplicity === 'repeated') boundaries.set(site.boundaryIdentity, site);
  }
  let transactionCount = 0,
    beginRoundTrips = 0,
    commitRoundTrips = 0;
  for (const site of boundaries.values()) {
    if (
      site.groupSize === null ||
      site.beginRoundTrips === null ||
      site.commitRoundTrips === null ||
      site.nesting !== 'known' ||
      site.ambientTransaction
    )
      return null;
    const transactions = ceilGroups(iterations, site.groupSize);
    const begins = transactions * site.beginRoundTrips;
    const commits = transactions * site.commitRoundTrips;
    if (
      ![
        transactions,
        begins,
        commits,
        transactionCount + transactions,
        beginRoundTrips + begins,
        commitRoundTrips + commits,
      ].every(Number.isSafeInteger)
    )
      return null;
    transactionCount += transactions;
    beginRoundTrips += begins;
    commitRoundTrips += commits;
  }
  return { queryCount, transactionCount, beginRoundTrips, commitRoundTrips };
}

/** Compares complete observations for one explicit workload shared by both revisions. */
export function compareLoopQueryTransactionAmplification(
  input: LoopQueryTransactionAmplificationInput,
): {
  readonly validatorVersion: typeof LOOP_QUERY_TRANSACTION_AMPLIFICATION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryTransactionDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query transaction input');
  if (input.iterationCount !== null && !safeNonNegative(input.iterationCount))
    throw new Error('invalid loop query transaction iteration count');
  const before = normalize(input.before),
    after = normalize(input.after);
  const inconclusive = () => ({
    validatorVersion:
      LOOP_QUERY_TRANSACTION_AMPLIFICATION_VERSION as typeof LOOP_QUERY_TRANSACTION_AMPLIFICATION_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.before.complete || !input.after.complete || input.iterationCount === null)
    return inconclusive();
  const keys = [...new Set([...before.sites.keys(), ...after.sites.keys()])].sort();
  const paired: { previous: LoopQueryTransactionSite; current: LoopQueryTransactionSite }[] = [];
  for (const id of keys) {
    const previous = before.sites.get(id),
      current = after.sites.get(id);
    if (
      !previous ||
      !current ||
      previous.multiplicity !== 'repeated' ||
      current.multiplicity !== 'repeated'
    )
      continue;
    paired.push({ previous, current });
  }
  const prevCounts = counts(
    paired.map(({ previous }) => previous),
    input.iterationCount,
  );
  const currCounts = counts(
    paired.map(({ current }) => current),
    input.iterationCount,
  );
  if (!prevCounts || !currCounts) return inconclusive();
  const diagnostics: LoopQueryTransactionDiagnostic[] = [];
  if (
    currCounts.transactionCount > prevCounts.transactionCount ||
    currCounts.beginRoundTrips > prevCounts.beginRoundTrips ||
    currCounts.commitRoundTrips > prevCounts.commitRoundTrips
  ) {
    const first = paired.find(({ previous, current }) => {
      if (previous.boundaryIdentity === current.boundaryIdentity) {
        const beforeTransactions = ceilGroups(input.iterationCount!, previous.groupSize!);
        const afterTransactions = ceilGroups(input.iterationCount!, current.groupSize!);
        return (
          afterTransactions > beforeTransactions ||
          afterTransactions * current.beginRoundTrips! >
            beforeTransactions * previous.beginRoundTrips! ||
          afterTransactions * current.commitRoundTrips! >
            beforeTransactions * previous.commitRoundTrips!
        );
      }
      return true;
    });
    if (first)
      diagnostics.push({
        code: 'transaction-overhead-increased',
        functionIdentity: first.current.functionIdentity,
        siteIdentity: first.current.siteIdentity,
        functionName: first.current.functionName,
        before: { file: first.previous.file, line: first.previous.line, ...prevCounts },
        after: { file: first.current.file, line: first.current.line, ...currCounts },
        evidenceLevel: 'model_inferred',
      });
  }
  return {
    validatorVersion: LOOP_QUERY_TRANSACTION_AMPLIFICATION_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}

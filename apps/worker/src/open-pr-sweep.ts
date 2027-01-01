/** Trusted inventory adapters must enumerate all pages and enforce installation access. */
export interface SweepInstallation {
  readonly tenantId: string;
  readonly installationId: string;
}

export interface SweepHead {
  readonly repositoryId: string;
  readonly pullNumber: number;
  readonly headSha: string;
}

export interface InstallationPage {
  readonly installations: readonly SweepInstallation[];
  readonly next: string | null;
}

export interface RepositoryPage {
  readonly installationId: string;
  readonly repositories: readonly { readonly repositoryId: string }[];
  readonly next: string | null;
}

export interface OpenHeadPage {
  readonly repositoryId: string;
  readonly heads: readonly Omit<SweepHead, 'repositoryId'>[];
  readonly next: string | null;
}

export interface OpenPrSweepPorts {
  /** Optional page readers; when supplied, all three form the trusted inventory. */
  installationPage?(after: string | null): Promise<InstallationPage>;
  repositoryPage?(installation: SweepInstallation, after: string | null): Promise<RepositoryPage>;
  openHeadPage?(
    installation: SweepInstallation,
    repositoryId: string,
    after: string | null,
  ): Promise<OpenHeadPage>;
  /** Legacy injected iterators remain supported for existing offline callers. */
  installations?(): AsyncIterable<SweepInstallation>;
  openHeads?(installation: SweepInstallation): AsyncIterable<SweepHead>;
  /** Optional maximum pages read per paged listing; omitted leaves paging unbounded. */
  maxPagesPerListing?: number;
  /** Must atomically reuse webhook admission and durably enqueue any newly admitted work. */
  enqueue(installation: SweepInstallation, head: SweepHead): Promise<'admitted' | 'reused'>;
}

export interface SweepResult {
  admitted: number;
  reused: number;
  failed: number;
}

function isUnpaddedBinding(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function continuation(next: unknown, seen: Set<string>): string | null {
  if (next === null) return null;
  if (typeof next !== 'string' || next.length === 0 || seen.has(next))
    throw new Error('Invalid or repeated continuation');
  seen.add(next);
  return next;
}

function snapshotPageRows<TRaw, TRow>(
  rawRows: unknown,
  own: (row: TRaw) => TRow,
): (TRow | { error: true })[] {
  if (!Array.isArray(rawRows)) throw new Error('Invalid page container');
  const length = rawRows.length;
  const rows: (TRow | { error: true })[] = [];
  for (let index = 0; index < length; index++) {
    try {
      if (!Object.hasOwn(rawRows, index)) throw new Error('Missing page row');
      rows.push(own(rawRows[index] as TRaw));
    } catch {
      rows.push({ error: true });
    }
  }
  return rows;
}

function validatePageBudget(maxPagesPerListing: unknown): number | undefined {
  if (maxPagesPerListing === undefined) return undefined;
  if (
    typeof maxPagesPerListing !== 'number' ||
    !Number.isSafeInteger(maxPagesPerListing) ||
    maxPagesPerListing < 1
  ) {
    throw new Error('Invalid page budget');
  }
  return maxPagesPerListing;
}

function assertPageBudget(
  next: string | null,
  pagesRead: number,
  maxPagesPerListing: number | undefined,
): void {
  if (next !== null && maxPagesPerListing !== undefined && pagesRead >= maxPagesPerListing) {
    throw new Error('Page budget exceeded');
  }
}

type RunPorts =
  | {
      readonly mode: 'paged';
      readonly receiver: OpenPrSweepPorts;
      readonly installationPage: NonNullable<OpenPrSweepPorts['installationPage']>;
      readonly repositoryPage: NonNullable<OpenPrSweepPorts['repositoryPage']>;
      readonly openHeadPage: NonNullable<OpenPrSweepPorts['openHeadPage']>;
      readonly enqueue: OpenPrSweepPorts['enqueue'];
    }
  | {
      readonly mode: 'legacy';
      readonly receiver: OpenPrSweepPorts;
      readonly installations: OpenPrSweepPorts['installations'];
      readonly openHeads: OpenPrSweepPorts['openHeads'];
      readonly enqueue: OpenPrSweepPorts['enqueue'];
    };

function captureRunPorts(ports: OpenPrSweepPorts): RunPorts | null {
  const installationPage = ports.installationPage;
  const repositoryPage = ports.repositoryPage;
  const openHeadPage = ports.openHeadPage;
  if (
    installationPage !== undefined &&
    repositoryPage !== undefined &&
    openHeadPage !== undefined
  ) {
    return {
      mode: 'paged',
      receiver: ports,
      installationPage,
      repositoryPage,
      openHeadPage,
      enqueue: ports.enqueue,
    };
  }
  if (
    installationPage !== undefined ||
    repositoryPage !== undefined ||
    openHeadPage !== undefined
  ) {
    return null;
  }
  return {
    mode: 'legacy',
    receiver: ports,
    installations: ports.installations,
    openHeads: ports.openHeads,
    enqueue: ports.enqueue,
  };
}

async function* installations(
  runPorts: RunPorts,
  maxPagesPerListing: number | undefined,
): AsyncGenerator<
  | {
      installation: SweepInstallation;
      repositoryId: string;
    }
  | { error: true }
> {
  if (runPorts.mode === 'legacy') {
    if (!runPorts.installations) throw new Error('Installation page reader is unavailable');
    for await (const source of runPorts.installations.call(runPorts.receiver)) {
      try {
        const installation = Object.freeze({
          tenantId: source.tenantId,
          installationId: source.installationId,
        });
        if (
          !isUnpaddedBinding(installation.tenantId) ||
          !isUnpaddedBinding(installation.installationId)
        )
          throw new Error('Invalid sweep binding');
        yield { installation, repositoryId: '' };
      } catch {
        yield { error: true };
      }
    }
    return;
  }
  let after: string | null = null;
  let pagesRead = 0;
  const installationCursors = new Set<string>();
  do {
    const page = await runPorts.installationPage.call(runPorts.receiver, after);
    pagesRead++;
    const rawInstallations = page.installations;
    const next = continuation(page.next, installationCursors);
    const rows = snapshotPageRows<SweepInstallation, SweepInstallation>(rawInstallations, (row) => {
      const installation = Object.freeze({
        tenantId: row.tenantId,
        installationId: row.installationId,
      });
      if (
        !isUnpaddedBinding(installation.tenantId) ||
        !isUnpaddedBinding(installation.installationId)
      )
        throw new Error('Invalid sweep binding');
      return installation;
    });
    for (const installation of rows) {
      if ('error' in installation) {
        yield { error: true };
        continue;
      }
      try {
        let repositoryAfter: string | null = null;
        let repositoryPagesRead = 0;
        const repositoryCursors = new Set<string>();
        do {
          const repositoryPage = await runPorts.repositoryPage.call(
            runPorts.receiver,
            installation,
            repositoryAfter,
          );
          repositoryPagesRead++;
          const scope = repositoryPage.installationId;
          const rawRepositories = repositoryPage.repositories;
          const repositoryNext = continuation(repositoryPage.next, repositoryCursors);
          if (scope !== installation.installationId)
            throw new Error('Inconsistent repository page');
          const repositories = snapshotPageRows<{ readonly repositoryId: string }, string>(
            rawRepositories,
            (repository) => {
              const repositoryId = repository.repositoryId;
              if (!isUnpaddedBinding(repositoryId)) throw new Error('Invalid sweep binding');
              return repositoryId;
            },
          );
          for (const repositoryId of repositories) {
            if (typeof repositoryId !== 'string') {
              yield { error: true };
              continue;
            }
            yield { installation, repositoryId };
          }
          assertPageBudget(repositoryNext, repositoryPagesRead, maxPagesPerListing);
          repositoryAfter = repositoryNext;
        } while (repositoryAfter !== null);
      } catch {
        yield { error: true };
      }
    }
    assertPageBudget(next, pagesRead, maxPagesPerListing);
    after = next;
  } while (after !== null);
}

async function* openHeads(
  runPorts: RunPorts,
  installation: SweepInstallation,
  repositoryId: string,
  maxPagesPerListing: number | undefined,
): AsyncGenerator<SweepHead | { error: true }> {
  if (runPorts.mode === 'legacy') {
    if (!runPorts.openHeads) throw new Error('Open-head page reader is unavailable');
    for await (const source of runPorts.openHeads.call(runPorts.receiver, installation)) {
      try {
        yield Object.freeze({
          repositoryId: source.repositoryId,
          pullNumber: source.pullNumber,
          headSha: source.headSha,
        });
      } catch {
        yield { error: true };
      }
    }
    return;
  }
  let after: string | null = null;
  let pagesRead = 0;
  const cursors = new Set<string>();
  do {
    const page = await runPorts.openHeadPage.call(
      runPorts.receiver,
      installation,
      repositoryId,
      after,
    );
    pagesRead++;
    const scope = page.repositoryId;
    const rawHeads = page.heads;
    const next = continuation(page.next, cursors);
    if (scope !== repositoryId) throw new Error('Inconsistent open-head page');
    const rows = snapshotPageRows<Omit<SweepHead, 'repositoryId'>, SweepHead>(rawHeads, (head) =>
      Object.freeze({
        repositoryId,
        pullNumber: head.pullNumber,
        headSha: head.headSha,
      }),
    );
    for (const row of rows) yield row;
    assertPageBudget(next, pagesRead, maxPagesPerListing);
    after = next;
  } while (after !== null);
}

/** Process sequentially; a failed inventory or head is retried on a later sweep. */
export function createOpenPrSweep(ports: OpenPrSweepPorts) {
  const maxPagesPerListing = validatePageBudget(ports.maxPagesPerListing);
  let running = false;
  let scheduledRun = false;
  async function run(): Promise<SweepResult> {
    if (running) throw new Error('Sweep already running');
    running = true;
    const result: SweepResult = { admitted: 0, reused: 0, failed: 0 };
    try {
      let runPorts: RunPorts | null;
      try {
        runPorts = captureRunPorts(ports);
      } catch {
        // Port accessors are part of inventory selection. Treat a failed snapshot
        // as one incomplete sweep before any reader or admission can run.
        result.failed++;
        return result;
      }
      if (runPorts === null) {
        result.failed++;
        return result;
      }
      try {
        for await (const entry of installations(runPorts, maxPagesPerListing)) {
          if ('error' in entry) {
            result.failed++;
            continue;
          }
          const { installation, repositoryId } = entry;
          try {
            for await (const head of openHeads(
              runPorts,
              installation,
              repositoryId,
              maxPagesPerListing,
            )) {
              if ('error' in head) {
                result.failed++;
                continue;
              }
              try {
                if (
                  !isUnpaddedBinding(head.repositoryId) ||
                  !Number.isSafeInteger(head.pullNumber) ||
                  head.pullNumber < 1 ||
                  typeof head.headSha !== 'string' ||
                  !/^[0-9a-f]{40}$/.test(head.headSha)
                )
                  throw new Error('Invalid sweep binding');
                const status = await runPorts.enqueue.call(runPorts.receiver, installation, head);
                if (status === 'admitted') result.admitted++;
                else if (status === 'reused') result.reused++;
                else result.failed++;
              } catch {
                result.failed++;
              }
            }
          } catch {
            result.failed++;
          }
        }
      } catch {
        result.failed++;
      }
      return result;
    } finally {
      running = false;
    }
  }
  return Object.freeze({
    run,
    schedule(
      intervalMs: number,
      report: (result: SweepResult) => void | Promise<void>,
      onReportError: (result: SweepResult, error: unknown) => void | Promise<void>,
    ): () => void {
      if (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 2_147_483_647)
        throw new Error('Invalid sweep interval');
      const timer = setInterval(() => {
        if (running || scheduledRun) return;
        scheduledRun = true;
        void (async () => {
          try {
            const result = await run();
            try {
              await report({ ...result });
            } catch (error) {
              await onReportError({ ...result }, error);
            }
          } catch {
            try {
              console.error('Open PR sweep report and fallback handler both failed');
            } catch {
              // A diagnostic failure must leave the timer running.
            }
          } finally {
            scheduledRun = false;
          }
        })();
      }, intervalMs);
      return () => clearInterval(timer);
    },
  });
}

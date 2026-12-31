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
  const rows: (TRow | { error: true })[] = [];
  for (let index = 0; index < rawRows.length; index++) {
    try {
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

type BoundSweepPorts =
  | {
      readonly mode: 'paged';
      installationPage(after: string | null): Promise<InstallationPage>;
      repositoryPage(
        installation: SweepInstallation,
        after: string | null,
      ): Promise<RepositoryPage>;
      openHeadPage(
        installation: SweepInstallation,
        repositoryId: string,
        after: string | null,
      ): Promise<OpenHeadPage>;
      enqueue(installation: SweepInstallation, head: SweepHead): Promise<'admitted' | 'reused'>;
    }
  | {
      readonly mode: 'legacy';
      installations(): AsyncIterable<SweepInstallation>;
      openHeads(installation: SweepInstallation): AsyncIterable<SweepHead>;
      enqueue(installation: SweepInstallation, head: SweepHead): Promise<'admitted' | 'reused'>;
    };

function bindRunPorts(ports: OpenPrSweepPorts): BoundSweepPorts {
  const installationPage = ports.installationPage;
  const repositoryPage = ports.repositoryPage;
  const openHeadPage = ports.openHeadPage;
  const pageReaderCount = [installationPage, repositoryPage, openHeadPage].filter(
    (reader) => reader !== undefined,
  ).length;
  if (pageReaderCount !== 0 && pageReaderCount !== 3) {
    throw new Error('Partial paged inventory');
  }
  if (pageReaderCount === 3) {
    if (
      typeof installationPage !== 'function' ||
      typeof repositoryPage !== 'function' ||
      typeof openHeadPage !== 'function'
    ) {
      throw new Error('Paged inventory readers must be callable');
    }
    const enqueue = ports.enqueue;
    if (typeof enqueue !== 'function') {
      throw new Error('Sweep enqueue callback is unavailable');
    }
    return {
      mode: 'paged',
      installationPage: (after) => Reflect.apply(installationPage, ports, [after]),
      repositoryPage: (installation, after) =>
        Reflect.apply(repositoryPage, ports, [installation, after]),
      openHeadPage: (installation, repositoryId, after) =>
        Reflect.apply(openHeadPage, ports, [installation, repositoryId, after]),
      enqueue: (installation, head) => Reflect.apply(enqueue, ports, [installation, head]),
    };
  }
  const legacyInstallations = ports.installations;
  const legacyOpenHeads = ports.openHeads;
  if (typeof legacyInstallations !== 'function' || typeof legacyOpenHeads !== 'function') {
    throw new Error('Legacy inventory readers must be callable');
  }
  const enqueue = ports.enqueue;
  if (typeof enqueue !== 'function') {
    throw new Error('Sweep enqueue callback is unavailable');
  }
  return {
    mode: 'legacy',
    installations: () => Reflect.apply(legacyInstallations, ports, []),
    openHeads: (installation) => Reflect.apply(legacyOpenHeads, ports, [installation]),
    enqueue: (installation, head) => Reflect.apply(enqueue, ports, [installation, head]),
  };
}

async function* installations(
  ports: BoundSweepPorts,
  maxPagesPerListing: number | undefined,
): AsyncGenerator<
  | {
      installation: SweepInstallation;
      repositoryId: string;
    }
  | { error: true }
> {
  if (ports.mode === 'legacy') {
    for await (const source of ports.installations()) {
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
    const page = await ports.installationPage(after);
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
          const repositoryPage = await ports.repositoryPage(installation, repositoryAfter);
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
  ports: BoundSweepPorts,
  installation: SweepInstallation,
  repositoryId: string,
  maxPagesPerListing: number | undefined,
): AsyncGenerator<SweepHead | { error: true }> {
  if (ports.mode === 'legacy') {
    for await (const source of ports.openHeads(installation)) {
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
    const page = await ports.openHeadPage(installation, repositoryId, after);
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
  async function run(): Promise<SweepResult> {
    if (running) throw new Error('Sweep already running');
    running = true;
    const result: SweepResult = { admitted: 0, reused: 0, failed: 0 };
    try {
      try {
        const runPorts = bindRunPorts(ports);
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
                const status = await runPorts.enqueue(installation, head);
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
      let scheduledRun = false;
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

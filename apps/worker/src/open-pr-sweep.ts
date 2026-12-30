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

export interface OpenPrSweepPorts {
  installations(): AsyncIterable<SweepInstallation>;
  openHeads(installation: SweepInstallation): AsyncIterable<SweepHead>;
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

/** Process sequentially; a failed inventory or head is retried on a later sweep. */
export function createOpenPrSweep(ports: OpenPrSweepPorts) {
  let running = false;
  async function run(): Promise<SweepResult> {
    if (running) throw new Error('Sweep already running');
    running = true;
    const result: SweepResult = { admitted: 0, reused: 0, failed: 0 };
    try {
      try {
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
            for await (const sourceHead of ports.openHeads(installation)) {
              try {
                const head = Object.freeze({
                  repositoryId: sourceHead.repositoryId,
                  pullNumber: sourceHead.pullNumber,
                  headSha: sourceHead.headSha,
                });
                if (
                  !isUnpaddedBinding(head.repositoryId) ||
                  !Number.isSafeInteger(head.pullNumber) ||
                  head.pullNumber < 1 ||
                  typeof head.headSha !== 'string' ||
                  !/^[0-9a-f]{40}$/.test(head.headSha)
                )
                  throw new Error('Invalid sweep binding');
                const status = await ports.enqueue(installation, head);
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
        if (running) return;
        void run()
          .then(async (result) => {
            try {
              await report(result);
            } catch (error) {
              await onReportError(result, error);
            }
          })
          .catch(() => {
            try {
              console.error('Open PR sweep report and fallback handler both failed');
            } catch {
              // A diagnostic failure must leave the timer running.
            }
          });
      }, intervalMs);
      return () => clearInterval(timer);
    },
  });
}

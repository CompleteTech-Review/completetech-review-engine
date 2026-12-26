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
          const installation = Object.freeze({
            tenantId: source.tenantId,
            installationId: source.installationId,
          });
          try {
            for await (const sourceHead of ports.openHeads(installation)) {
              const head = Object.freeze({
                repositoryId: sourceHead.repositoryId,
                pullNumber: sourceHead.pullNumber,
                headSha: sourceHead.headSha,
              });
              try {
                if (
                  !installation.tenantId ||
                  !installation.installationId ||
                  !head.repositoryId ||
                  !Number.isSafeInteger(head.pullNumber) ||
                  head.pullNumber < 1 ||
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
    schedule(intervalMs: number, report: (result: SweepResult) => void): () => void {
      if (!Number.isSafeInteger(intervalMs) || intervalMs < 1)
        throw new Error('Invalid sweep interval');
      const timer = setInterval(() => {
        if (!running)
          void run()
            .then(report)
            .catch(() => {});
      }, intervalMs);
      timer.unref();
      return () => clearInterval(timer);
    },
  });
}

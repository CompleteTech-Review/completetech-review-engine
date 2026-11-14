export type Reference = { version: 1; id: string };

export class QueueError extends Error {
  constructor(
    readonly operation: string,
    readonly outcome: 'unknown' | 'failed',
    readonly reason: 'aborted' | 'timeout' | 'service' | 'transport',
    readonly serviceName?: string,
    readonly status?: number,
  ) {
    super(`Queue ${operation} ${outcome}: ${reason}`);
    this.name = 'QueueError';
  }
}

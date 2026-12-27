// pgpass's top-level API hides the stream. Pin the helper used for tracked clients.
declare module 'pgpass/lib/helper.js' {
  import type { ReadStream, Stats } from 'node:fs';
  import type { Client } from 'pg';

  export function getFileName(): string;
  export function usePgPass(stats: Stats, file: string): boolean;
  export function getPassword(
    connection: Pick<Client, 'host' | 'port' | 'database' | 'user'>,
    stream: ReadStream,
    callback: (password: string | undefined) => void,
  ): void;
}

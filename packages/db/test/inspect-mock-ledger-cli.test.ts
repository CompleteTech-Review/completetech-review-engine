import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawn } from 'cross-spawn';
import { afterEach, describe, expect, it } from 'vitest';

const run = '12345678-1234-4234-8234-123456789abc';
const diagnostic =
  'Ledger inspection failed. Check the run UUID and local database configuration.\n';

function message(type: string, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(5);
  header.write(type);
  header.writeInt32BE(payload.length + 4, 1);
  return Buffer.concat([header, payload]);
}

// A minimal PostgreSQL wire peer exercises the real pg client and CLI process.
function peer(socket: Socket, disconnect: boolean, onLedgerQuery: () => void): void {
  let buffer = Buffer.alloc(0);
  let startup = true;
  socket.on('error', () => undefined);
  socket.on('data', (data: Buffer) => {
    buffer = Buffer.concat([buffer, data]);
    while (buffer.length >= (startup ? 4 : 5)) {
      const length = buffer.readInt32BE(startup ? 0 : 1);
      const total = length + (startup ? 0 : 1);
      if (buffer.length < total) return;
      const packet = buffer.subarray(0, total);
      buffer = buffer.subarray(total);
      if (startup) {
        startup = false;
        socket.write(
          Buffer.concat([message('R', Buffer.alloc(4)), message('Z', Buffer.from('I'))]),
        );
        continue;
      }
      const type = String.fromCharCode(packet[0]!);
      if (type === 'Q') {
        socket.write(
          Buffer.concat([message('C', Buffer.from('OK\0')), message('Z', Buffer.from('I'))]),
        );
      } else if (type === 'P') {
        if (packet.includes(Buffer.from('FROM usage_events'))) {
          onLedgerQuery();
          if (disconnect) {
            socket.destroy();
            return;
          }
        }
        socket.write(message('1'));
      } else if (type === 'B') socket.write(message('2'));
      else if (type === 'D') socket.write(message('T', Buffer.alloc(2)));
      else if (type === 'E') socket.write(message('C', Buffer.from('SELECT 0\0')));
      else if (type === 'S') socket.write(message('Z', Buffer.from('T')));
    }
  });
}

async function invoke(argument: string, port: number) {
  const docs = readFileSync('../../docs/architecture/mock-ledger.md', 'utf8');
  const command = docs.match(/^(pnpm .*inspect:mock-ledger) <run-uuid>$/m)?.[1];
  if (!command) throw new Error('Documented command missing');
  const [executable, ...args] = command.split(' ');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('PG')),
  );
  const child = spawn(executable!, [...args, argument], {
    cwd: '../..',
    env: { ...env, DATABASE_URL: `postgres://localhost:${port}/fixture`, NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const [code] = await once(child, 'close');
  return { code, stdout, stderr };
}

describe('inspect mock ledger command', () => {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    peer(socket, shouldDisconnect, () => (sawLedgerQuery = true));
  });
  let shouldDisconnect = false;
  let sawLedgerQuery = false;
  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    shouldDisconnect = false;
    sawLedgerQuery = false;
  });
  async function listen() {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    return address.port;
  }

  it('prints only JSON on success', async () => {
    expect(await invoke(run, await listen())).toEqual({ code: 0, stdout: '[]\n', stderr: '' });
  });

  it('ignores inherited PostgreSQL connection settings', async () => {
    const previous = process.env.PGSSLMODE;
    process.env.PGSSLMODE = 'require';
    try {
      expect(await invoke(run, await listen())).toEqual({ code: 0, stdout: '[]\n', stderr: '' });
      expect(sawLedgerQuery).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.PGSSLMODE;
      else process.env.PGSSLMODE = previous;
    }
  });

  it('includes the command guide in the Turbo test inputs', () => {
    const turbo = JSON.parse(readFileSync('../../turbo.json', 'utf8'));
    expect(turbo.tasks['@ctr/db#test'].inputs).toContain(
      '$TURBO_ROOT$/docs/architecture/mock-ledger.md',
    );
  });

  it.each([run, 'argument with spaces'])(
    'passes %s to the platform pnpm shim as one unquoted argument',
    async (argument) => {
      const directory = mkdtempSync(join(tmpdir(), 'ledger-pnpm-'));
      const windows = process.platform === 'win32';
      const shim = join(directory, windows ? 'pnpm.cmd' : 'pnpm');
      writeFileSync(
        shim,
        windows
          ? '@echo off\r\necho %~1\r\necho %~2\r\necho %~3\r\necho %~4\r\necho %~5\r\n'
          : '#!/bin/sh\nprintf "%s\\n" "$@"\n',
      );
      chmodSync(shim, 0o755);
      const previous = process.env.PATH;
      process.env.PATH = `${directory}${delimiter}${previous ?? ''}`;
      try {
        const result = await invoke(argument, 1);
        expect(result.code).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.stdout.replace(/\r\n/g, '\n')).toBe(
          `--silent\n--filter\n@ctr/db\ninspect:mock-ledger\n${argument}\n`,
        );
      } finally {
        if (previous === undefined) delete process.env.PATH;
        else process.env.PATH = previous;
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  it('does not echo a rejected connection URL', async () => {
    expect(await invoke('postgres://example.invalid/private', await listen())).toEqual({
      code: 1,
      stdout: '',
      stderr: diagnostic,
    });
  });

  it('sanitizes a connection loss during the ledger query', async () => {
    shouldDisconnect = true;
    expect(await invoke(run, await listen())).toEqual({ code: 1, stdout: '', stderr: diagnostic });
    expect(sawLedgerQuery).toBe(true);
  });
});

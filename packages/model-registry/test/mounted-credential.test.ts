import { execFile } from 'node:child_process';
import * as filesystem from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountedCredentialResolver } from '../src/mounted-credential.js';
import { RegistryRuntimeError } from '../src/runtime.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof filesystem>();
  return { ...actual, open: vi.fn(actual.open) };
});

const actualFilesystem = await vi.importActual<typeof filesystem>('node:fs/promises');
const run = promisify(execFile);
const REFERENCE = 'vault://synthetic/registry-key';
const SECRET = 'synthetic-secret-never-a-live-key';
const roots: string[] = [];

async function directory(): Promise<string> {
  const root = await filesystem.mkdtemp(join(tmpdir(), 'ctr-registry-secret-'));
  roots.push(root);
  return root;
}

async function secretFile(content: string | Uint8Array = SECRET, mode = 0o600): Promise<string> {
  const path = join(await directory(), 'mounted-secret');
  await filesystem.writeFile(path, content, { mode });
  await filesystem.chmod(path, mode);
  return path;
}

function signal(): AbortSignal {
  return new AbortController().signal;
}

async function sanitizedFailure(
  operation: Promise<unknown>,
  path: string,
  reason = 'credentials_unavailable',
) {
  const error: unknown = await operation.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(RegistryRuntimeError);
  expect(error).toMatchObject({ reason, message: `Registry invocation ${reason}` });
  expect(String(error)).not.toContain(path);
  expect(String(error)).not.toContain(SECRET);
  expect(JSON.stringify(error)).not.toContain(path);
  expect(JSON.stringify(error)).not.toContain(SECRET);
  expect(error).not.toHaveProperty('cause');
}

beforeEach(() => {
  vi.mocked(filesystem.open).mockReset();
  vi.mocked(filesystem.open).mockImplementation(actualFilesystem.open);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    roots.splice(0).map((root) => filesystem.rm(root, { force: true, recursive: true })),
  );
});

describe('mounted credential injection file', () => {
  it('constructs lazily without opening a missing configured file', async () => {
    const path = join(await directory(), 'not-created');
    expect(isAbsolute(path)).toBe(true);
    const resolve = mountedCredentialResolver({ reference: REFERENCE, path });
    expect(filesystem.open).not.toHaveBeenCalled();
    await sanitizedFailure(resolve(REFERENCE, signal()), path);
    expect(filesystem.open).toHaveBeenCalledTimes(1);
  });

  it('reads only when called, so a file injected after construction is available', async () => {
    const path = join(await directory(), 'injected-later');
    const resolve = mountedCredentialResolver({ reference: REFERENCE, path });
    expect(filesystem.open).not.toHaveBeenCalled();
    await filesystem.writeFile(path, SECRET, { mode: 0o600 });
    await expect(resolve(REFERENCE, signal())).resolves.toBe(SECRET);
    expect(filesystem.open).toHaveBeenCalledTimes(1);
  });

  it('rejects a different opaque reference before opening even an existing private file', async () => {
    const path = await secretFile();
    const resolve = mountedCredentialResolver({ reference: REFERENCE, path });
    await sanitizedFailure(resolve('vault://synthetic/not-authorized', signal()), path);
    expect(filesystem.open).not.toHaveBeenCalled();
  });

  it.each([0o600, 0o400])('reads an actual owner-only %s file', async (mode) => {
    const path = await secretFile(SECRET, mode);
    await expect(
      mountedCredentialResolver({ reference: REFERENCE, path })(REFERENCE, signal()),
    ).resolves.toBe(SECRET);
    expect(filesystem.open).toHaveBeenCalledTimes(1);
  });

  it.each(['\n', '\r\n'])('accepts exactly one conventional final newline: %j', async (ending) => {
    const path = await secretFile(`${SECRET}${ending}`);
    await expect(
      mountedCredentialResolver({ reference: REFERENCE, path })(REFERENCE, signal()),
    ).resolves.toBe(SECRET);
  });

  it('accepts exactly 4096 bytes without silently truncating the key', async () => {
    const content = 'a'.repeat(4096);
    const path = await secretFile(content);
    await expect(
      mountedCredentialResolver({ reference: REFERENCE, path })(REFERENCE, signal()),
    ).resolves.toBe(content);
  });

  it('rejects a symlink to an otherwise valid private secret', async () => {
    const target = await secretFile();
    const path = join(await directory(), 'secret-symlink');
    await filesystem.symlink(target, path);
    await sanitizedFailure(
      mountedCredentialResolver({ reference: REFERENCE, path })(REFERENCE, signal()),
      path,
    );
  });

  it.each([0o640, 0o604, 0o660, 0o444, 0o700, 0o200])(
    'rejects file mode %s instead of reading a credential',
    async (mode) => {
      const path = await secretFile(SECRET, mode);
      await sanitizedFailure(
        mountedCredentialResolver({ reference: REFERENCE, path })(REFERENCE, signal()),
        path,
      );
    },
  );

  it('rejects a directory rather than treating it as a secret file', async () => {
    const path = await directory();
    await sanitizedFailure(
      mountedCredentialResolver({ reference: REFERENCE, path })(REFERENCE, signal()),
      path,
    );
  });

  it('rejects a FIFO promptly without hanging its process', async () => {
    const path = join(await directory(), 'not-a-regular-file');
    await run('mkfifo', ['-m', '600', path], { timeout: 1000 });
    const moduleUrl = new URL('../src/mounted-credential.ts', import.meta.url);
    const script = `
      const { mountedCredentialResolver } = await import(process.argv[1]);
      try {
        await mountedCredentialResolver({reference: ${JSON.stringify(REFERENCE)}, path: process.argv[2]})(${JSON.stringify(REFERENCE)}, new AbortController().signal);
        process.exitCode = 2;
      } catch (error) {
        process.stdout.write(JSON.stringify({name: error.name, reason: error.reason, message: error.message}));
      }
    `;
    // A deliberately broken blocking-open implementation must not strand a Vitest worker.
    const result = await run(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', script, moduleUrl.href, path],
      {
        cwd: new URL('..', import.meta.url),
        timeout: 5000,
        maxBuffer: 4096,
      },
    );
    expect(JSON.parse(result.stdout)).toEqual({
      name: 'RegistryRuntimeError',
      reason: 'credentials_unavailable',
      message: 'Registry invocation credentials_unavailable',
    });
    expect(result.stdout).not.toContain(path);
    expect(result.stdout).not.toContain(SECRET);
  }, 7000);

  const invalidContents: [string, string | Uint8Array][] = [
    ['empty', ''],
    ['too short', 'short'],
    ['whitespace-only', ' '.repeat(16)],
    ['leading whitespace', ` ${SECRET}`],
    ['trailing whitespace', `${SECRET} `],
    ['embedded space', 'synthetic key with spaces'],
    ['embedded newline', `${SECRET}\n${SECRET}`],
    ['two final newlines', `${SECRET}\n\n`],
    ['unpaired final carriage return', `${SECRET}\r`],
    ['final Unicode line separator', `${SECRET}\u2028`],
    ['tab', `${SECRET}\t`],
    ['NUL', `${SECRET}\0`],
    [
      'invalid UTF-8',
      Buffer.from([0x73, 0x79, 0x6e, 0x74, 0x68, 0xc3, 0x28, 0x65, 0x74, 0x69, 0x63]),
    ],
    ['non-ASCII UTF-8', 'synthetic-é-key'],
    ['oversized', 'a'.repeat(4097)],
  ];

  it.each(invalidContents)(
    'rejects %s content with a fixed sanitized error',
    async (_name, content) => {
      const path = await secretFile(content);
      await sanitizedFailure(
        mountedCredentialResolver({ reference: REFERENCE, path })(REFERENCE, signal()),
        path,
      );
    },
  );

  it('checks an already aborted signal before opening the configured file', async () => {
    const path = await secretFile();
    const controller = new AbortController();
    controller.abort();
    await sanitizedFailure(
      mountedCredentialResolver({ reference: REFERENCE, path })(REFERENCE, controller.signal),
      path,
      'cancelled',
    );
    expect(filesystem.open).not.toHaveBeenCalled();
  });

  it('does not return success if cancellation arrives immediately after an actual read', async () => {
    const path = await secretFile();
    const controller = new AbortController();
    let readCalls = 0;
    let opened: Awaited<ReturnType<typeof actualFilesystem.open>> | undefined;
    vi.mocked(filesystem.open).mockImplementationOnce(async (filePath, flags, mode) => {
      const file = await actualFilesystem.open(filePath, flags, mode);
      opened = file;
      const read = file.read.bind(file);
      vi.spyOn(file, 'read').mockImplementation(async (...parameters) => {
        const result = await Reflect.apply(read, file, parameters);
        readCalls += 1;
        controller.abort();
        return result;
      });
      return file;
    });
    await sanitizedFailure(
      mountedCredentialResolver({ reference: REFERENCE, path })(REFERENCE, controller.signal),
      path,
      'cancelled',
    );
    expect(readCalls).toBe(1);
    await expect(opened!.stat()).rejects.toMatchObject({ code: 'EBADF' });
  });

  it('closes the real file and clears its temporary byte buffer after successful resolution', async () => {
    const path = await secretFile();
    let opened: Awaited<ReturnType<typeof actualFilesystem.open>> | undefined;
    let bytes: Buffer | undefined;
    vi.mocked(filesystem.open).mockImplementationOnce(async (filePath, flags, mode) => {
      const file = await actualFilesystem.open(filePath, flags, mode);
      opened = file;
      const read = file.read.bind(file);
      vi.spyOn(file, 'read').mockImplementation(async (...parameters) => {
        if (Buffer.isBuffer(parameters[0])) bytes = parameters[0];
        return Reflect.apply(read, file, parameters);
      });
      return file;
    });
    await expect(
      mountedCredentialResolver({ reference: REFERENCE, path })(REFERENCE, signal()),
    ).resolves.toBe(SECRET);
    expect(bytes).toBeDefined();
    expect(bytes!.every((value) => value === 0)).toBe(true);
    await expect(opened!.stat()).rejects.toMatchObject({ code: 'EBADF' });
  });

  it('redacts a close failure even after reading a valid credential from the real file', async () => {
    const path = await secretFile();
    let closed = false;
    vi.mocked(filesystem.open).mockImplementationOnce(async (filePath, flags, mode) => {
      const file = await actualFilesystem.open(filePath, flags, mode);
      const close = file.close.bind(file);
      vi.spyOn(file, 'close').mockImplementationOnce(async () => {
        await close();
        closed = true;
        throw new Error(`${SECRET} from ${path}`);
      });
      return file;
    });
    await sanitizedFailure(
      mountedCredentialResolver({ reference: REFERENCE, path })(REFERENCE, signal()),
      path,
    );
    expect(closed).toBe(true);
  });

  it.each(['', 'relative/secret', './secret', '../secret', '/absolute/with\0nul'])(
    'rejects invalid configured path %j without opening it',
    (path) => {
      expect(() => mountedCredentialResolver({ reference: REFERENCE, path })).toThrow(
        RegistryRuntimeError,
      );
      expect(filesystem.open).not.toHaveBeenCalled();
    },
  );

  it.each([
    '',
    'not-a-vault-reference',
    'vault://',
    'vault://synthetic/key?query',
    'vault://synthetic/key\n',
    'vault://synthetic/key\r',
  ])('rejects invalid configured reference %j without opening any file', (reference) => {
    expect(() => mountedCredentialResolver({ reference, path: '/synthetic/not-opened' })).toThrow(
      RegistryRuntimeError,
    );
    expect(filesystem.open).not.toHaveBeenCalled();
  });
});

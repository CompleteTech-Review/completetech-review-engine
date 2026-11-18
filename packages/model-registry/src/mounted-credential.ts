import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import process from 'node:process';
import { RegistryRuntimeError } from './runtime-error.js';

/** A trusted deployment maps one opaque reference to one secret injection file. */
export function mountedCredentialResolver(configuration: {
  readonly reference: string;
  readonly path: string;
}): (reference: string, signal: AbortSignal) => Promise<string> {
  const { reference: approvedReference, path } = configuration;
  if (
    !/^vault:\/\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(approvedReference) ||
    typeof path !== 'string' ||
    !isAbsolute(path) ||
    path.includes(String.fromCharCode(0))
  )
    throw new RegistryRuntimeError('credentials_unavailable');
  return async (reference, signal) => {
    const active = () => {
      if (signal.aborted) throw new RegistryRuntimeError('cancelled');
    };
    active();
    if (reference !== approvedReference) throw new RegistryRuntimeError('credentials_unavailable');
    const bytes = Buffer.alloc(4097);
    let file: Awaited<ReturnType<typeof open>> | undefined;
    let credential: string | undefined;
    let failed = false;
    try {
      active();
      file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      active();
      const information = await file.stat();
      if (
        !information.isFile() ||
        typeof process.getuid !== 'function' ||
        information.uid !== process.getuid() ||
        (information.mode & 0o177) !== 0 ||
        (information.mode & 0o400) === 0 ||
        information.size > 4096
      )
        throw new RegistryRuntimeError('credentials_unavailable');
      let length = 0;
      while (length < bytes.length) {
        active();
        const chunk = await file.read(bytes, length, bytes.length - length, length);
        active();
        if (chunk.bytesRead === 0) break;
        length += chunk.bytesRead;
      }
      if (length > 4096) throw new RegistryRuntimeError('credentials_unavailable');
      credential = new TextDecoder('utf-8', { fatal: true })
        .decode(bytes.subarray(0, length))
        .replace(/\r?\n$/u, '');
      if (!/^[\x21-\x7e]{8,4096}$/u.test(credential))
        throw new RegistryRuntimeError('credentials_unavailable');
      active();
    } catch {
      failed = true;
    } finally {
      bytes.fill(0);
      try {
        await file?.close();
      } catch {
        failed = true;
      }
    }
    active();
    if (failed || credential === undefined)
      throw new RegistryRuntimeError('credentials_unavailable');
    return credential;
  };
}

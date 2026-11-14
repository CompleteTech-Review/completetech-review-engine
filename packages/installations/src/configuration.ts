import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export class InstallationConfigurationError extends Error {
  constructor() {
    super('Installation reconciliation configuration unavailable');
    this.name = 'InstallationConfigurationError';
  }
}

export type InstallationConfiguration = Readonly<{
  databaseUrl: string;
  schema: string;
  app: 'review' | 'planner';
  clientId: string;
  privateKeyPath: string;
}>;

export async function readInstallationConfiguration(
  path: string,
): Promise<InstallationConfiguration> {
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 4096)
    throw new InstallationConfigurationError();
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.size < 1 ||
      info.size > 16384 ||
      (info.mode & 0o077) !== 0 ||
      info.uid !== process.getuid?.()
    )
      throw new InstallationConfigurationError();
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== info.size) throw new InstallationConfigurationError();
    const value: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead)),
    );
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new InstallationConfigurationError();
    const v = value as Record<string, unknown>;
    if (
      Object.keys(v).sort().join(',') !== 'app,clientId,databaseUrl,privateKeyPath,schema' ||
      (v.app !== 'review' && v.app !== 'planner') ||
      typeof v.clientId !== 'string' ||
      !/^[A-Za-z0-9_.]{1,128}$/.test(v.clientId) ||
      typeof v.privateKeyPath !== 'string' ||
      !v.privateKeyPath.startsWith('/') ||
      v.privateKeyPath.length > 4096 ||
      typeof v.schema !== 'string' ||
      !/^[a-z_][a-z0-9_]{0,62}$/.test(v.schema) ||
      typeof v.databaseUrl !== 'string' ||
      v.databaseUrl.length > 4096 ||
      !/^postgres(?:ql)?:\/\//.test(v.databaseUrl)
    )
      throw new InstallationConfigurationError();
    const url = new URL(v.databaseUrl);
    if (!url.hostname || !url.username || url.hash) throw new InstallationConfigurationError();
    return Object.freeze({
      app: v.app,
      clientId: v.clientId,
      privateKeyPath: v.privateKeyPath,
      schema: v.schema,
      databaseUrl: v.databaseUrl,
    });
  } catch {
    throw new InstallationConfigurationError();
  } finally {
    await file?.close().catch(() => {});
  }
}

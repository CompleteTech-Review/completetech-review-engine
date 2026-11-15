import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

export class PlannerConfigurationError extends Error {
  constructor() {
    super('Planner configuration unavailable');
    this.name = 'PlannerConfigurationError';
  }
}

export interface PlannerConfiguration {
  readonly tenantId: string;
  readonly databaseUrl: string;
  readonly databaseSchema: string;
  readonly plannerWrites: false;
}

/** Bounded descriptor reads avoid trusting a pre-read stat across replacement. */
export async function readPlannerFile(
  path: string,
  limit: number,
  privateFile: boolean,
): Promise<string> {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new PlannerConfigurationError();
  let descriptor;
  try {
    descriptor = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await descriptor.stat();
    if (
      !stat.isFile() ||
      stat.size < 1 ||
      stat.size > limit ||
      (privateFile && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()))
    )
      throw new PlannerConfigurationError();
    const bytes = Buffer.alloc(limit + 1);
    let length = 0;
    while (length <= limit) {
      const result = await descriptor.read(bytes, length, bytes.length - length, null);
      if (result.bytesRead === 0) break;
      length += result.bytesRead;
    }
    if (length > limit) throw new PlannerConfigurationError();
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
  } catch {
    throw new PlannerConfigurationError();
  } finally {
    await descriptor?.close().catch(() => {});
  }
}

export function parsePlannerConfiguration(text: string): PlannerConfiguration {
  try {
    if (Buffer.byteLength(text, 'utf8') > 16384) throw new Error();
    const input = JSON.parse(text) as Record<string, unknown>;
    if (
      !input ||
      Array.isArray(input) ||
      typeof input !== 'object' ||
      Object.keys(input).sort().join(',') !== 'databaseSchema,databaseUrl,plannerWrites,tenantId' ||
      input.plannerWrites !== false ||
      typeof input.tenantId !== 'string' ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(input.tenantId) ||
      typeof input.databaseSchema !== 'string' ||
      !/^[a-z_][a-z0-9_]{0,62}$/.test(input.databaseSchema) ||
      typeof input.databaseUrl !== 'string' ||
      input.databaseUrl.length > 4096 ||
      Array.from(input.databaseUrl).some((character) => {
        const point = character.codePointAt(0)!;
        return point <= 32 || point === 127;
      })
    )
      throw new Error();
    const database = new URL(input.databaseUrl);
    if (
      !['postgres:', 'postgresql:'].includes(database.protocol) ||
      !database.hostname ||
      database.hash ||
      !database.pathname ||
      database.pathname === '/'
    )
      throw new Error();
    return Object.freeze({
      tenantId: input.tenantId,
      databaseUrl: input.databaseUrl,
      databaseSchema: input.databaseSchema,
      plannerWrites: false,
    });
  } catch {
    throw new PlannerConfigurationError();
  }
}

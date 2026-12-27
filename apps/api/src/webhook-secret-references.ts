import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

const keys = [
  'GITHUB_WEBHOOK_SECRET',
  'GITHUB_WEBHOOK_SECRET_PREVIOUS',
  'GITHUB_PLANNER_WEBHOOK_SECRET',
  'GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS',
] as const;
const limit = 4096;

/** Resolve a bounded startup snapshot without changing the caller's environment. */
export async function resolveWebhookSecretReferences(
  env: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  const mode = env['CTR_WEBHOOK_SECRET_MODE'];
  if (mode === undefined) return { ...env };
  try {
    if (mode !== 'files' || keys.some((key) => env[key] !== undefined)) throw new Error();
    const result = { ...env };
    for (const key of keys) {
      const path = env[`${key}_FILE`];
      if (path === undefined) continue;
      if (path === '') throw new Error();
      const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > limit) throw new Error();
        const buffer = Buffer.alloc(limit + 1);
        let length = 0;
        while (length < buffer.length) {
          const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
          if (bytesRead === 0) break;
          length += bytesRead;
        }
        if (length > limit) throw new Error();
        const value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
          buffer.subarray(0, length),
        );
        if (value.length < 16) throw new Error();
        result[key] = value;
      } finally {
        await file.close();
      }
    }
    if (
      (result[keys[1]] !== undefined && result[keys[0]] === undefined) ||
      (result[keys[3]] !== undefined && result[keys[2]] === undefined)
    )
      throw new Error();
    return result;
  } catch {
    throw new Error('Invalid webhook secret references');
  }
}

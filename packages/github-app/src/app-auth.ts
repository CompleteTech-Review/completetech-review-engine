import { createPrivateKey, sign } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export type App = 'review' | 'planner';

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

async function readKey(path: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < 1 || info.size > 16384) throw new Error();
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== info.size) throw new Error();
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

export async function createAppJwt(app: App, env: NodeJS.ProcessEnv): Promise<string> {
  if (app !== 'review' && app !== 'planner') throw new Error();
  const prefix = app === 'review' ? 'CTR_REVIEW_APP' : 'CTR_PLANNER_APP';
  const id = env[`${prefix}_CLIENT_ID`];
  const path = env[`${prefix}_PRIVATE_KEY_PATH`];
  if (
    !id ||
    !/^[A-Za-z0-9_.]{1,128}$/.test(id) ||
    !path ||
    !path.startsWith('/') ||
    path.length > 4096
  )
    throw new Error();
  try {
    const key = createPrivateKey(await readKey(path));
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
      throw new Error();
    const now = Math.floor(Date.now() / 1000);
    const input = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: id })}`;
    return `${input}.${sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`;
  } catch {
    throw new Error('Invalid App signing configuration');
  }
}

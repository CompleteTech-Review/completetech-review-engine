import { createHash } from 'node:crypto';
import {
  createInstallationClient,
  SnapshotTransportError,
  type InstallationBinding,
} from './installation-client.js';
import { SnapshotError } from './snapshot.js';

export type BaseConfigRequest = Readonly<{ baseBranch: string; baseSha: string }>;
export type BaseConfigSource = Readonly<
  InstallationBinding &
    BaseConfigRequest & {
      path: '.github/multi-agent-review.yml';
      blobSha: string;
      content: string;
    }
>;
export type BaseConfigClient = Readonly<{
  read(request: BaseConfigRequest, signal?: AbortSignal): Promise<BaseConfigSource>;
  close(): void;
}>;
const sha = /^[0-9a-f]{40}$/;
const path = '.github/multi-agent-review.yml' as const;

/** Internal seam; the caller must establish that binding and base identity are trusted. */
export function createBaseConfigClientInternal(
  reference: InstallationBinding,
  env: NodeJS.ProcessEnv,
  transport: typeof fetch = fetch,
): BaseConfigClient {
  const binding = Object.freeze({ ...reference });
  let client: ReturnType<typeof createInstallationClient>;
  try {
    client = createInstallationClient(binding, env, transport);
  } catch {
    throw new SnapshotError('configuration');
  }
  let active: AbortController | undefined;
  let closed = false;
  return Object.freeze({
    async read(input: BaseConfigRequest, signal?: AbortSignal): Promise<BaseConfigSource> {
      if (closed) throw new SnapshotError('closed');
      if (active) throw new SnapshotError('busy');
      if (
        !input ||
        typeof input.baseBranch !== 'string' ||
        !input.baseBranch.length ||
        Buffer.byteLength(input.baseBranch) > 255 ||
        /[\p{Cc}\s\\]/u.test(input.baseBranch) ||
        typeof input.baseSha !== 'string' ||
        !sha.test(input.baseSha)
      )
        throw new SnapshotError('configuration');
      const { baseBranch, baseSha } = input;
      const controller = new AbortController();
      active = controller;
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) controller.abort();
      try {
        const object = (value: unknown): Record<string, unknown> => {
          if (!value || typeof value !== 'object' || Array.isArray(value))
            throw new SnapshotError('response');
          return value as Record<string, unknown>;
        };
        const validSha = (value: unknown): value is string =>
          typeof value === 'string' && sha.test(value);
        const commit = object(
          await client.request({ kind: 'commit', sha: baseSha }, controller.signal),
        );
        const root = object(commit.tree);
        if (commit.sha !== baseSha || !validSha(root.sha)) throw new SnapshotError('response');
        const entry = async (
          treeSha: string,
          name: string,
          mode: string,
          type: string,
        ): Promise<string> => {
          const tree = object(
            await client.request({ kind: 'tree', sha: treeSha }, controller.signal),
          );
          if (tree.sha !== treeSha || tree.truncated !== false || !Array.isArray(tree.tree))
            throw new SnapshotError('response');
          const matches = tree.tree.filter((value: unknown) => object(value).path === name);
          if (matches.length !== 1) throw new SnapshotError('response');
          const found = object(matches[0]);
          if (found.mode !== mode || found.type !== type || !validSha(found.sha))
            throw new SnapshotError('response');
          return found.sha;
        };
        const directorySha = await entry(root.sha, '.github', '040000', 'tree');
        const blobSha = await entry(directorySha, 'multi-agent-review.yml', '100644', 'blob');
        const v = object(await client.request({ kind: 'blob', sha: blobSha }, controller.signal));
        if (closed) throw new SnapshotError('closed');
        if (signal?.aborted) throw new SnapshotError('cancelled');
        if (
          v.sha !== blobSha ||
          v.encoding !== 'base64' ||
          !Number.isSafeInteger(v.size) ||
          (v.size as number) < 0 ||
          (v.size as number) > 512 * 1024 ||
          typeof v.content !== 'string' ||
          v.content.length > 768 * 1024
        )
          throw new SnapshotError('response');
        const encoded = v.content.replace(/[\r\n]/g, '');
        const bytes = Buffer.from(encoded, 'base64');
        if (
          bytes.toString('base64') !== encoded ||
          bytes.length !== v.size ||
          createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !==
            blobSha
        )
          throw new SnapshotError('response');
        let content: string;
        try {
          content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch {
          throw new SnapshotError('response');
        }
        if (content.includes('\0')) throw new SnapshotError('response');
        return Object.freeze({ ...binding, baseBranch, baseSha, path, blobSha, content });
      } catch (error) {
        if (closed) throw new SnapshotError('closed');
        if (signal?.aborted) throw new SnapshotError('cancelled');
        if (error instanceof SnapshotError) throw error;
        if (error instanceof SnapshotTransportError)
          throw new SnapshotError(error.reason, error.status);
        throw new SnapshotError('transport');
      } finally {
        signal?.removeEventListener('abort', abort);
        active = undefined;
      }
    },
    close() {
      closed = true;
      active?.abort();
      client.close();
    },
  });
}

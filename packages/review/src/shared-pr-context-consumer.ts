import {
  resolveSharedPrContextArtifact,
  type SharedPrContextArtifactRepository,
  type SharedPrContextRunBinding,
} from './shared-pr-context-artifact.js';
import { observeSymbolFile, SymbolFileError } from './symbol-file-observer.js';

/** This interface must be implemented by the admitted-capture reader, not request data. */
export interface TrustedSharedContextReader {
  read(
    request: { tenantId: string; runId: string; expectedHeadSha: string },
    signal?: AbortSignal,
  ): Promise<{
    binding: SharedPrContextRunBinding;
    capture: { document: string; contentHash: string };
  }>;
}

/** Resolve a run's immutable context, rechecking capture authority on every use. */
export async function consumeSharedPrContext(
  reader: TrustedSharedContextReader,
  repository: SharedPrContextArtifactRepository,
  request: { tenantId: string; runId: string; expectedHeadSha: string; budgetBytes: number },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const admitted = await reader.read(
    {
      tenantId: request.tenantId,
      runId: request.runId,
      expectedHeadSha: request.expectedHeadSha,
    },
    signal,
  );
  signal?.throwIfAborted();
  if (
    admitted.binding.tenantId !== request.tenantId ||
    admitted.binding.runId !== request.runId ||
    admitted.binding.headSha !== request.expectedHeadSha
  )
    throw new Error('Shared context run binding rejected');
  const { binding, capture } = admitted;
  const artifact = await resolveSharedPrContextArtifact(
    repository,
    { binding, budgetBytes: request.budgetBytes },
    async () => {
      signal?.throwIfAborted();
      const document = JSON.parse(capture.document) as {
        files: Array<{ filename: string; status: string; content: string | null }>;
      };
      const sectionBinding = {
        formatVersion: 1,
        tenantId: binding.tenantId,
        runId: binding.runId,
        snapshotId: binding.snapshotId,
        headSha: binding.headSha,
      };
      const items: Array<{
        id: string;
        file: string;
        label: string;
        startLine: number;
        endLine: number;
      }> = [];
      // Bounded top-level TypeScript-family observations; unsupported files and declarations
      // remain unknown, so even an empty observation is explicitly partial.
      let attempted = 0;
      for (const file of document.files) {
        signal?.throwIfAborted();
        if (
          file.status === 'removed' ||
          file.content === null ||
          !/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file.filename)
        )
          continue;
        if (attempted++ >= 20) break;
        try {
          const observation = await observeSymbolFile(
            {
              tenantId: binding.tenantId,
              runId: binding.runId,
              snapshotId: binding.snapshotId,
              headSha: binding.headSha,
              captureContentHash: capture.contentHash,
              path: file.filename,
              content: file.content,
            },
            signal,
          );
          signal?.throwIfAborted();
          items.push(
            ...observation.symbols.map(({ id, file, label, startLine, endLine }) => ({
              id,
              file,
              label,
              startLine,
              endLine,
            })),
          );
        } catch (error) {
          signal?.throwIfAborted();
          if (!(error instanceof SymbolFileError)) throw error;
        }
        if (items.length > 1000) throw new Error('Shared context symbol limit exceeded');
      }
      signal?.throwIfAborted();
      return {
        capture,
        auxiliary: {
          symbols: {
            ...sectionBinding,
            status: 'partial',
            sourceId: 'typescript-top-level-head-files-v1',
            sourceDigest: capture.contentHash,
            items,
          },
          requirements: { ...sectionBinding, status: 'unknown' },
          evidence: { ...sectionBinding, status: 'unknown' },
        },
      };
    },
    signal,
  );
  signal?.throwIfAborted();
  const payload = JSON.parse(
    artifact.encodedContext.slice('ctr-shared-pr-context-v1\n'.length),
  ) as { captureContentHash?: unknown };
  if (payload.captureContentHash !== capture.contentHash)
    throw new Error('Shared context capture binding rejected');
  return artifact;
}

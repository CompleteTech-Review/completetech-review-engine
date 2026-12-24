import { link, mkdtemp, open, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createEvidenceMetadataStore,
  openTenantDatabase,
  type EvidenceArtifactBinding,
} from '@ctr/db';
import { createAwsEvidenceAdapters, type AwsEvidenceOptions } from './aws.js';
import { createEvidenceDownloadHandler } from './download-http.js';
import { artifactObjectKey, createEvidenceRuntime, EvidenceRuntimeError } from './runtime.js';
import {
  readBounded,
  runWorkflowArtifactCommand,
  type WorkflowReceipt,
} from './workflow-artifact.js';
import type { TrustedToolProvenance } from './sarif.js';
import { selectIngest, selectedReport } from './ingest-selection.js';
import { indexChangedLines, type ChangedFile } from './changed-lines.js';

interface OperatorConfig {
  aws: AwsEvidenceOptions;
  databaseSecretId: string;
  capabilityKeySecretId: string;
  databaseSchema: string;
  downloadOrigin: string;
  binding: EvidenceArtifactBinding;
  expiresAt: string;
  provenance: TrustedToolProvenance;
}

/** Publish a private output atomically without replacing any existing path. */
async function writePrivate(path: string, bytes: Uint8Array): Promise<void> {
  const directory = await mkdtemp(join(dirname(resolve(path)), '.ctr-evidence-'));
  const temporary = join(directory, 'output');
  try {
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, path);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function runEvidenceCommand(
  args: readonly string[],
  signal?: AbortSignal,
): Promise<{ artifactId: string; status: string } | WorkflowReceipt> {
  const [command, configPath, filePath, ...extra] = args;
  if (
    !configPath ||
    (!['ingest', 'ingest-workflow'].includes(command ?? '') && extra.length > 0) ||
    !['ingest', 'ingest-workflow', 'issue', 'download', 'serve', 'status'].includes(
      command ?? '',
    ) ||
    (['ingest', 'ingest-workflow', 'issue', 'download'].includes(command ?? '') && !filePath) ||
    (['serve', 'status'].includes(command ?? '') && filePath)
  )
    throw new EvidenceRuntimeError('invalid');
  if (command === 'ingest-workflow' && (extra.length < 1 || extra.length > 2))
    throw new EvidenceRuntimeError('invalid');
  const selection = command === 'ingest' ? selectIngest(extra) : undefined;
  let config: OperatorConfig;
  try {
    const raw = await readBounded(configPath, 16_384);
    try {
      config = JSON.parse(raw.toString('utf8')) as OperatorConfig;
    } finally {
      raw.fill(0);
    }
    artifactObjectKey(config.binding);
    if (
      typeof config.databaseSecretId !== 'string' ||
      typeof config.capabilityKeySecretId !== 'string' ||
      typeof config.databaseSchema !== 'string' ||
      !/^[a-z_][a-z0-9_]{0,62}$/.test(config.databaseSchema) ||
      typeof config.downloadOrigin !== 'string' ||
      typeof config.expiresAt !== 'string'
    )
      throw new EvidenceRuntimeError('invalid');
  } catch {
    throw new EvidenceRuntimeError('invalid');
  }
  let adapters: ReturnType<typeof createAwsEvidenceAdapters>;
  try {
    adapters = createAwsEvidenceAdapters(config.aws);
  } catch {
    throw new EvidenceRuntimeError('invalid');
  }
  let database: ReturnType<typeof openTenantDatabase> | undefined;
  let runtime: ReturnType<typeof createEvidenceRuntime> | undefined;
  let key: Buffer | undefined;
  let result: { artifactId: string; status: string } | WorkflowReceipt | undefined;
  let failure: EvidenceRuntimeError | undefined;
  try {
    const databaseSecret = JSON.parse(
      await adapters.readSecret(config.databaseSecretId, signal),
    ) as { connectionString?: unknown };
    if (
      typeof databaseSecret.connectionString !== 'string' ||
      !databaseSecret.connectionString.startsWith('postgres')
    )
      throw new EvidenceRuntimeError('unavailable');
    const encodedKey = await adapters.readSecret(config.capabilityKeySecretId, signal);
    key = Buffer.from(encodedKey, 'base64');
    if (key.toString('base64') !== encodedKey || key.byteLength !== 32)
      throw new EvidenceRuntimeError('unavailable');
    database = openTenantDatabase({
      connectionString: databaseSecret.connectionString,
      schema: config.databaseSchema,
      maxConnections: 2,
    });
    runtime = createEvidenceRuntime({
      ...adapters,
      metadata: createEvidenceMetadataStore(database),
      capabilityKey: key,
      downloadOrigin: config.downloadOrigin,
    });
    let completionStatus = 'completed';
    if (command === 'ingest-workflow') {
      result = await runWorkflowArtifactCommand(
        runtime,
        {
          manifestPath: filePath!,
          reportPath: extra[0]!,
          ...(extra[1] === undefined ? {} : { changesPath: extra[1] }),
          binding: config.binding,
          expiresAt: config.expiresAt,
          provenance: config.provenance,
        },
        signal,
      );
    } else if (command === 'ingest') {
      let changedFiles: readonly ChangedFile[] = [];
      if (selection!.kind !== 'sarif') {
        const rawChanges = await readBounded(selection!.changesPath, 1024 * 1024);
        try {
          changedFiles = JSON.parse(rawChanges.toString('utf8')) as ChangedFile[];
          indexChangedLines(changedFiles);
        } catch {
          throw new EvidenceRuntimeError('invalid');
        } finally {
          rawChanges.fill(0);
        }
      }
      const bytes = await readBounded(filePath!, selection!.limit);
      try {
        const common = {
          binding: config.binding,
          expiresAt: config.expiresAt,
          provenance: config.provenance,
        };
        await runtime.ingest(
          selection!.kind === 'sarif'
            ? { ...common, sarif: bytes }
            : { ...common, report: selectedReport(selection!, bytes, changedFiles) },
          signal,
        );
      } finally {
        bytes.fill(0);
      }
      completionStatus = 'ready';
    } else if (command === 'issue') {
      const url = await runtime.issueDownload(config.binding, 60, signal);
      if (signal?.aborted) throw new EvidenceRuntimeError('cancelled');
      await writePrivate(filePath!, Buffer.from(url));
    } else if (command === 'download') {
      // Read the signed URL from stdin-equivalent private capability file; the
      // result is written to a separate explicit .json path, never stdout.
      const capability = await readBounded(filePath!, 2048);
      let plaintext: Uint8Array | undefined;
      try {
        plaintext = await runtime.download(capability.toString('utf8'), config.binding, signal);
        if (signal?.aborted) throw new EvidenceRuntimeError('cancelled');
        await writePrivate(`${filePath!}.json`, plaintext);
      } finally {
        capability.fill(0);
        plaintext?.fill(0);
      }
    } else if (command === 'status') {
      const row = await createEvidenceMetadataStore(database).find(config.binding, signal);
      if (!row) throw new EvidenceRuntimeError('denied');
      completionStatus = Date.parse(row.expiresAt) <= Date.now() ? 'expired' : row.status;
    } else {
      const origin = new URL(config.downloadOrigin);
      if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port)
        throw new EvidenceRuntimeError('invalid');
      const server = createServer(
        { maxHeaderSize: 4096 },
        createEvidenceDownloadHandler(runtime, config.binding, origin.origin),
      );
      server.headersTimeout = 5000;
      server.requestTimeout = 30_000;
      server.maxRequestsPerSocket = 1;
      try {
        await new Promise<void>((resolveListen, reject) => {
          server.once('error', reject);
          server.listen(Number(origin.port), '127.0.0.1', () => {
            server.off('error', reject);
            resolveListen();
          });
        });
        await new Promise<void>((finish) => {
          if (signal?.aborted) return finish();
          signal?.addEventListener('abort', () => finish(), { once: true });
        });
      } finally {
        server.closeAllConnections();
        await new Promise<void>((finish) => server.close(() => finish()));
      }
    }
    if (signal?.aborted) throw new EvidenceRuntimeError('cancelled');
    result ??= { artifactId: config.binding.artifactId, status: completionStatus };
  } catch (error) {
    failure = signal?.aborted
      ? new EvidenceRuntimeError('cancelled')
      : error instanceof EvidenceRuntimeError
        ? error
        : new EvidenceRuntimeError('unavailable');
  } finally {
    runtime?.close();
    key?.fill(0);
    try {
      await database?.close();
    } catch {
      failure ??= new EvidenceRuntimeError(signal?.aborted ? 'cancelled' : 'unavailable');
    } finally {
      adapters.close();
    }
  }
  if (signal?.aborted) failure ??= new EvidenceRuntimeError('cancelled');
  if (failure) throw failure;
  if (!result) throw new EvidenceRuntimeError('unavailable');
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    console.info(
      JSON.stringify(await runEvidenceCommand(process.argv.slice(2), controller.signal)),
    );
  } catch (error) {
    console.error(error instanceof EvidenceRuntimeError ? error.message : 'Evidence unavailable');
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

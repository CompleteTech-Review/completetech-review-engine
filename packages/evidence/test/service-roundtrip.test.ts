import { fork, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { Agent, createServer, request, type RequestListener, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KMSClient, CreateKeyCommand, ScheduleKeyDeletionCommand } from '@aws-sdk/client-kms';
import {
  S3Client,
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import {
  SecretsManagerClient,
  CreateSecretCommand,
  DeleteSecretCommand,
} from '@aws-sdk/client-secrets-manager';
import {
  createEvidenceMetadataStore,
  openTenantDatabase,
  type EvidenceArtifactBinding,
} from '@ctr/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { downloadFromOwnedServer, localProxyRequest } from './support/loopback-http.js';
import { createAwsEvidenceAdapters } from '../src/aws.js';
import { runEvidenceCommand } from '../src/cli.js';
import { createEvidenceDownloadHandler } from '../src/download-http.js';
import { artifactObjectKey, createEvidenceRuntime, type EvidenceRuntime } from '../src/runtime.js';

const required = Boolean(process.env['EVIDENCE_SERVICE_TESTS_REQUIRED']);
const configuredEndpoint = process.env['EVIDENCE_LOCALSTACK_ENDPOINT'];
if (required && !configuredEndpoint)
  throw new Error(
    'EVIDENCE_SERVICE_TESTS_REQUIRED is set but EVIDENCE_LOCALSTACK_ENDPOINT is missing',
  );
if (configuredEndpoint) {
  const url = new URL(configuredEndpoint);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('Evidence service tests require an explicit loopback LocalStack endpoint');
}

type TenantRun = Omit<EvidenceArtifactBinding, 'artifactId'>;
interface ReadyFixture {
  type: 'ready';
  connectionString: string;
  schema: string;
  tenants: [TenantRun, TenantRun];
  supervisorPid: number;
  watchdogPid: number;
  serverPid: number;
}

const provenance = { toolName: 'owned-synthetic-scanner', toolVersion: '1.0', tier: 0 as const };
const source = Buffer.from(
  JSON.stringify({
    version: '2.1.0',
    runs: [
      {
        tool: { driver: { name: provenance.toolName, version: provenance.toolVersion } },
        results: [
          {
            ruleId: 'SYNTHETIC001',
            level: 'warning',
            message: { text: 'SYNTHETIC_EVIDENCE_CANARY_NEVER_LOG' },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: 'src/synthetic.ts' },
                  region: { startLine: 3 },
                },
              },
            ],
          },
        ],
      },
    ],
  }),
);

function hash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Evidence fixture listen failed');
  return `http://127.0.0.1:${address.port}`;
}

describe.skipIf(!configuredEndpoint)(
  'evidence: real PostgreSQL, S3, KMS, Secrets Manager and HTTP',
  () => {
    const region = 'us-east-1';
    const bucket = `ctr-evidence-contract-${randomUUID()}`;
    const secretNames = [`ctr-evidence-db-${randomUUID()}`, `ctr-evidence-cap-${randomUUID()}`];
    const capabilityKey = randomBytes(32);
    // CLI commands use the real clock too. Freezing this verifier at collection
    // time makes later CLI capabilities appear to have been issued in the future.
    const clock = { offset: 0 };
    const expiry = new Date(Date.now() + 3_600_000).toISOString();
    const servers: Server[] = [];
    const runtimes: EvidenceRuntime[] = [];
    const adaptersToClose: ReturnType<typeof createAwsEvidenceAdapters>[] = [];
    const upstreams = new Set<ReturnType<typeof request>>();
    const proxyAgent = new Agent({ keepAlive: false });
    let fixture: ReadyFixture;
    let owner: ChildProcess | undefined;
    let ownerExit: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined;
    let database: ReturnType<typeof openTenantDatabase> | undefined;
    let metadata: ReturnType<typeof createEvidenceMetadataStore>;
    let adapters: ReturnType<typeof createAwsEvidenceAdapters>;
    let runtime: EvidenceRuntime;
    let s3: S3Client | undefined;
    let kms: KMSClient | undefined;
    let secrets: SecretsManagerClient | undefined;
    let keyId: string | undefined;
    let bucketCreated = false;
    const secretsCreated: string[] = [];
    let temporary: string | undefined;
    let databaseSecretId: string;
    let capabilityKeySecretId: string;
    let downloadOrigin: string;
    let proxyOrigin: string;
    let handler: RequestListener | undefined;
    let downloadServer: Server;
    const httpDownload = (url: string) => downloadFromOwnedServer(downloadServer, url);
    let fault: { path: string; accepted: number; cancel?: AbortController } | undefined;

    const binding = (tenant: 0 | 1 = 0): EvidenceArtifactBinding => ({
      ...fixture.tenants[tenant],
      artifactId: randomUUID(),
    });
    const ingest = (authorized: EvidenceArtifactBinding) => ({
      binding: authorized,
      expiresAt: expiry,
      sarif: source,
      provenance,
    });

    function makeRuntime(localEndpoint = configuredEndpoint!): EvidenceRuntime {
      if (!keyId || !database) throw new Error('Evidence fixture unavailable');
      const actualAdapters = createAwsEvidenceAdapters({ region, bucket, keyId, localEndpoint });
      adaptersToClose.push(actualAdapters);
      const actual = createEvidenceRuntime({
        ...actualAdapters,
        metadata,
        capabilityKey,
        downloadOrigin,
        now: () => Date.now() + clock.offset,
      });
      runtimes.push(actual);
      return actual;
    }

    async function stored(authorized: EvidenceArtifactBinding): Promise<Buffer> {
      const result = await s3!.send(
        new GetObjectCommand({ Bucket: bucket, Key: artifactObjectKey(authorized) }),
      );
      if (!result.Body) throw new Error('Evidence object is absent');
      return Buffer.from(await result.Body.transformToByteArray());
    }

    async function assertScopedImmutableDownload(
      authorized: EvidenceArtifactBinding,
      capability: string,
      downloaded: Buffer,
      ciphertext: Buffer,
    ): Promise<void> {
      expect(ciphertext.includes(downloaded)).toBe(false);
      expect(await metadata.find(authorized)).toMatchObject({
        ...authorized,
        status: 'ready',
        cipherDigest: hash(ciphertext),
        plaintextDigest: hash(downloaded),
      });
      expect(
        await adapters.objects.putIfAbsent(
          artifactObjectKey(authorized),
          Buffer.from('replacement'),
        ),
      ).toBe('exists');
      expect(hash(await stored(authorized))).toBe(hash(ciphertext));
      const wrongTenant = { ...authorized, tenantId: fixture.tenants[1].tenantId };
      const wrongHead = { ...authorized, headSha: 'b'.repeat(40) };
      for (const wrong of [wrongTenant, wrongHead]) {
        expect(await metadata.find(wrong)).toBeUndefined();
        handler = createEvidenceDownloadHandler(runtime, wrong, downloadOrigin);
        const denied = await httpDownload(capability);
        expect(denied.status).toBe(403);
        expect(denied.bytes.byteLength).toBe(0);
      }
      handler = createEvidenceDownloadHandler(runtime, authorized, downloadOrigin);
      const response = await httpDownload(capability);
      expect(response.status).toBe(200);
      expect(response.bytes.equals(downloaded)).toBe(true);
    }

    beforeAll(async () => {
      let stage = 'database';
      try {
        const childPath = fileURLToPath(
          new URL('../../db/test/support/evidence-service-fixture.ts', import.meta.url),
        );
        owner = fork(childPath, [], {
          execArgv: ['--import', 'tsx'],
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
        ownerExit = new Promise((resolve) =>
          owner!.once('exit', (code, signal) => resolve({ code, signal })),
        );
        fixture = await new Promise<ReadyFixture>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error('Evidence database startup timeout')),
            30_000,
          );
          const finish = () => {
            clearTimeout(timer);
            owner!.off('message', message);
            owner!.off('error', failed);
            owner!.off('exit', failed);
          };
          const failed = () => {
            finish();
            reject(new Error('Evidence database startup failed'));
          };
          const message = (value: ReadyFixture | { type: 'failed' }) => {
            if (
              value.type !== 'ready' ||
              !('connectionString' in value) ||
              typeof value.connectionString !== 'string' ||
              !/^[a-z_][a-z0-9_]*$/.test(value.schema) ||
              !Array.isArray(value.tenants) ||
              value.tenants.length !== 2
            )
              return failed();
            finish();
            resolve(value);
          };
          owner!.on('message', message);
          owner!.once('error', failed);
          owner!.once('exit', failed);
        });
        database = openTenantDatabase({
          connectionString: fixture.connectionString,
          schema: fixture.schema,
          maxConnections: 2,
        });
        metadata = createEvidenceMetadataStore(database);
        const clientOptions = {
          region,
          endpoint: configuredEndpoint!,
          credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
          maxAttempts: 1,
          requestHandler: { connectionTimeout: 2000, requestTimeout: 5000 },
        };
        s3 = new S3Client({ ...clientOptions, forcePathStyle: true });
        kms = new KMSClient(clientOptions);
        secrets = new SecretsManagerClient(clientOptions);
        stage = 'create-bucket';
        await s3.send(new CreateBucketCommand({ Bucket: bucket }));
        bucketCreated = true;
        stage = 'create-key';
        keyId = (
          await kms.send(new CreateKeyCommand({ Description: 'Owned evidence contract fixture' }))
        ).KeyMetadata?.Arn;
        if (!keyId) throw new Error('Evidence key is absent');
        stage = 'create-secrets';
        const databaseSecret = await secrets.send(
          new CreateSecretCommand({
            Name: secretNames[0]!,
            SecretString: JSON.stringify({ connectionString: fixture.connectionString }),
          }),
        );
        secretsCreated.push(secretNames[0]!);
        databaseSecretId = databaseSecret.ARN!;
        const capabilitySecret = await secrets.send(
          new CreateSecretCommand({
            Name: secretNames[1]!,
            SecretString: capabilityKey.toString('base64'),
          }),
        );
        secretsCreated.push(secretNames[1]!);
        capabilityKeySecretId = capabilitySecret.ARN!;
        if (!databaseSecretId || !capabilityKeySecretId)
          throw new Error('Evidence secret reference is absent');
        const download = createServer((req, res) =>
          handler ? handler(req, res) : res.writeHead(503).end(),
        );
        servers.push(download);
        downloadOrigin = await listen(download);
        downloadServer = download;
        const proxy = createServer((incoming, outgoing) => {
          const target = localProxyRequest(incoming.url ?? '/', configuredEndpoint!);
          if (!target) {
            outgoing.writeHead(403).end();
            return;
          }
          const cut =
            incoming.method === 'PUT' && target.path?.split('?', 1)[0] === fault?.path
              ? fault
              : undefined;
          const forwarded = request(
            { ...target, method: incoming.method, headers: incoming.headers, agent: proxyAgent },
            (response) => {
              if (
                cut &&
                response.statusCode &&
                response.statusCode >= 200 &&
                response.statusCode < 300
              ) {
                response.once('end', () => {
                  cut.accepted++;
                  if (fault === cut) fault = undefined;
                  cut.cancel?.abort();
                  // The actual S3 service accepted and completed the write. Lose its
                  // response on the real socket before the SDK can acknowledge it.
                  outgoing.destroy();
                });
                response.resume();
              } else {
                outgoing.writeHead(response.statusCode ?? 502, response.headers);
                response.pipe(outgoing);
              }
              response.once('error', () => outgoing.destroy());
            },
          );
          upstreams.add(forwarded);
          forwarded.once('close', () => upstreams.delete(forwarded));
          forwarded.once('error', () => outgoing.destroy());
          incoming.once('aborted', () => forwarded.destroy());
          incoming.pipe(forwarded);
        });
        servers.push(proxy);
        proxyOrigin = await listen(proxy);
        runtime = makeRuntime();
        adapters = adaptersToClose[0]!;
        temporary = await mkdtemp(join(tmpdir(), 'ctr-evidence-contract-'));
      } catch {
        // Do not let assertion output serialize credentials or SDK response bodies.
        throw new Error(`Evidence service fixture setup failed at ${stage}`);
      }
    }, 60_000);

    afterAll(async () => {
      const failures: string[] = [];
      const cleanup = async (name: string, action: () => Promise<unknown>) => {
        try {
          await action();
        } catch {
          failures.push(name);
        }
      };
      for (const actual of runtimes) actual.close();
      for (const actual of adaptersToClose) actual.close();
      for (const upstream of upstreams) upstream.destroy();
      proxyAgent.destroy();
      for (const server of servers)
        await cleanup('http', async () => {
          server.closeAllConnections();
          if (server.listening)
            await new Promise<void>((resolve, reject) =>
              server.close((error) => (error ? reject(error) : resolve())),
            );
        });
      await cleanup('database-clients', async () => database?.close());
      if (owner)
        await cleanup('database-owner', async () => {
          if (owner!.connected) owner!.disconnect();
          if (!ownerExit) throw new Error('Evidence fixture exit proof unavailable');
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const exited = await Promise.race([
              ownerExit,
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error('Evidence fixture cleanup timeout')),
                  15_000,
                );
              }),
            ]);
            if (exited.code !== 0 || exited.signal !== null)
              throw new Error('Evidence fixture cleanup failed');
          } finally {
            if (timer) clearTimeout(timer);
          }
        });
      for (const name of secretsCreated)
        await cleanup('secret', async () =>
          secrets!.send(
            new DeleteSecretCommand({ SecretId: name, ForceDeleteWithoutRecovery: true }),
          ),
        );
      if (keyId)
        await cleanup('key-schedule', async () =>
          kms!.send(new ScheduleKeyDeletionCommand({ KeyId: keyId, PendingWindowInDays: 7 })),
        );
      if (bucketCreated)
        await cleanup('bucket', async () => {
          let token: string | undefined;
          do {
            const page = await s3!.send(
              new ListObjectsV2Command({
                Bucket: bucket,
                ...(token ? { ContinuationToken: token } : {}),
              }),
            );
            const objects = (page.Contents ?? []).flatMap((object) =>
              object.Key ? [{ Key: object.Key }] : [],
            );
            if (objects.length) {
              const result = await s3!.send(
                new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects } }),
              );
              if (result.Errors?.length) throw new Error('Evidence object cleanup failed');
            }
            token = page.IsTruncated ? page.NextContinuationToken : undefined;
            if (page.IsTruncated && !token)
              throw new Error('Evidence cleanup pagination incomplete');
          } while (token);
          await s3!.send(new DeleteBucketCommand({ Bucket: bucket }));
        });
      s3?.destroy();
      kms?.destroy();
      secrets?.destroy();
      capabilityKey.fill(0);
      if (temporary) await cleanup('files', () => rm(temporary!, { recursive: true, force: true }));
      if (failures.length)
        throw new Error(`Evidence service fixture cleanup failed: ${failures.join(', ')}`);
    }, 30_000);

    it('runs real CLI ingest/issue/download and serves the same normalized bytes over signed HTTP', async () => {
      const authorized = binding();
      const config = join(temporary!, 'operator.json');
      const input = join(temporary!, 'synthetic.sarif');
      const capability = join(temporary!, 'download.cap');
      await writeFile(
        config,
        JSON.stringify({
          aws: { region, bucket, keyId, localEndpoint: configuredEndpoint },
          databaseSecretId,
          capabilityKeySecretId,
          databaseSchema: fixture.schema,
          downloadOrigin,
          binding: authorized,
          expiresAt: expiry,
          provenance,
        }),
        { mode: 0o600 },
      );
      await writeFile(input, source, { mode: 0o600 });
      expect(await runEvidenceCommand(['ingest', config, input])).toEqual({
        artifactId: authorized.artifactId,
        status: 'ready',
      });
      await runEvidenceCommand(['issue', config, capability]);
      await runEvidenceCommand(['download', config, capability]);
      const downloaded = await readFile(`${capability}.json`);
      const document = JSON.parse(downloaded.toString()) as {
        format: string;
        sourceDigest: string;
        evidenceLevel: string;
        results: Array<{ ruleId: string; path: string; severity: string }>;
      };
      expect(document.format).toBe('sarif-2.1.0');
      expect(document.sourceDigest).toBe(hash(source));
      expect(document.evidenceLevel).toBe('static_tool');
      expect(document.results[0]).toMatchObject({
        ruleId: 'SYNTHETIC001',
        path: 'src/synthetic.ts',
        severity: 'medium',
      });
      expect((await stat(`${capability}.json`)).mode & 0o777).toBe(0o600);
      const ciphertext = await stored(authorized);
      expect(ciphertext.includes(source)).toBe(false);
      expect(ciphertext.includes(Buffer.from('SYNTHETIC_EVIDENCE_CANARY_NEVER_LOG'))).toBe(false);
      await assertScopedImmutableDownload(
        authorized,
        await readFile(capability, 'utf8'),
        downloaded,
        ciphertext,
      );
      expect(await runEvidenceCommand(['ingest', config, input])).toEqual({
        artifactId: authorized.artifactId,
        status: 'ready',
      });
      await writeFile(input, Buffer.concat([source, Buffer.from('\n')]), { mode: 0o600 });
      await expect(runEvidenceCommand(['ingest', config, input])).rejects.toMatchObject({
        reason: 'conflict',
      });
      expect(hash(await stored(authorized))).toBe(hash(ciphertext));
    }, 30_000);

    it.each([
      {
        name: 'LCOV',
        format: 'lcov',
        origin: undefined,
        tool: provenance,
        report: Buffer.from('SF:src/example.ts\nDA:7,1\nend_of_record\n'),
        expected: { format: 'lcov', summary: { changedLines: 1, changedLinesCovered: 1 } },
      },
      {
        name: 'ESLint',
        format: 'eslint-json',
        origin: 'caller_claimed',
        tool: { toolName: 'eslint', toolVersion: '1.0', tier: 0 as const },
        report: Buffer.from(
          JSON.stringify([
            {
              filePath: 'src/example.ts',
              messages: [{ ruleId: 'example', severity: 1, message: 'notice', line: 7, column: 1 }],
              errorCount: 0,
              warningCount: 1,
              suppressedMessages: [],
            },
          ]),
        ),
        expected: {
          format: 'eslint-json',
          origin: 'caller_claimed',
          results: [
            {
              name: 'example',
              status: 'diagnostic',
              path: 'src/example.ts',
              change: 'changed_line',
            },
          ],
        },
      },
      {
        name: 'JUnit',
        format: 'junit',
        origin: undefined,
        tool: provenance,
        report: Buffer.from(
          '<testsuite><testcase name="addition" file="src/example.ts" line="7"><failure message="mismatch"/></testcase></testsuite>',
        ),
        expected: {
          format: 'junit-xml',
          summary: { tests: 1, failed: 1, failingOnChangedLines: 1 },
          testCases: [
            {
              name: 'addition',
              status: 'failed',
              path: 'src/example.ts',
              line: 7,
              change: 'changed_line',
            },
          ],
        },
      },
      {
        name: 'Cobertura',
        format: 'cobertura-xml',
        origin: undefined,
        tool: provenance,
        report: Buffer.from(
          '<coverage><packages><package name="example"><classes><class name="example" filename="src/example.ts"><lines><line number="7" hits="1"/></lines></class></classes></package></packages></coverage>',
        ),
        expected: { format: 'cobertura-xml', summary: { changedLines: 1, changedLinesCovered: 1 } },
      },
      {
        name: 'Vitest',
        format: 'vitest-json',
        origin: 'caller_claimed',
        tool: { toolName: 'vitest', toolVersion: '1.0', tier: 0 as const },
        report: Buffer.from(
          JSON.stringify({
            numTotalTestSuites: 1,
            numFailedTestSuites: 1,
            numPassedTestSuites: 0,
            numPendingTestSuites: 0,
            success: false,
            numTotalTests: 1,
            numPassedTests: 0,
            numFailedTests: 1,
            numPendingTests: 0,
            numTodoTests: 0,
            testResults: [
              {
                name: 'src/example.ts',
                status: 'failed',
                message: '',
                assertionResults: [
                  {
                    fullName: 'addition',
                    status: 'failed',
                    failureMessages: ['mismatch'],
                    location: { line: 7, column: 1 },
                  },
                ],
              },
            ],
          }),
        ),
        expected: {
          format: 'vitest-json',
          origin: 'caller_claimed',
          results: [
            { name: 'addition', status: 'failed', path: 'src/example.ts', change: 'changed_line' },
          ],
        },
      },
    ])(
      'roundtrips synthetic $name via CLI and the owned evidence services',
      async ({ name, format, origin, tool, report, expected }) => {
        const authorized = binding();
        const config = join(temporary!, `${name}-operator.json`);
        const input = join(temporary!, `${name}-report`);
        const changes = join(temporary!, `${name}-changes.json`);
        const capability = join(temporary!, `${name}-download.cap`);
        await writeFile(
          config,
          JSON.stringify({
            aws: { region, bucket, keyId, localEndpoint: configuredEndpoint },
            databaseSecretId,
            capabilityKeySecretId,
            databaseSchema: fixture.schema,
            downloadOrigin,
            binding: authorized,
            expiresAt: expiry,
            provenance: tool,
          }),
          { mode: 0o600 },
        );
        await writeFile(input, report, { mode: 0o600 });
        await writeFile(
          changes,
          JSON.stringify([{ path: 'src/example.ts', lines: [{ start: 7, end: 7 }] }]),
          { mode: 0o600 },
        );
        const args = ['ingest', config, input, format, changes];
        if (origin) args.push(origin);
        expect(await runEvidenceCommand(args)).toEqual({
          artifactId: authorized.artifactId,
          status: 'ready',
        });
        await runEvidenceCommand(['issue', config, capability]);
        await runEvidenceCommand(['download', config, capability]);
        const downloaded = await readFile(`${capability}.json`);
        expect(JSON.parse(downloaded.toString())).toMatchObject({
          schemaVersion: 1,
          sourceDigest: hash(report),
          tier: tool.tier,
          tool: { name: tool.toolName, version: tool.toolVersion },
          evidenceLevel: origin ? 'model_inferred' : 'test_reproduced',
          ...expected,
        });
        const ciphertext = await stored(authorized);
        expect(ciphertext.includes(report)).toBe(false);
        await assertScopedImmutableDownload(
          authorized,
          await readFile(capability, 'utf8'),
          downloaded,
          ciphertext,
        );
        expect(await runEvidenceCommand(args)).toEqual({
          artifactId: authorized.artifactId,
          status: 'ready',
        });
        expect(hash(await stored(authorized))).toBe(hash(ciphertext));
        // A valid report with different source bytes must not replace the reservation.
        await writeFile(input, Buffer.concat([report, Buffer.from('\n')]), { mode: 0o600 });
        await expect(runEvidenceCommand(args)).rejects.toMatchObject({ reason: 'conflict' });
        expect(hash(await stored(authorized))).toBe(hash(ciphertext));
      },
      30_000,
    );

    it('rejects unadmitted tenant/run and head bindings before creating an object', async () => {
      const authorized = binding();
      const wrongTenant = { ...authorized, tenantId: fixture.tenants[1].tenantId };
      const wrongHead = { ...authorized, headSha: 'b'.repeat(40) };
      for (const wrong of [wrongTenant, wrongHead]) {
        await expect(runtime.ingest(ingest(wrong))).rejects.toMatchObject({
          reason: 'unavailable',
        });
        expect(await metadata.find(wrong)).toBeUndefined();
        expect(await adapters.objects.read(artifactObjectKey(wrong))).toBeUndefined();
      }
      expect((await runtime.ingest(ingest(authorized))).status).toBe('ready');
    }, 30_000);

    it('denies signed capabilities under another trusted tenant or immutable head profile', async () => {
      const authorized = binding();
      await runtime.ingest(ingest(authorized));
      const capability = await runtime.issueDownload(authorized);
      handler = createEvidenceDownloadHandler(
        runtime,
        { ...binding(1), artifactId: authorized.artifactId },
        downloadOrigin,
      );
      expect((await httpDownload(capability)).status).toBe(403);
      handler = createEvidenceDownloadHandler(
        runtime,
        { ...authorized, headSha: 'f'.repeat(40) },
        downloadOrigin,
      );
      expect((await httpDownload(capability)).status).toBe(403);
      handler = createEvidenceDownloadHandler(runtime, authorized, downloadOrigin);
      expect(
        (await httpDownload(`${capability}&tenantId=${fixture.tenants[1].tenantId}`)).status,
      ).toBe(403);
      expect((await httpDownload(capability)).status).toBe(200);
    }, 30_000);

    it('rejects expired signed HTTP capabilities without a sleep or a stale cached result', async () => {
      const authorized = binding();
      await runtime.ingest(ingest(authorized));
      handler = createEvidenceDownloadHandler(runtime, authorized, downloadOrigin);
      const capability = await runtime.issueDownload(authorized, 60);
      expect((await httpDownload(capability)).status).toBe(200);
      const previous = clock.offset;
      try {
        clock.offset += 61_000;
        expect((await httpDownload(capability)).status).toBe(403);
      } finally {
        clock.offset = previous;
      }
    }, 30_000);

    it('proves real KMS encryption context rejects a different tenant', async () => {
      const authorized = binding();
      await runtime.ingest(ingest(authorized));
      const envelope = JSON.parse((await stored(authorized)).toString()) as {
        wrappedKey: string;
        keyId: string;
        context: Record<string, string>;
      };
      await expect(
        adapters.keys.unwrap(Buffer.from(envelope.wrappedKey, 'base64'), envelope.keyId, {
          purpose: 'ctr-evidence-v1',
          ...envelope.context,
          tenantId: fixture.tenants[1].tenantId,
        }),
      ).rejects.toThrow('Evidence adapter unavailable');
    }, 30_000);

    it('recovers an accepted S3 PUT whose actual response socket was lost before acknowledgement', async () => {
      const authorized = binding();
      const uncertain = makeRuntime(proxyOrigin);
      const observed = { path: `/${bucket}/${artifactObjectKey(authorized)}`, accepted: 0 };
      fault = observed;
      await expect(uncertain.ingest(ingest(authorized))).rejects.toMatchObject({
        reason: 'unavailable',
      });
      expect(observed.accepted).toBe(1);
      expect((await metadata.find(authorized))?.status).toBe('pending');
      const accepted = await stored(authorized);
      await expect(uncertain.issueDownload(authorized)).rejects.toMatchObject({ reason: 'denied' });
      expect((await uncertain.ingest(ingest(authorized))).status).toBe('ready');
      expect(observed.accepted).toBe(1);
      expect(hash(await stored(authorized))).toBe(hash(accepted));
      handler = createEvidenceDownloadHandler(uncertain, authorized, downloadOrigin);
      expect((await httpDownload(await uncertain.issueDownload(authorized))).status).toBe(200);
    }, 30_000);

    it('leaves cancellation after real object acceptance pending and safely reconciles the retry', async () => {
      const authorized = binding();
      const interrupted = makeRuntime(proxyOrigin);
      const cancel = new AbortController();
      const observed = { path: `/${bucket}/${artifactObjectKey(authorized)}`, accepted: 0, cancel };
      fault = observed;
      await expect(interrupted.ingest(ingest(authorized), cancel.signal)).rejects.toMatchObject({
        reason: 'cancelled',
      });
      expect(observed.accepted).toBe(1);
      expect((await metadata.find(authorized))?.status).toBe('pending');
      const accepted = await stored(authorized);
      expect((await interrupted.ingest(ingest(authorized))).status).toBe('ready');
      expect(hash(await stored(authorized))).toBe(hash(accepted));
    }, 30_000);

    it('refuses a corrupted real object before returning any download plaintext', async () => {
      const authorized = binding();
      await runtime.ingest(ingest(authorized));
      const capability = await runtime.issueDownload(authorized);
      const ciphertext = await stored(authorized);
      ciphertext[ciphertext.length - 2] = ciphertext[ciphertext.length - 2]! ^ 1;
      // Deliberate storage-admin corruption bypasses the application conditional
      // writer; this is not evidence of production IAM/Object Lock enforcement.
      await s3!.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: artifactObjectKey(authorized),
          Body: ciphertext,
        }),
      );
      handler = createEvidenceDownloadHandler(runtime, authorized, downloadOrigin);
      const response = await httpDownload(capability);
      expect(response.status).toBe(503);
      expect(response.bytes.byteLength).toBe(0);
    }, 30_000);
  },
);

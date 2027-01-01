import { fork, spawn, type ChildProcess } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  openCommitSnapshotStore,
  openTenantDatabase,
  type LifecycleControlBinding,
  type LifecycleControlObservation,
  type LifecycleControlResult,
  type TenantDatabase,
} from '@ctr/db';
import { captureConfiguredInstallationLifecycle } from '@ctr/github-app';
import { describe, expect, it } from 'vitest';
import type { InstallationControl } from '../src/runtime.js';
import { reconcileSignedInstallationWebhook } from '../src/webhook.js';

const pgFixtureEnabled =
  process.env.CTR_INSTALLATION_INTEGRATION === '1' ||
  process.env.CTR_FIXTURE_TESTS === '1' ||
  process.env.DB_TESTS_REQUIRED === '1';

const APP_ID = 201;
const SOURCE_ORG_ID = 42;
const SOURCE_ORG_LOGIN = 'installation-org';
const SOURCE_INSTALLATION_ID = 101;
const DEST_ORG_ID = 84;
const DEST_ORG_LOGIN = 'destination-org';
const DEST_INSTALLATION_ID = 102;
const HEAD_SHA = 'a'.repeat(40);

const SOURCE_CREDENTIAL = `ghs_src_101_${'a'.repeat(120)}.${'b'.repeat(120)}`;
const DEST_CREDENTIAL = `ghs_dst_102_${'c'.repeat(120)}.${'d'.repeat(120)}`;

interface SyntheticRepository {
  readonly id: number;
  readonly ownerId: number;
  readonly ownerLogin: string;
  readonly name: string;
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly archived: boolean;
}

const SOURCE_TRANSFERRED_REPO: SyntheticRepository = {
  id: 301,
  ownerId: SOURCE_ORG_ID,
  ownerLogin: SOURCE_ORG_LOGIN,
  name: 'service-core',
  fullName: `${SOURCE_ORG_LOGIN}/service-core`,
  defaultBranch: 'main',
  archived: false,
};

const DEST_TRANSFERRED_REPO: SyntheticRepository = {
  id: 301,
  ownerId: DEST_ORG_ID,
  ownerLogin: DEST_ORG_LOGIN,
  name: 'service-core',
  fullName: `${DEST_ORG_LOGIN}/service-core`,
  defaultBranch: 'main',
  archived: false,
};

const SOURCE_SIMILAR_REPO: SyntheticRepository = {
  id: 302,
  ownerId: SOURCE_ORG_ID,
  ownerLogin: SOURCE_ORG_LOGIN,
  name: 'service-core-ops',
  fullName: `${SOURCE_ORG_LOGIN}/service-core-ops`,
  defaultBranch: 'main',
  archived: false,
};

const DEST_SIMILAR_REPO: SyntheticRepository = {
  id: 303,
  ownerId: DEST_ORG_ID,
  ownerLogin: DEST_ORG_LOGIN,
  name: 'service-core-ops',
  fullName: `${DEST_ORG_LOGIN}/service-core-ops`,
  defaultBranch: 'main',
  archived: false,
};

interface SignedDelivery {
  readonly deliveryId: string;
  readonly event: 'installation' | 'installation_repositories';
  readonly body: Buffer;
  readonly signature: string;
  readonly headers: Readonly<{
    'x-github-event': 'installation' | 'installation_repositories';
    'x-github-delivery': string;
    'x-hub-signature-256': string;
  }>;
}

function buildSignedDelivery(
  secret: Buffer,
  input:
    | {
        readonly event: 'installation';
        readonly action: 'created';
        readonly installationId: number;
        readonly accountId: number;
        readonly deliveryId?: string;
      }
    | {
        readonly event: 'installation_repositories';
        readonly action: 'added' | 'removed';
        readonly installationId: number;
        readonly accountId: number;
        readonly addedIds: readonly number[];
        readonly removedIds: readonly number[];
        readonly deliveryId?: string;
      },
): SignedDelivery {
  const deliveryId = input.deliveryId ?? randomUUID();
  const payload =
    input.event === 'installation'
      ? {
          action: input.action,
          installation: {
            id: input.installationId,
            app_id: APP_ID,
            account: { id: input.accountId },
          },
        }
      : {
          action: input.action,
          repository_selection: 'selected',
          repositories_added: input.addedIds.map((id) => ({ id })),
          repositories_removed: input.removedIds.map((id) => ({ id })),
          installation: {
            id: input.installationId,
            app_id: APP_ID,
            account: { id: input.accountId },
          },
        };
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  return {
    deliveryId,
    event: input.event,
    body,
    signature,
    headers: {
      'x-github-event': input.event,
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': signature,
    },
  };
}

type InventoryFault = 'pass-one-503' | 'pass-two-503';

interface LoopbackGitHubServer {
  readonly origin: string;
  readonly keyPath: string;
  sourceInventory: readonly SyntheticRepository[];
  destinationInventory: readonly SyntheticRepository[];
  queueSourceInventoryFault(fault: InventoryFault): void;
  readonly stats: {
    totalCalls: number;
    sourceInventoryCalls: number;
    destinationInventoryCalls: number;
    serverFailure: boolean;
  };
  close(): Promise<void>;
}

async function startLoopbackGitHubServer(root: string): Promise<LoopbackGitHubServer> {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPath = join(root, 'key.pem');
  await writeFile(keyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
  });

  const server: Server = createServer();
  const state: LoopbackGitHubServer = {
    origin: '',
    keyPath,
    sourceInventory: [SOURCE_TRANSFERRED_REPO, SOURCE_SIMILAR_REPO],
    destinationInventory: [DEST_SIMILAR_REPO],
    queueSourceInventoryFault(fault: InventoryFault) {
      faultQueue.push(fault);
    },
    stats: {
      totalCalls: 0,
      sourceInventoryCalls: 0,
      destinationInventoryCalls: 0,
      serverFailure: false,
    },
    async close() {
      server.closeAllConnections();
      if (server.listening) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  };

  const faultQueue: InventoryFault[] = [];
  let failSecondPass = false;

  server.on('request', (request, response) => {
    state.stats.totalCalls++;
    const json = (value: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const authorization = request.headers.authorization ?? '';

    if (request.url?.startsWith('/installation/repositories?')) {
      if (authorization === `Bearer ${SOURCE_CREDENTIAL}`) {
        state.stats.sourceInventoryCalls++;
        if (failSecondPass) {
          failSecondPass = false;
          return json({ message: 'synthetic interrupted verification inventory read' }, 503);
        }
        const fault = faultQueue.shift();
        if (fault === 'pass-one-503') {
          return json({ message: 'synthetic interrupted inventory read' }, 503);
        }
        if (fault === 'pass-two-503') {
          failSecondPass = true;
        }
        return json({
          total_count: state.sourceInventory.length,
          repositories: state.sourceInventory.map((repo) => ({
            id: repo.id,
            owner: { id: repo.ownerId, login: repo.ownerLogin },
            name: repo.name,
            full_name: repo.fullName,
            default_branch: repo.defaultBranch,
            archived: repo.archived,
          })),
        });
      }
      if (authorization === `Bearer ${DEST_CREDENTIAL}`) {
        state.stats.destinationInventoryCalls++;
        return json({
          total_count: state.destinationInventory.length,
          repositories: state.destinationInventory.map((repo) => ({
            id: repo.id,
            owner: { id: repo.ownerId, login: repo.ownerLogin },
            name: repo.name,
            full_name: repo.fullName,
            default_branch: repo.defaultBranch,
            archived: repo.archived,
          })),
        });
      }
      state.stats.serverFailure = true;
      return json({}, 401);
    }

    const token = authorization.slice('Bearer '.length);
    const parts = token.split('.');
    if (
      parts.length !== 3 ||
      !verify(
        'RSA-SHA256',
        Buffer.from(`${parts[0]}.${parts[1]}`),
        pair.publicKey,
        Buffer.from(parts[2] ?? '', 'base64url'),
      )
    ) {
      state.stats.serverFailure = true;
      return json({}, 401);
    }
    try {
      const claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >;
      if (
        claims.iss !== 'Iv1.synthetic' ||
        typeof claims.exp !== 'number' ||
        claims.exp <= Date.now() / 1000
      ) {
        throw new Error('Invalid synthetic App identity');
      }
    } catch {
      state.stats.serverFailure = true;
      return json({}, 401);
    }

    if (request.url === '/app') return json({ id: APP_ID });
    if (request.url === `/app/installations/${SOURCE_INSTALLATION_ID}`) {
      return json({
        id: SOURCE_INSTALLATION_ID,
        app_id: APP_ID,
        account: { id: SOURCE_ORG_ID },
        repository_selection: 'selected',
        updated_at: '2026-11-13T00:00:00Z',
        suspended_at: null,
      });
    }
    if (request.url === `/app/installations/${DEST_INSTALLATION_ID}`) {
      return json({
        id: DEST_INSTALLATION_ID,
        app_id: APP_ID,
        account: { id: DEST_ORG_ID },
        repository_selection: 'selected',
        updated_at: '2026-11-13T00:00:00Z',
        suspended_at: null,
      });
    }
    if (
      request.url === `/app/installations/${SOURCE_INSTALLATION_ID}/access_tokens` &&
      request.method === 'POST'
    ) {
      return json(
        {
          token: SOURCE_CREDENTIAL,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { metadata: 'read' },
        },
        201,
      );
    }
    if (
      request.url === `/app/installations/${DEST_INSTALLATION_ID}/access_tokens` &&
      request.method === 'POST'
    ) {
      return json(
        {
          token: DEST_CREDENTIAL,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { metadata: 'read' },
        },
        201,
      );
    }

    state.stats.serverFailure = true;
    return json({}, 400);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    await state.close();
    throw new Error('Owned loopback GitHub server unavailable');
  }
  return {
    ...state,
    origin: `http://127.0.0.1:${address.port}`,
    get sourceInventory() {
      return state.sourceInventory;
    },
    set sourceInventory(value: readonly SyntheticRepository[]) {
      state.sourceInventory = value;
    },
    get destinationInventory() {
      return state.destinationInventory;
    },
    set destinationInventory(value: readonly SyntheticRepository[]) {
      state.destinationInventory = value;
    },
  };
}

interface TenantRepositoryReadback {
  readonly repositoryId: string;
  readonly tenantId: string;
  readonly organizationId: string;
  readonly installationId: string;
  readonly githubRepoId: string;
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly archived: boolean;
  readonly bound: boolean;
}

interface TenantReceiptReadback {
  readonly deliveryId: string;
  readonly expectedRevision: string;
  readonly revision: string;
  readonly state: 'active' | 'suspended' | 'deleted';
  readonly observationSha256: string;
  readonly observedRepositoryIds: readonly string[];
}

interface TenantSessionReadback {
  readonly organizationGithubId: string;
  readonly organizationLogin: string;
  readonly githubInstallationId: string;
  readonly revision: string | null;
  readonly state: string | null;
  readonly repositories: readonly TenantRepositoryReadback[];
  readonly boundRepositoryIds: readonly string[];
  readonly receipts: readonly TenantReceiptReadback[];
}

function canonicalObservationDigest(observation: LifecycleControlObservation): string {
  return createHash('sha256').update(JSON.stringify(observation)).digest('hex');
}

/**
 * In-memory dual-tenant control and tenant-session model mirroring migration 0034
 * for ungated offline loopback protocol tests when PostgreSQL binaries are absent.
 */
function createInMemoryDualTenantHarness() {
  interface Partition {
    readonly tenantId: string;
    readonly organizationId: string;
    readonly organizationGithubId: string;
    readonly organizationLogin: string;
    readonly installationId: string;
    readonly githubInstallationId: string;
    revision: number;
    state: 'active' | 'suspended' | 'deleted';
    readonly repositories: Map<
      string,
      {
        repositoryId: string;
        fullName: string;
        defaultBranch: string;
        archived: boolean;
      }
    >;
    readonly boundRepoIds: Set<string>;
    readonly receipts: Map<
      string,
      {
        deliveryId: string;
        expectedRevision: string;
        revision: string;
        state: 'active' | 'suspended' | 'deleted';
        observationJson: string;
        observationSha256: string;
        observedRepositoryIds: string[];
      }
    >;
  }

  function makePartition(
    organizationGithubId: string,
    organizationLogin: string,
    githubInstallationId: string,
  ): Partition {
    return {
      tenantId: randomUUID(),
      organizationId: randomUUID(),
      organizationGithubId,
      organizationLogin,
      installationId: randomUUID(),
      githubInstallationId,
      revision: 0,
      state: 'active',
      repositories: new Map(),
      boundRepoIds: new Set(),
      receipts: new Map(),
    };
  }

  const source = makePartition(
    String(SOURCE_ORG_ID),
    SOURCE_ORG_LOGIN,
    String(SOURCE_INSTALLATION_ID),
  );
  const destination = makePartition(
    String(DEST_ORG_ID),
    DEST_ORG_LOGIN,
    String(DEST_INSTALLATION_ID),
  );

  function controlFor(partition: Partition): InstallationControl {
    const currentBinding = (): LifecycleControlBinding =>
      Object.freeze({
        tenantId: partition.tenantId,
        organizationId: partition.organizationId,
        organizationGithubId: partition.organizationGithubId,
        installationId: partition.installationId,
        githubInstallationId: partition.githubInstallationId,
        app: 'review',
        githubAppId: String(APP_ID),
        revision: String(partition.revision),
        state: partition.state,
      });

    return {
      async read() {
        return currentBinding();
      },
      async apply(input): Promise<LifecycleControlResult> {
        const observationJson = JSON.stringify(input.observation);
        if (
          input.observation.installationId !== partition.githubInstallationId ||
          input.observation.appId !== String(APP_ID) ||
          input.observation.accountId !== partition.organizationGithubId
        ) {
          throw new Error('invalid installation observation');
        }
        const prior = partition.receipts.get(input.deliveryId);
        if (prior) {
          if (prior.observationJson !== observationJson) {
            throw new Error('installation receipt conflict');
          }
          return Object.freeze({
            status: 'replayed',
            revision: prior.revision,
            state: prior.state,
          });
        }
        if (
          input.expectedRevision !== String(partition.revision) ||
          input.expectedBinding.state !== partition.state
        ) {
          throw new Error('installation revision changed');
        }
        const nextRevision = partition.revision + 1;
        const selected = new Set<string>();
        for (const repo of input.observation.repositories) {
          if (repo.ownerId !== partition.organizationGithubId) {
            throw new Error('invalid installation repository');
          }
          selected.add(repo.id);
          const existing = partition.repositories.get(repo.id);
          partition.repositories.set(repo.id, {
            repositoryId: existing?.repositoryId ?? randomUUID(),
            fullName: repo.fullName,
            defaultBranch: repo.defaultBranch,
            archived: repo.archived,
          });
        }
        partition.boundRepoIds.clear();
        for (const id of selected) partition.boundRepoIds.add(id);
        partition.revision = nextRevision;
        partition.state = input.observation.state;
        partition.receipts.set(input.deliveryId, {
          deliveryId: input.deliveryId,
          expectedRevision: input.expectedRevision,
          revision: String(nextRevision),
          state: input.observation.state,
          observationJson,
          observationSha256: canonicalObservationDigest(input.observation),
          observedRepositoryIds: [...selected].sort((a, b) => Number(a) - Number(b)),
        });
        return Object.freeze({
          status: 'applied',
          revision: String(nextRevision),
          state: input.observation.state,
        });
      },
    };
  }

  function readSession(partition: Partition): TenantSessionReadback {
    const repositories: TenantRepositoryReadback[] = [...partition.repositories.entries()]
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([githubRepoId, repo]) => ({
        repositoryId: repo.repositoryId,
        tenantId: partition.tenantId,
        organizationId: partition.organizationId,
        installationId: partition.installationId,
        githubRepoId,
        fullName: repo.fullName,
        defaultBranch: repo.defaultBranch,
        archived: repo.archived,
        bound: partition.boundRepoIds.has(githubRepoId),
      }));
    const receipts: TenantReceiptReadback[] = [...partition.receipts.values()]
      .sort((a, b) => Number(a.revision) - Number(b.revision))
      .map((receipt) => ({
        deliveryId: receipt.deliveryId,
        expectedRevision: receipt.expectedRevision,
        revision: receipt.revision,
        state: receipt.state,
        observationSha256: receipt.observationSha256,
        observedRepositoryIds: [...receipt.observedRepositoryIds],
      }));
    return {
      organizationGithubId: partition.organizationGithubId,
      organizationLogin: partition.organizationLogin,
      githubInstallationId: partition.githubInstallationId,
      revision: partition.revision === 0 ? null : String(partition.revision),
      state: partition.revision === 0 ? null : partition.state,
      repositories,
      boundRepositoryIds: [...partition.boundRepoIds].sort((a, b) => Number(a) - Number(b)),
      receipts,
    };
  }

  function hasEffectiveAccess(partition: Partition, repositoryId: string): boolean {
    for (const [githubRepoId, repo] of partition.repositories) {
      if (repo.repositoryId === repositoryId) {
        return (
          partition.state === 'active' && !repo.archived && partition.boundRepoIds.has(githubRepoId)
        );
      }
    }
    return false;
  }

  return {
    source,
    destination,
    sourceControl: controlFor(source),
    destinationControl: controlFor(destination),
    readSourceSession: () => readSession(source),
    readDestinationSession: () => readSession(destination),
    canSourceAccess: (repositoryId: string) => hasEffectiveAccess(source, repositoryId),
    canDestinationAccess: (repositoryId: string) => hasEffectiveAccess(destination, repositoryId),
  };
}

async function withLoopbackFetch<T>(origin: string, operation: () => Promise<T>): Promise<T> {
  const nativeFetch = globalThis.fetch;
  const parsedOrigin = new URL(origin);
  const testFetch: typeof fetch = (input, init) => {
    const sourceUrl = new URL(input instanceof globalThis.Request ? input.url : String(input));
    if (sourceUrl.origin !== 'https://api.github.com') {
      throw new Error('Unexpected installation origin');
    }
    return nativeFetch(new URL(sourceUrl.pathname + sourceUrl.search, parsedOrigin), init);
  };
  globalThis.fetch = testFetch;
  try {
    return await operation();
  } finally {
    globalThis.fetch = nativeFetch;
  }
}

describe('transfer after scope removal with synthetic authoritative inventory reads (offline loopback protocol)', () => {
  async function runOfflineTransferScenario(interruptInventoryBeforeRemoval: boolean) {
    const root = await mkdtemp(join(tmpdir(), 'installation-transfer-offline-'));
    const github = await startLoopbackGitHubServer(root);
    const secret = Buffer.from(randomUUID(), 'utf8');
    const harness = createInMemoryDualTenantHarness();

    const acquire = (binding: LifecycleControlBinding, signal: AbortSignal) =>
      captureConfiguredInstallationLifecycle(
        binding,
        { clientId: 'Iv1.synthetic', privateKeyPath: github.keyPath },
        signal,
      );

    const reconcile = (control: InstallationControl, delivery: SignedDelivery) =>
      reconcileSignedInstallationWebhook(
        control,
        acquire,
        { app: 'review' },
        {
          body: delivery.body,
          signature: delivery.signature,
          secret,
          deliveryId: delivery.deliveryId,
          event: delivery.event,
        },
      );

    try {
      await withLoopbackFetch(github.origin, async () => {
        // 1. Seed independent source and destination installations.
        const sourceSeed = buildSignedDelivery(secret, {
          event: 'installation',
          action: 'created',
          installationId: SOURCE_INSTALLATION_ID,
          accountId: SOURCE_ORG_ID,
        });
        const destSeed = buildSignedDelivery(secret, {
          event: 'installation',
          action: 'created',
          installationId: DEST_INSTALLATION_ID,
          accountId: DEST_ORG_ID,
        });

        expect(await reconcile(harness.sourceControl, sourceSeed)).toEqual({
          status: 'applied',
          revision: '1',
          state: 'active',
        });
        expect(await reconcile(harness.destinationControl, destSeed)).toEqual({
          status: 'applied',
          revision: '1',
          state: 'active',
        });

        const sourceAfterSeed = harness.readSourceSession();
        const destAfterSeed = harness.readDestinationSession();
        expect(sourceAfterSeed.boundRepositoryIds).toEqual(['301', '302']);
        expect(
          sourceAfterSeed.repositories.map((repo) => [repo.githubRepoId, repo.fullName]),
        ).toEqual([
          ['301', SOURCE_TRANSFERRED_REPO.fullName],
          ['302', SOURCE_SIMILAR_REPO.fullName],
        ]);
        expect(destAfterSeed.boundRepositoryIds).toEqual(['303']);
        expect(
          destAfterSeed.repositories.map((repo) => [repo.githubRepoId, repo.fullName]),
        ).toEqual([['303', DEST_SIMILAR_REPO.fullName]]);
        const sourceRepo301Id = sourceAfterSeed.repositories[0]!.repositoryId;
        const sourceRepo302Id = sourceAfterSeed.repositories[1]!.repositoryId;
        const destRepo303Id = destAfterSeed.repositories[0]!.repositoryId;

        // 2. Prepare source removal delivery; optionally interrupt authoritative reads first.
        github.sourceInventory = [SOURCE_SIMILAR_REPO];
        const sourceRemoval = buildSignedDelivery(secret, {
          event: 'installation_repositories',
          action: 'removed',
          installationId: SOURCE_INSTALLATION_ID,
          accountId: SOURCE_ORG_ID,
          addedIds: [],
          removedIds: [SOURCE_TRANSFERRED_REPO.id],
        });

        if (interruptInventoryBeforeRemoval) {
          github.queueSourceInventoryFault('pass-one-503');
          await expect(reconcile(harness.sourceControl, sourceRemoval)).rejects.toMatchObject({
            reason: 'unavailable',
          });
          expect(harness.readSourceSession()).toEqual(sourceAfterSeed);
          expect(harness.readDestinationSession()).toEqual(destAfterSeed);
          expect(harness.canSourceAccess(sourceRepo301Id)).toBe(true);

          github.queueSourceInventoryFault('pass-two-503');
          await expect(reconcile(harness.sourceControl, sourceRemoval)).rejects.toMatchObject({
            reason: 'unavailable',
          });
          expect(harness.readSourceSession()).toEqual(sourceAfterSeed);
          expect(harness.readDestinationSession()).toEqual(destAfterSeed);
          expect(harness.canSourceAccess(sourceRepo301Id)).toBe(true);
        }

        // Apply source removal with the original delivery ID.
        expect(await reconcile(harness.sourceControl, sourceRemoval)).toEqual({
          status: 'applied',
          revision: '2',
          state: 'active',
        });

        const sourceAfterRemoval = harness.readSourceSession();
        expect(sourceAfterRemoval.revision).toBe('2');
        expect(sourceAfterRemoval.boundRepositoryIds).toEqual(['302']);
        expect(sourceAfterRemoval.repositories).toEqual([
          {
            repositoryId: sourceRepo301Id,
            tenantId: harness.source.tenantId,
            organizationId: harness.source.organizationId,
            installationId: harness.source.installationId,
            githubRepoId: '301',
            fullName: SOURCE_TRANSFERRED_REPO.fullName,
            defaultBranch: 'main',
            archived: false,
            bound: false,
          },
          {
            repositoryId: sourceRepo302Id,
            tenantId: harness.source.tenantId,
            organizationId: harness.source.organizationId,
            installationId: harness.source.installationId,
            githubRepoId: '302',
            fullName: SOURCE_SIMILAR_REPO.fullName,
            defaultBranch: 'main',
            archived: false,
            bound: true,
          },
        ]);
        expect(sourceAfterRemoval.receipts).toHaveLength(2);
        expect(sourceAfterRemoval.receipts[0]).toMatchObject({
          deliveryId: sourceSeed.deliveryId,
          expectedRevision: '0',
          revision: '1',
          state: 'active',
          observedRepositoryIds: ['301', '302'],
        });
        expect(sourceAfterRemoval.receipts[1]).toMatchObject({
          deliveryId: sourceRemoval.deliveryId,
          expectedRevision: '1',
          revision: '2',
          state: 'active',
          observedRepositoryIds: ['302'],
        });
        expect(sourceAfterRemoval.receipts[1]!.observationSha256).toMatch(/^[a-f0-9]{64}$/);
        expect(harness.canSourceAccess(sourceRepo301Id)).toBe(false);
        expect(harness.canSourceAccess(sourceRepo302Id)).toBe(true);
        expect(harness.readDestinationSession()).toEqual(destAfterSeed);

        // 3. Transfer repository 301 to destination and apply destination addition.
        github.destinationInventory = [DEST_TRANSFERRED_REPO, DEST_SIMILAR_REPO];
        const destAddition = buildSignedDelivery(secret, {
          event: 'installation_repositories',
          action: 'added',
          installationId: DEST_INSTALLATION_ID,
          accountId: DEST_ORG_ID,
          addedIds: [DEST_TRANSFERRED_REPO.id],
          removedIds: [],
        });

        expect(await reconcile(harness.destinationControl, destAddition)).toEqual({
          status: 'applied',
          revision: '2',
          state: 'active',
        });

        const destAfterAddition = harness.readDestinationSession();
        expect(destAfterAddition.revision).toBe('2');
        expect(destAfterAddition.boundRepositoryIds).toEqual(['301', '303']);
        const destRepo301Id = destAfterAddition.repositories[0]!.repositoryId;
        expect(destRepo301Id).not.toBe(sourceRepo301Id);
        expect(destAfterAddition.repositories).toEqual([
          {
            repositoryId: destRepo301Id,
            tenantId: harness.destination.tenantId,
            organizationId: harness.destination.organizationId,
            installationId: harness.destination.installationId,
            githubRepoId: '301',
            fullName: DEST_TRANSFERRED_REPO.fullName,
            defaultBranch: 'main',
            archived: false,
            bound: true,
          },
          {
            repositoryId: destRepo303Id,
            tenantId: harness.destination.tenantId,
            organizationId: harness.destination.organizationId,
            installationId: harness.destination.installationId,
            githubRepoId: '303',
            fullName: DEST_SIMILAR_REPO.fullName,
            defaultBranch: 'main',
            archived: false,
            bound: true,
          },
        ]);
        expect(destAfterAddition.receipts).toHaveLength(2);
        expect(destAfterAddition.receipts[0]).toMatchObject({
          deliveryId: destSeed.deliveryId,
          expectedRevision: '0',
          revision: '1',
          state: 'active',
          observedRepositoryIds: ['303'],
        });
        expect(destAfterAddition.receipts[1]).toMatchObject({
          deliveryId: destAddition.deliveryId,
          expectedRevision: '1',
          revision: '2',
          state: 'active',
          observedRepositoryIds: ['301', '303'],
        });
        expect(destAfterAddition.receipts[1]!.observationSha256).toMatch(/^[a-f0-9]{64}$/);
        expect(harness.canDestinationAccess(destRepo301Id)).toBe(true);
        expect(harness.canDestinationAccess(destRepo303Id)).toBe(true);
        expect(harness.canSourceAccess(sourceRepo301Id)).toBe(false);
        expect(harness.canSourceAccess(destRepo301Id)).toBe(false);
        expect(harness.readSourceSession()).toEqual(sourceAfterRemoval);

        // 4. Redeliver the exact original source removal event.
        expect(await reconcile(harness.sourceControl, sourceRemoval)).toEqual({
          status: 'replayed',
          revision: '2',
          state: 'active',
        });

        expect(harness.readSourceSession()).toEqual(sourceAfterRemoval);
        expect(harness.readDestinationSession()).toEqual(destAfterAddition);
        expect(harness.canSourceAccess(sourceRepo301Id)).toBe(false);
        expect(harness.canSourceAccess(sourceRepo302Id)).toBe(true);
        expect(harness.canDestinationAccess(destRepo301Id)).toBe(true);
        expect(harness.canDestinationAccess(destRepo303Id)).toBe(true);

        // 5. Cross-tenant replay of source removal against destination fails before acquisition.
        const callsBeforeCrossTenant = github.stats.totalCalls;
        await expect(reconcile(harness.destinationControl, sourceRemoval)).rejects.toMatchObject({
          reason: 'configuration',
        });
        expect(github.stats.totalCalls).toBe(callsBeforeCrossTenant);
        expect(harness.readSourceSession()).toEqual(sourceAfterRemoval);
        expect(harness.readDestinationSession()).toEqual(destAfterAddition);

        // 6. Conflicting observation for the reused removal delivery ID fails closed.
        github.sourceInventory = [SOURCE_TRANSFERRED_REPO, SOURCE_SIMILAR_REPO];
        await expect(reconcile(harness.sourceControl, sourceRemoval)).rejects.toMatchObject({
          reason: 'unavailable',
        });
        github.sourceInventory = [SOURCE_SIMILAR_REPO];
        expect(harness.readSourceSession()).toEqual(sourceAfterRemoval);
        expect(harness.readDestinationSession()).toEqual(destAfterAddition);
        expect(harness.canSourceAccess(sourceRepo301Id)).toBe(false);
        expect(harness.canDestinationAccess(destRepo301Id)).toBe(true);
      });

      expect(github.stats.serverFailure).toBe(false);
    } finally {
      await github.close();
      await rm(root, { recursive: true, force: true });
    }
  }

  it('reconciles source removal, destination transfer addition, and late original removal replay without cross-tenant drift', async () => {
    await runOfflineTransferScenario(false);
  }, 30_000);

  it('preserves pre-removal scope when inventory reads are interrupted before removal and converges across transfer and replay', async () => {
    await runOfflineTransferScenario(true);
  }, 30_000);

  it('documents replay inputs, expected observations, and limits of the offline proof', () => {
    const doc = readFileSync(
      new URL('../../../docs/architecture/transfer-after-scope-removal.md', import.meta.url),
      'utf8',
    );
    expect(doc).toContain('## Seeded topology and replay inputs');
    expect(doc).toContain('## Expected observations after each commit');
    expect(doc).toContain('## Fixture gating and local commands');
    expect(doc).toContain('## Limits of the offline proof');
    expect(doc).toContain('service-core-ops');
    expect(doc).toContain('CTR_INSTALLATION_INTEGRATION=1');
  });
});

function waitForFixtureMessage(
  child: ChildProcess,
  expected: string,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Owned fixture readiness timed out'));
    }, 30_000);
    const exited = () => {
      cleanup();
      reject(new Error('Owned fixture exited'));
    };
    const received = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      const record = value as Record<string, unknown>;
      if (record.type === expected) {
        cleanup();
        resolve(record);
      } else if (record.type === 'failure') {
        exited();
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.removeListener('exit', exited);
      child.removeListener('message', received);
    };
    child.once('exit', exited);
    child.on('message', received);
  });
}

function buildDualTenantFixtureHostSource(lifecycleFixtureUrl: string): string {
  return `import { randomUUID } from 'node:crypto';
import { startInstallationLifecycleFixture } from ${JSON.stringify(lifecycleFixtureUrl)};

let fixture;
let stopping = false;

async function stop() {
  if (stopping) return;
  stopping = true;
  await fixture?.close();
  if (process.connected) process.disconnect();
}

process.once('disconnect', () => { void stop(); });
process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });

try {
  fixture = await startInstallationLifecycleFixture();
  if (stopping || !process.connected) {
    await fixture.close();
  } else {
    const schema = fixture.schema;
    const destinationOrganizationId = randomUUID();
    const destinationInstallationId = randomUUID();
    const destinationControlRole = 'destination_control';
    const destinationControlPassword = randomUUID();

    await fixture.admin.query(
      \`INSERT INTO "\${schema}".organizations(id, tenant_id, github_org_id, login) VALUES($1, $2, ${DEST_ORG_ID}, '${DEST_ORG_LOGIN}')\`,
      [destinationOrganizationId, fixture.otherTenantId],
    );
    await fixture.admin.query(
      \`INSERT INTO "\${schema}".installations(id, tenant_id, organization_id, github_installation_id, app_slug, app_namespace, github_app_id) VALUES($1, $2, $3, ${DEST_INSTALLATION_ID}, 'review', 'review', ${APP_ID})\`,
      [destinationInstallationId, fixture.otherTenantId, destinationOrganizationId],
    );
    await fixture.admin.query(
      \`CREATE ROLE \${destinationControlRole} LOGIN PASSWORD '\${destinationControlPassword}'\`,
    );
    await fixture.admin.query(\`GRANT USAGE ON SCHEMA "\${schema}" TO \${destinationControlRole}\`);
    await fixture.admin.query(
      \`GRANT EXECUTE ON FUNCTION "\${schema}".installation_lifecycle_read(text), "\${schema}".installation_lifecycle_apply(text,uuid,bigint,jsonb,jsonb) TO \${destinationControlRole}\`,
    );
    await fixture.owner.query(
      \`INSERT INTO "\${schema}".installation_control_grants(role_oid, role_name, routing_tenant, organization_id, installation_id, app_namespace, github_app_id)
       SELECT oid, rolname, $1, $2, $3, 'review', ${APP_ID} FROM pg_roles WHERE rolname = $4\`,
      [fixture.otherTenantId, destinationOrganizationId, destinationInstallationId, destinationControlRole],
    );

    const buildUrl = (username, password, searchPathPublic = false) => {
      const url = new URL('postgresql://localhost/postgres');
      url.username = username;
      url.password = password;
      url.searchParams.set('host', String(fixture.owner.options.host));
      url.searchParams.set('port', String(fixture.owner.options.port));
      if (searchPathPublic) url.searchParams.set('options', '-c search_path=public');
      return url.toString();
    };

    const createTenantSessionRole = async (roleName) => {
      const password = randomUUID();
      await fixture.admin.query(\`CREATE ROLE \${roleName} LOGIN PASSWORD '\${password}'\`);
      await fixture.admin.query(\`GRANT USAGE ON SCHEMA "\${schema}" TO \${roleName}\`);
      await fixture.admin.query(
        \`GRANT SELECT ON "\${schema}".organizations, "\${schema}".installation_lifecycle_state, "\${schema}".installation_lifecycle_receipts TO \${roleName}\`,
      );
      for (const table of ['installations', 'repositories', 'repository_installation_bindings']) {
        await fixture.admin.query(\`GRANT SELECT, UPDATE ON "\${schema}"."\${table}" TO \${roleName}\`);
      }
      for (const table of ['pull_requests', 'commit_snapshots', 'review_runs']) {
        await fixture.admin.query(\`GRANT SELECT, INSERT, UPDATE ON "\${schema}"."\${table}" TO \${roleName}\`);
      }
      await fixture.admin.query(
        \`GRANT SELECT, INSERT ON "\${schema}".review_execution_evidence TO \${roleName}\`,
      );
      return buildUrl(roleName, password);
    };

    const sourceSessionUrl = await createTenantSessionRole('source_tenant_session');
    const destinationSessionUrl = await createTenantSessionRole('destination_tenant_session');
    const destinationControlUrl = buildUrl(destinationControlRole, destinationControlPassword, true);

    process.on('message', (message) => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'stop') {
        void stop();
      } else if (message.type === 'inspect') {
        void (async () => {
          if (!fixture || stopping) return;
          const proof = await fixture.admin.query(
            \`SELECT
               (SELECT count(*)::int FROM "\${schema}".webhook_installation_routes WHERE installation_id = $1) AS "sourceRoutes",
               (SELECT count(*)::int FROM "\${schema}".webhook_installation_routes WHERE installation_id = $2) AS "destinationRoutes",
               (SELECT count(*)::int FROM "\${schema}".installation_lifecycle_receipts) AS "totalReceipts",
               (SELECT count(*)::int FROM "\${schema}".repository_installation_bindings) AS "totalBindings"\`,
            [fixture.installationId, destinationInstallationId],
          );
          if (process.connected) process.send?.({ type: 'inspection', ...proof.rows[0] });
        })().catch(() => {
          if (process.connected) process.send?.({ type: 'failure' });
        });
      }
    });

    process.send?.({
      type: 'ready',
      schema,
      source: {
        tenantId: fixture.tenantId,
        organizationId: fixture.organizationId,
        installationId: fixture.installationId,
        controlUrl: fixture.connectionString,
        sessionUrl: sourceSessionUrl,
      },
      destination: {
        tenantId: fixture.otherTenantId,
        organizationId: destinationOrganizationId,
        installationId: destinationInstallationId,
        controlUrl: destinationControlUrl,
        sessionUrl: destinationSessionUrl,
      },
    });
  }
} catch {
  process.exitCode = 1;
  if (process.connected) process.send?.({ type: 'failure' });
  await stop();
}
`;
}

async function readTenantSession(
  database: TenantDatabase,
  tenantId: string,
): Promise<TenantSessionReadback> {
  return database.transaction(tenantId, async (queries) => {
    const identity = await queries.query<{
      organizationGithubId: string;
      organizationLogin: string;
      githubInstallationId: string;
    }>(
      `SELECT o.github_org_id::text AS "organizationGithubId",
              o.login AS "organizationLogin",
              i.github_installation_id::text AS "githubInstallationId"
       FROM organizations o
       JOIN installations i ON i.organization_id = o.id AND i.tenant_id = o.tenant_id
       ORDER BY i.github_installation_id`,
    );
    expect(identity.rows).toHaveLength(1);

    const lifecycle = await queries.query<{ revision: string; state: string }>(
      `SELECT revision::text AS "revision", state
       FROM installation_lifecycle_state
       ORDER BY installation_id`,
    );
    expect(lifecycle.rows.length).toBeLessThanOrEqual(1);

    const repositories = await queries.query<TenantRepositoryReadback>(
      `SELECT r.id AS "repositoryId",
              r.tenant_id AS "tenantId",
              r.organization_id AS "organizationId",
              r.installation_id AS "installationId",
              r.github_repo_id::text AS "githubRepoId",
              r.full_name AS "fullName",
              r.default_branch AS "defaultBranch",
              r.archived,
              EXISTS(
                SELECT 1
                FROM repository_installation_bindings b
                WHERE b.tenant_id = r.tenant_id
                  AND b.repository_id = r.id
                  AND b.installation_id = r.installation_id
                  AND b.app_namespace = 'review'
              ) AS "bound"
       FROM repositories r
       ORDER BY r.github_repo_id`,
    );

    const bound = await queries.query<{ githubRepoId: string }>(
      `SELECT r.github_repo_id::text AS "githubRepoId"
       FROM repository_installation_bindings b
       JOIN repositories r ON r.id = b.repository_id AND r.tenant_id = b.tenant_id
       WHERE b.app_namespace = 'review'
       ORDER BY r.github_repo_id`,
    );

    const receipts = await queries.query<TenantReceiptReadback>(
      `SELECT delivery_id AS "deliveryId",
              expected_revision::text AS "expectedRevision",
              revision::text AS "revision",
              state,
              observation_sha256 AS "observationSha256",
              ARRAY(
                SELECT (repo->>'id')::text
                FROM jsonb_array_elements(observation->'repositories') repo
                ORDER BY (repo->>'id')::bigint
              ) AS "observedRepositoryIds"
       FROM installation_lifecycle_receipts
       ORDER BY revision`,
    );

    return {
      organizationGithubId: identity.rows[0]!.organizationGithubId,
      organizationLogin: identity.rows[0]!.organizationLogin,
      githubInstallationId: identity.rows[0]!.githubInstallationId,
      revision: lifecycle.rows[0]?.revision ?? null,
      state: lifecycle.rows[0]?.state ?? null,
      repositories: repositories.rows,
      boundRepositoryIds: bound.rows.map((row) => row.githubRepoId),
      receipts: receipts.rows,
    };
  });
}

function snapshotCaptureFor(
  installationId: number,
  repositoryId: number,
  fullName: string,
  pullNumber: number,
) {
  const [owner, repo] = fullName.split('/') as [string, string];
  const capture = {
    schemaVersion: 1 as const,
    app: 'review' as const,
    installationId,
    repositoryId,
    owner,
    repo,
    pullNumber,
    headSha: HEAD_SHA,
    baseSha: 'b'.repeat(40),
    mergeBaseSha: 'c'.repeat(40),
    files: [],
    diff: '',
  };
  return {
    snapshot: {
      ...capture,
      contentHash: createHash('sha256').update(JSON.stringify(capture)).digest('hex'),
    },
    pullRequest: {
      title: 'Transfer after scope removal fixture',
      authorLogin: 'fixture-author',
      baseRef: 'main',
      headRef: `topic-${pullNumber}`,
      state: 'open' as const,
    },
  };
}

describe.skipIf(!pgFixtureEnabled)(
  'transfer after scope removal with disposable PostgreSQL and service-roundtrip CLI',
  () => {
    async function runPostgresRoundtripScenario(interruptInventoryBeforeRemoval: boolean) {
      const root = await mkdtemp(join(tmpdir(), 'installation-transfer-pg-'));
      const loader = fileURLToPath(
        new URL('../../db/node_modules/tsx/dist/loader.mjs', import.meta.url),
      );
      const lifecycleFixtureUrl = pathToFileURL(
        fileURLToPath(
          new URL('../../db/test/support/installation-lifecycle-fixture.ts', import.meta.url),
        ),
      ).href;
      const fixtureHostPath = join(root, 'fixture-host.mts');
      await writeFile(fixtureHostPath, buildDualTenantFixtureHostSource(lifecycleFixtureUrl), {
        mode: 0o600,
      });

      const fixture = fork(fixtureHostPath, [], {
        execArgv: ['--import', loader],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      });
      fixture.stderr?.resume();
      fixture.on('error', () => {});
      const fixtureExit = new Promise<number | null>((resolve) => fixture.once('exit', resolve));

      const github = await startLoopbackGitHubServer(root);
      let sourceSessionDb: TenantDatabase | undefined;
      let destinationSessionDb: TenantDatabase | undefined;

      try {
        const ready = (await waitForFixtureMessage(fixture, 'ready')) as {
          schema: string;
          source: {
            tenantId: string;
            organizationId: string;
            installationId: string;
            controlUrl: string;
            sessionUrl: string;
          };
          destination: {
            tenantId: string;
            organizationId: string;
            installationId: string;
            controlUrl: string;
            sessionUrl: string;
          };
        };

        sourceSessionDb = openTenantDatabase({
          connectionString: ready.source.sessionUrl,
          schema: ready.schema,
          maxConnections: 2,
          transactionTimeoutMs: 30_000,
        });
        destinationSessionDb = openTenantDatabase({
          connectionString: ready.destination.sessionUrl,
          schema: ready.schema,
          maxConnections: 2,
          transactionTimeoutMs: 30_000,
        });
        const sourceAdmission = openCommitSnapshotStore(sourceSessionDb);
        const destinationAdmission = openCommitSnapshotStore(destinationSessionDb);

        const secret = Buffer.from(randomUUID(), 'utf8');
        const webhookSecretPath = join(root, 'hook-key');
        await writeFile(webhookSecretPath, secret, { mode: 0o600 });

        const sourceConfigPath = join(root, 'source-signed-config.json');
        const destConfigPath = join(root, 'dest-signed-config.json');
        await writeFile(
          sourceConfigPath,
          JSON.stringify({
            app: 'review',
            clientId: 'Iv1.synthetic',
            privateKeyPath: github.keyPath,
            databaseUrl: ready.source.controlUrl,
            schema: ready.schema,
            webhookSecretPath,
          }),
          { mode: 0o600 },
        );
        await writeFile(
          destConfigPath,
          JSON.stringify({
            app: 'review',
            clientId: 'Iv1.synthetic',
            privateKeyPath: github.keyPath,
            databaseUrl: ready.destination.controlUrl,
            schema: ready.schema,
            webhookSecretPath,
          }),
          { mode: 0o600 },
        );

        const writeDeliveryFiles = async (prefix: string, delivery: SignedDelivery) => {
          const bodyPath = join(root, `${prefix}-body.json`);
          const headersPath = join(root, `${prefix}-headers.json`);
          await writeFile(bodyPath, delivery.body, { mode: 0o600 });
          await writeFile(headersPath, JSON.stringify(delivery.headers), { mode: 0o600 });
          return { bodyPath, headersPath };
        };

        const runCli = (
          configPath: string,
          files: { readonly bodyPath: string; readonly headersPath: string },
        ) =>
          new Promise<{ code: number | null; stdout: string; stderr: string }>(
            (resolve, reject) => {
              const child = spawn(
                process.execPath,
                [
                  '--import',
                  loader,
                  '--import',
                  fileURLToPath(new URL('./support/loopback-fetch.mjs', import.meta.url)),
                  fileURLToPath(new URL('../src/cli.ts', import.meta.url)),
                  '--config',
                  configPath,
                  '--webhook-body',
                  files.bodyPath,
                  '--webhook-headers',
                  files.headersPath,
                ],
                {
                  env: {
                    ...process.env,
                    CTR_INSTALLATION_TEST_ORIGIN: github.origin,
                  },
                  stdio: ['ignore', 'pipe', 'pipe'],
                  timeout: 45_000,
                },
              );
              let stdout = '';
              let stderr = '';
              child.stdout.on('data', (chunk: Buffer) => {
                stdout += chunk.toString();
              });
              child.stderr.on('data', (chunk: Buffer) => {
                stderr += chunk.toString();
              });
              child.once('error', reject);
              child.once('close', (code) => resolve({ code, stdout, stderr }));
            },
          );

        const inspectAdmin = async () => {
          const response = waitForFixtureMessage(fixture, 'inspection');
          fixture.send({ type: 'inspect' }, () => {});
          return response;
        };

        // 1. Seed both independent installations through the real CLI.
        const sourceSeedDelivery = buildSignedDelivery(secret, {
          event: 'installation',
          action: 'created',
          installationId: SOURCE_INSTALLATION_ID,
          accountId: SOURCE_ORG_ID,
        });
        const destSeedDelivery = buildSignedDelivery(secret, {
          event: 'installation',
          action: 'created',
          installationId: DEST_INSTALLATION_ID,
          accountId: DEST_ORG_ID,
        });
        const sourceSeedFiles = await writeDeliveryFiles('source-seed', sourceSeedDelivery);
        const destSeedFiles = await writeDeliveryFiles('dest-seed', destSeedDelivery);

        const sourceSeedRun = await runCli(sourceConfigPath, sourceSeedFiles);
        expect(sourceSeedRun.code).toBe(0);
        expect(sourceSeedRun.stderr).toBe('');
        expect(JSON.parse(sourceSeedRun.stdout)).toEqual({
          status: 'applied',
          revision: '1',
          state: 'active',
        });

        const destSeedRun = await runCli(destConfigPath, destSeedFiles);
        expect(destSeedRun.code).toBe(0);
        expect(destSeedRun.stderr).toBe('');
        expect(JSON.parse(destSeedRun.stdout)).toEqual({
          status: 'applied',
          revision: '1',
          state: 'active',
        });

        const sourceAfterSeed = await readTenantSession(sourceSessionDb, ready.source.tenantId);
        const destAfterSeed = await readTenantSession(
          destinationSessionDb,
          ready.destination.tenantId,
        );
        expect(sourceAfterSeed.boundRepositoryIds).toEqual(['301', '302']);
        expect(
          sourceAfterSeed.repositories.map((repo) => [repo.githubRepoId, repo.fullName]),
        ).toEqual([
          ['301', SOURCE_TRANSFERRED_REPO.fullName],
          ['302', SOURCE_SIMILAR_REPO.fullName],
        ]);
        expect(destAfterSeed.boundRepositoryIds).toEqual(['303']);
        expect(
          destAfterSeed.repositories.map((repo) => [repo.githubRepoId, repo.fullName]),
        ).toEqual([['303', DEST_SIMILAR_REPO.fullName]]);
        const sourceRepo301Id = sourceAfterSeed.repositories[0]!.repositoryId;
        const sourceRepo302Id = sourceAfterSeed.repositories[1]!.repositoryId;
        const destRepo303Id = destAfterSeed.repositories[0]!.repositoryId;

        // 2. Retain exact signed source removal delivery on disk for retries and late replay.
        github.sourceInventory = [SOURCE_SIMILAR_REPO];
        const sourceRemovalDelivery = buildSignedDelivery(secret, {
          event: 'installation_repositories',
          action: 'removed',
          installationId: SOURCE_INSTALLATION_ID,
          accountId: SOURCE_ORG_ID,
          addedIds: [],
          removedIds: [SOURCE_TRANSFERRED_REPO.id],
        });
        const sourceRemovalFiles = await writeDeliveryFiles(
          'source-removal',
          sourceRemovalDelivery,
        );

        if (interruptInventoryBeforeRemoval) {
          github.queueSourceInventoryFault('pass-one-503');
          expect(await runCli(sourceConfigPath, sourceRemovalFiles)).toEqual({
            code: 1,
            stdout: '',
            stderr: 'Installation reconciliation unavailable\n',
          });
          expect(await readTenantSession(sourceSessionDb, ready.source.tenantId)).toEqual(
            sourceAfterSeed,
          );
          expect(await readTenantSession(destinationSessionDb, ready.destination.tenantId)).toEqual(
            destAfterSeed,
          );

          github.queueSourceInventoryFault('pass-two-503');
          expect(await runCli(sourceConfigPath, sourceRemovalFiles)).toEqual({
            code: 1,
            stdout: '',
            stderr: 'Installation reconciliation unavailable\n',
          });
          expect(await readTenantSession(sourceSessionDb, ready.source.tenantId)).toEqual(
            sourceAfterSeed,
          );
          expect(await readTenantSession(destinationSessionDb, ready.destination.tenantId)).toEqual(
            destAfterSeed,
          );
        }

        const sourceRemovalRun = await runCli(sourceConfigPath, sourceRemovalFiles);
        expect(sourceRemovalRun.code).toBe(0);
        expect(sourceRemovalRun.stderr).toBe('');
        expect(JSON.parse(sourceRemovalRun.stdout)).toEqual({
          status: 'applied',
          revision: '2',
          state: 'active',
        });

        const sourceAfterRemoval = await readTenantSession(sourceSessionDb, ready.source.tenantId);
        expect(sourceAfterRemoval.revision).toBe('2');
        expect(sourceAfterRemoval.boundRepositoryIds).toEqual(['302']);
        expect(sourceAfterRemoval.repositories).toEqual([
          {
            repositoryId: sourceRepo301Id,
            tenantId: ready.source.tenantId,
            organizationId: ready.source.organizationId,
            installationId: ready.source.installationId,
            githubRepoId: '301',
            fullName: SOURCE_TRANSFERRED_REPO.fullName,
            defaultBranch: 'main',
            archived: false,
            bound: false,
          },
          {
            repositoryId: sourceRepo302Id,
            tenantId: ready.source.tenantId,
            organizationId: ready.source.organizationId,
            installationId: ready.source.installationId,
            githubRepoId: '302',
            fullName: SOURCE_SIMILAR_REPO.fullName,
            defaultBranch: 'main',
            archived: false,
            bound: true,
          },
        ]);
        expect(sourceAfterRemoval.receipts).toHaveLength(2);
        expect(sourceAfterRemoval.receipts[0]).toMatchObject({
          deliveryId: sourceSeedDelivery.deliveryId,
          expectedRevision: '0',
          revision: '1',
          state: 'active',
          observedRepositoryIds: ['301', '302'],
        });
        expect(sourceAfterRemoval.receipts[1]).toMatchObject({
          deliveryId: sourceRemovalDelivery.deliveryId,
          expectedRevision: '1',
          revision: '2',
          state: 'active',
          observedRepositoryIds: ['302'],
        });
        expect(sourceAfterRemoval.receipts[1]!.observationSha256).toMatch(/^[a-f0-9]{64}$/);
        expect(await readTenantSession(destinationSessionDb, ready.destination.tenantId)).toEqual(
          destAfterSeed,
        );

        let removedSourceCallbackRan = false;
        await expect(
          sourceAdmission.admit(
            {
              tenantId: ready.source.tenantId,
              repositoryId: sourceRepo301Id,
              app: 'review',
              pullNumber: 11,
              expectedHeadSha: HEAD_SHA,
            },
            async () => {
              removedSourceCallbackRan = true;
              return snapshotCaptureFor(
                SOURCE_INSTALLATION_ID,
                SOURCE_TRANSFERRED_REPO.id,
                SOURCE_TRANSFERRED_REPO.fullName,
                11,
              );
            },
          ),
        ).rejects.toMatchObject({ reason: 'missing_binding' });
        expect(removedSourceCallbackRan).toBe(false);

        // 3. Transfer repository 301 to destination and commit destination addition.
        github.destinationInventory = [DEST_TRANSFERRED_REPO, DEST_SIMILAR_REPO];
        const destAddDelivery = buildSignedDelivery(secret, {
          event: 'installation_repositories',
          action: 'added',
          installationId: DEST_INSTALLATION_ID,
          accountId: DEST_ORG_ID,
          addedIds: [DEST_TRANSFERRED_REPO.id],
          removedIds: [],
        });
        const destAddFiles = await writeDeliveryFiles('dest-add', destAddDelivery);
        const destAddRun = await runCli(destConfigPath, destAddFiles);
        expect(destAddRun.code).toBe(0);
        expect(destAddRun.stderr).toBe('');
        expect(JSON.parse(destAddRun.stdout)).toEqual({
          status: 'applied',
          revision: '2',
          state: 'active',
        });

        const destAfterAddition = await readTenantSession(
          destinationSessionDb,
          ready.destination.tenantId,
        );
        expect(destAfterAddition.revision).toBe('2');
        expect(destAfterAddition.boundRepositoryIds).toEqual(['301', '303']);
        const destRepo301Id = destAfterAddition.repositories[0]!.repositoryId;
        expect(destRepo301Id).not.toBe(sourceRepo301Id);
        expect(destAfterAddition.repositories).toEqual([
          {
            repositoryId: destRepo301Id,
            tenantId: ready.destination.tenantId,
            organizationId: ready.destination.organizationId,
            installationId: ready.destination.installationId,
            githubRepoId: '301',
            fullName: DEST_TRANSFERRED_REPO.fullName,
            defaultBranch: 'main',
            archived: false,
            bound: true,
          },
          {
            repositoryId: destRepo303Id,
            tenantId: ready.destination.tenantId,
            organizationId: ready.destination.organizationId,
            installationId: ready.destination.installationId,
            githubRepoId: '303',
            fullName: DEST_SIMILAR_REPO.fullName,
            defaultBranch: 'main',
            archived: false,
            bound: true,
          },
        ]);
        expect(destAfterAddition.receipts).toHaveLength(2);
        expect(destAfterAddition.receipts[0]).toMatchObject({
          deliveryId: destSeedDelivery.deliveryId,
          expectedRevision: '0',
          revision: '1',
          state: 'active',
          observedRepositoryIds: ['303'],
        });
        expect(destAfterAddition.receipts[1]).toMatchObject({
          deliveryId: destAddDelivery.deliveryId,
          expectedRevision: '1',
          revision: '2',
          state: 'active',
          observedRepositoryIds: ['301', '303'],
        });
        expect(destAfterAddition.receipts[1]!.observationSha256).toMatch(/^[a-f0-9]{64}$/);
        expect(await readTenantSession(sourceSessionDb, ready.source.tenantId)).toEqual(
          sourceAfterRemoval,
        );

        const destAdmitted = await destinationAdmission.admit(
          {
            tenantId: ready.destination.tenantId,
            repositoryId: destRepo301Id,
            app: 'review',
            pullNumber: 21,
            expectedHeadSha: HEAD_SHA,
          },
          async () =>
            snapshotCaptureFor(
              DEST_INSTALLATION_ID,
              DEST_TRANSFERRED_REPO.id,
              DEST_TRANSFERRED_REPO.fullName,
              21,
            ),
        );
        expect(destAdmitted.repository).toBe(DEST_TRANSFERRED_REPO.fullName);

        let crossTenantCallbackRan = false;
        await expect(
          sourceAdmission.admit(
            {
              tenantId: ready.source.tenantId,
              repositoryId: destRepo301Id,
              app: 'review',
              pullNumber: 22,
              expectedHeadSha: HEAD_SHA,
            },
            async () => {
              crossTenantCallbackRan = true;
              return snapshotCaptureFor(
                DEST_INSTALLATION_ID,
                DEST_TRANSFERRED_REPO.id,
                DEST_TRANSFERRED_REPO.fullName,
                22,
              );
            },
          ),
        ).rejects.toMatchObject({ reason: 'missing_binding' });
        expect(crossTenantCallbackRan).toBe(false);

        // 4. Redeliver the exact original signed source removal event.
        const replayRun = await runCli(sourceConfigPath, sourceRemovalFiles);
        expect(replayRun.code).toBe(0);
        expect(replayRun.stderr).toBe('');
        expect(JSON.parse(replayRun.stdout)).toEqual({
          status: 'replayed',
          revision: '2',
          state: 'active',
        });

        expect(await readTenantSession(sourceSessionDb, ready.source.tenantId)).toEqual(
          sourceAfterRemoval,
        );
        expect(await readTenantSession(destinationSessionDb, ready.destination.tenantId)).toEqual(
          destAfterAddition,
        );

        // Verify source access was not recreated, destination assignment was not evicted,
        // and unrelated similarly-named repositories remain usable in both tenants.
        let postReplaySourceCallbackRan = false;
        await expect(
          sourceAdmission.admit(
            {
              tenantId: ready.source.tenantId,
              repositoryId: sourceRepo301Id,
              app: 'review',
              pullNumber: 12,
              expectedHeadSha: HEAD_SHA,
            },
            async () => {
              postReplaySourceCallbackRan = true;
              return snapshotCaptureFor(
                SOURCE_INSTALLATION_ID,
                SOURCE_TRANSFERRED_REPO.id,
                SOURCE_TRANSFERRED_REPO.fullName,
                12,
              );
            },
          ),
        ).rejects.toMatchObject({ reason: 'missing_binding' });
        expect(postReplaySourceCallbackRan).toBe(false);

        const sourceSimilarAdmitted = await sourceAdmission.admit(
          {
            tenantId: ready.source.tenantId,
            repositoryId: sourceRepo302Id,
            app: 'review',
            pullNumber: 13,
            expectedHeadSha: HEAD_SHA,
          },
          async () =>
            snapshotCaptureFor(
              SOURCE_INSTALLATION_ID,
              SOURCE_SIMILAR_REPO.id,
              SOURCE_SIMILAR_REPO.fullName,
              13,
            ),
        );
        expect(sourceSimilarAdmitted.repository).toBe(SOURCE_SIMILAR_REPO.fullName);

        const destPostReplayAdmitted = await destinationAdmission.admit(
          {
            tenantId: ready.destination.tenantId,
            repositoryId: destRepo301Id,
            app: 'review',
            pullNumber: 23,
            expectedHeadSha: HEAD_SHA,
          },
          async () =>
            snapshotCaptureFor(
              DEST_INSTALLATION_ID,
              DEST_TRANSFERRED_REPO.id,
              DEST_TRANSFERRED_REPO.fullName,
              23,
            ),
        );
        expect(destPostReplayAdmitted.repository).toBe(DEST_TRANSFERRED_REPO.fullName);

        const destSimilarAdmitted = await destinationAdmission.admit(
          {
            tenantId: ready.destination.tenantId,
            repositoryId: destRepo303Id,
            app: 'review',
            pullNumber: 24,
            expectedHeadSha: HEAD_SHA,
          },
          async () =>
            snapshotCaptureFor(
              DEST_INSTALLATION_ID,
              DEST_SIMILAR_REPO.id,
              DEST_SIMILAR_REPO.fullName,
              24,
            ),
        );
        expect(destSimilarAdmitted.repository).toBe(DEST_SIMILAR_REPO.fullName);

        // 5. Replaying source removal against destination fails before GitHub acquisition.
        const callsBeforeCrossTenant = github.stats.totalCalls;
        expect(await runCli(destConfigPath, sourceRemovalFiles)).toEqual({
          code: 1,
          stdout: '',
          stderr: 'Installation reconciliation unavailable\n',
        });
        expect(github.stats.totalCalls).toBe(callsBeforeCrossTenant);

        // 6. Conflicting observation for the reused delivery ID fails closed.
        github.sourceInventory = [SOURCE_TRANSFERRED_REPO, SOURCE_SIMILAR_REPO];
        expect(await runCli(sourceConfigPath, sourceRemovalFiles)).toEqual({
          code: 1,
          stdout: '',
          stderr: 'Installation reconciliation unavailable\n',
        });
        github.sourceInventory = [SOURCE_SIMILAR_REPO];

        expect(await readTenantSession(sourceSessionDb, ready.source.tenantId)).toEqual(
          sourceAfterRemoval,
        );
        expect(await readTenantSession(destinationSessionDb, ready.destination.tenantId)).toEqual(
          destAfterAddition,
        );
        expect(await inspectAdmin()).toMatchObject({
          sourceRoutes: 1,
          destinationRoutes: 1,
          totalReceipts: 4,
          totalBindings: 3,
        });
        expect(github.stats.serverFailure).toBe(false);
      } finally {
        await sourceSessionDb?.close();
        await destinationSessionDb?.close();
        await github.close();
        if (fixture.connected) fixture.send({ type: 'stop' }, () => {});
        const kill = setTimeout(() => fixture.kill('SIGTERM'), 10_000);
        await fixtureExit.finally(() => clearTimeout(kill));
        await rm(root, { recursive: true, force: true });
      }
    }

    it('applies source removal before destination addition and protects both tenants on old removal replay', async () => {
      await runPostgresRoundtripScenario(false);
    }, 120_000);

    it('repeats transfer after scope removal when authoritative inventory reads are interrupted before removal', async () => {
      await runPostgresRoundtripScenario(true);
    }, 120_000);
  },
);

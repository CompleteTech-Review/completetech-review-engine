import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildSharedPrContext, SharedPrContextError } from '../src/shared-pr-context.js';
import type { SharedPrContextArtifactRepository } from '../src/shared-pr-context-artifact.js';
import {
  consumeSharedPrContext,
  type TrustedSharedContextRequirementsLoader,
} from '../src/shared-pr-context-consumer.js';

const DOMAIN = 'ctr-shared-pr-context-v1\n';
const tenantId = '00000000-0000-0000-0000-000000000011';
const runId = '00000000-0000-0000-0000-000000000012';
const snapshotId = '00000000-0000-0000-0000-000000000013';
const repositoryId = '00000000-0000-0000-0000-000000000014';
const installationId = '00000000-0000-0000-0000-000000000015';
const headSha = 'a'.repeat(40);
const sourceDigestA = '1'.repeat(64);
const sourceDigestB = '2'.repeat(64);

const binding = {
  tenantId,
  runId,
  snapshotId,
  repositoryId,
  pullNumber: 42,
  headSha,
  app: 'review' as const,
  installationId,
  githubAppId: 101,
  githubInstallationId: 202,
  githubRepositoryId: 303,
  owner: 'owner',
  repo: 'repo',
};

const document = JSON.stringify({
  schemaVersion: 1,
  app: 'review',
  installationId: 202,
  repositoryId: 303,
  owner: 'owner',
  repo: 'repo',
  pullNumber: 42,
  headSha,
  baseSha: headSha,
  mergeBaseSha: headSha,
  files: [],
  diff: '',
});

const fullCapture = {
  tenantId,
  runId,
  snapshotId,
  repositoryId,
  pullNumber: 42,
  headSha,
  app: 'review' as const,
  installationId,
  githubAppId: 101,
  document,
  contentHash: createHash('sha256').update(document, 'utf8').digest('hex'),
};

const request = {
  tenantId,
  runId,
  expectedHeadSha: headSha,
  budgetBytes: 4_194_304,
};

function makeSection(overrides: Record<string, unknown> = {}) {
  return {
    formatVersion: 1 as const,
    status: 'complete' as const,
    tenantId,
    runId,
    snapshotId,
    headSha,
    sourceId: 'fixture-req-caf\u00e9-\u{1F680}',
    sourceDigest: sourceDigestA,
    items: [
      {
        id: 'REQ-NFC-caf\u00e9',
        text: 'Preserve caf\u00e9 (NFC)\nline 2\r\n日本語・Кириллица・العربية \u{1F680}',
      },
      {
        id: 'REQ-NFD-cafe\u0301',
        text: 'Preserve cafe\u0301 (NFD)\rline 3\n\u{1D546} math',
      },
    ],
    ...overrides,
  };
}

function makeUnknownSection() {
  return {
    formatVersion: 1 as const,
    status: 'unknown' as const,
    tenantId,
    runId,
    snapshotId,
    headSha,
  };
}

function createKeyedRepository(): {
  repository: SharedPrContextArtifactRepository;
  keys: () => string[];
  createCalls: () => number;
} {
  const stored = new Map<
    string,
    Awaited<ReturnType<SharedPrContextArtifactRepository['getOrCreate']>>
  >();
  let calls = 0;
  return {
    repository: {
      async getOrCreate(key, create) {
        const mapKey = `${key.tenantId}:${key.runId}`;
        const existing = stored.get(mapKey);
        if (existing) return existing;
        calls += 1;
        const created = await create();
        stored.set(mapKey, created);
        return created;
      },
    },
    keys: () => [...stored.keys()],
    createCalls: () => calls,
  };
}

describe('v1 requirements unicode roundtrip', () => {
  it('roundtrips composed, decomposed, non-BMP, and escaped line breaks with exact UTF-8 hash and byte count', async () => {
    const section = makeSection();
    const reader = {
      read: vi.fn(async () => ({ binding, capture: fullCapture })),
    };
    const loader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => section),
    };
    const store = createKeyedRepository();

    const artifact = await consumeSharedPrContext(
      reader,
      store.repository,
      request,
      undefined,
      loader,
    );

    expect(artifact.formatVersion).toBe(1);
    expect(artifact.encodedContext.startsWith(DOMAIN)).toBe(true);

    // Independently recompute UTF-8 byte count and SHA-256 digest from encoded bytes.
    const utf8Bytes = Buffer.from(artifact.encodedContext, 'utf8');
    const independentByteLength = Buffer.byteLength(artifact.encodedContext, 'utf8');
    const independentHash = createHash('sha256').update(utf8Bytes).digest('hex');
    expect(artifact.byteLength).toBe(independentByteLength);
    expect(utf8Bytes.length).toBe(independentByteLength);
    expect(artifact.contextHash).toBe(independentHash);
    // Multi-byte UTF-8 characters ensure UTF-8 length differs from UTF-16 code-unit length.
    expect(independentByteLength).toBeGreaterThan(artifact.encodedContext.length);

    // Raw JSON section retains exact escaped line breaks and original normalization forms.
    const rawJson = artifact.encodedContext.slice(DOMAIN.length);
    expect(rawJson).toContain('\\n');
    expect(rawJson).toContain('\\r\\n');
    expect(rawJson).toContain('caf\u00e9');
    expect(rawJson).toContain('cafe\u0301');
    expect(rawJson).toContain('\u{1F680}');
    expect(rawJson).toContain('\u{1D546}');

    const parsed = JSON.parse(rawJson) as {
      auxiliary: {
        symbols: { status: string; sourceId: string; sourceDigest: string; items: unknown[] };
        requirements: {
          formatVersion: number;
          status: string;
          tenantId: string;
          runId: string;
          snapshotId: string;
          headSha: string;
          sourceId: string;
          sourceDigest: string;
          items: Array<{ id: string; text: string }>;
        };
        evidence: { status: string };
      };
    };

    expect(parsed.auxiliary.requirements).toEqual({
      formatVersion: 1,
      status: 'complete',
      tenantId,
      runId,
      snapshotId,
      headSha,
      sourceId: section.sourceId,
      sourceDigest: section.sourceDigest,
      items: section.items,
    });
    expect(parsed.auxiliary.symbols).toEqual({
      formatVersion: 1,
      status: 'partial',
      tenantId,
      runId,
      snapshotId,
      headSha,
      sourceId: 'typescript-top-level-head-files-v1',
      sourceDigest: fullCapture.contentHash,
      items: [],
    });
    expect(parsed.auxiliary.evidence).toEqual(makeUnknownSection());
  });

  it('retains distinct source text, byte count, and hash when NFC and NFD normalization differ', () => {
    const nfcText = 'caf\u00e9\n\u{1F680}';
    const nfdText = 'cafe\u0301\n\u{1F680}';
    expect(nfcText.normalize('NFC')).toBe(nfdText.normalize('NFC'));
    expect(Buffer.byteLength(nfcText, 'utf8')).not.toBe(Buffer.byteLength(nfdText, 'utf8'));

    const buildWithText = (text: string) =>
      buildSharedPrContext({
        binding,
        capture: fullCapture,
        auxiliary: {
          symbols: makeUnknownSection(),
          requirements: makeSection({
            sourceId: 'normalization-check',
            items: [{ id: 'REQ-NORM', text }],
          }),
          evidence: makeUnknownSection(),
        },
        budgetBytes: request.budgetBytes,
      });

    const nfcArtifact = buildWithText(nfcText);
    const nfdArtifact = buildWithText(nfdText);

    expect(nfcArtifact.contextHash).not.toBe(nfdArtifact.contextHash);
    expect(nfdArtifact.byteLength - nfcArtifact.byteLength).toBe(
      Buffer.byteLength(nfdText, 'utf8') - Buffer.byteLength(nfcText, 'utf8'),
    );

    const nfcBody = JSON.parse(nfcArtifact.encodedContext.slice(DOMAIN.length));
    const nfdBody = JSON.parse(nfdArtifact.encodedContext.slice(DOMAIN.length));
    expect(nfcBody.auxiliary.requirements.items[0].text).toBe(nfcText);
    expect(nfdBody.auxiliary.requirements.items[0].text).toBe(nfdText);
  });

  it('replays original committed bytes under the same stored key even after the fixture changes', async () => {
    let fixture = makeSection({
      sourceId: 'fixture-v1-nfc',
      sourceDigest: sourceDigestA,
      items: [{ id: 'REQ-1', text: 'caf\u00e9\nfirst' }],
    });
    const reader = {
      read: vi.fn(async () => ({ binding, capture: fullCapture })),
    };
    const loader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => fixture),
    };
    const store = createKeyedRepository();

    const first = await consumeSharedPrContext(
      reader,
      store.repository,
      request,
      undefined,
      loader,
    );
    expect(reader.read).toHaveBeenCalledTimes(1);
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(store.createCalls()).toBe(1);

    // Change the fixture text, normalization, sourceId, and sourceDigest after commit.
    fixture = makeSection({
      sourceId: 'fixture-v2-nfd',
      sourceDigest: sourceDigestB,
      items: [{ id: 'REQ-1', text: 'cafe\u0301\r\nchanged \u{1F680}' }],
    });

    const replayed = await consumeSharedPrContext(
      reader,
      store.repository,
      request,
      undefined,
      loader,
    );
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(store.createCalls()).toBe(1);
    expect(replayed).toEqual(first);

    const parsed = JSON.parse(replayed.encodedContext.slice(DOMAIN.length));
    expect(parsed.auxiliary.requirements.sourceId).toBe('fixture-v1-nfc');
    expect(parsed.auxiliary.requirements.sourceDigest).toBe(sourceDigestA);
    expect(parsed.auxiliary.requirements.items).toEqual([
      { id: 'REQ-1', text: 'caf\u00e9\nfirst' },
    ]);
  });

  it('rejects unpaired surrogates and NUL characters without committing, allowing a valid retry', async () => {
    const reader = {
      read: vi.fn(async () => ({ binding, capture: fullCapture })),
    };
    const store = createKeyedRepository();

    const invalidCases = [
      {
        label: 'high surrogate in text',
        section: makeSection({ items: [{ id: 'REQ-1', text: 'bad\uD800text' }] }),
      },
      {
        label: 'low surrogate in text',
        section: makeSection({ items: [{ id: 'REQ-1', text: 'bad\uDC00text' }] }),
      },
      { label: 'unpaired surrogate in sourceId', section: makeSection({ sourceId: 'src-\uD800' }) },
      {
        label: 'unpaired surrogate in item id',
        section: makeSection({ items: [{ id: 'REQ-\uDC00', text: 'ok' }] }),
      },
      {
        label: 'NUL character in text',
        section: makeSection({ items: [{ id: 'REQ-1', text: 'bad\u0000text' }] }),
      },
    ];

    for (const invalidCase of invalidCases) {
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => invalidCase.section),
      };
      await expect(
        consumeSharedPrContext(reader, store.repository, request, undefined, loader),
        invalidCase.label,
      ).rejects.toThrow();
      expect(store.keys(), invalidCase.label).toEqual([]);

      expect(() =>
        buildSharedPrContext({
          binding,
          capture: fullCapture,
          auxiliary: {
            symbols: makeUnknownSection(),
            requirements: invalidCase.section,
            evidence: makeUnknownSection(),
          },
          budgetBytes: request.budgetBytes,
        }),
      ).toThrow(SharedPrContextError);
    }

    const validSection = makeSection();
    const validLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => validSection),
    };
    const created = await consumeSharedPrContext(
      reader,
      store.repository,
      request,
      undefined,
      validLoader,
    );
    expect(store.keys()).toEqual([`${tenantId}:${runId}`]);
    expect(created.contextHash).toBe(
      createHash('sha256').update(created.encodedContext, 'utf8').digest('hex'),
    );
  });

  it('preserves the unknown requirements default when no loader is supplied', async () => {
    const reader = {
      read: vi.fn(async () => ({ binding, capture: fullCapture })),
    };
    const store = createKeyedRepository();

    const artifact = await consumeSharedPrContext(reader, store.repository, request);
    const parsed = JSON.parse(artifact.encodedContext.slice(DOMAIN.length));
    expect(parsed.auxiliary.requirements).toEqual(makeUnknownSection());
    expect(parsed.auxiliary.requirements).not.toHaveProperty('items');
    expect(parsed.auxiliary.requirements).not.toHaveProperty('sourceId');
    expect(parsed.auxiliary.requirements).not.toHaveProperty('sourceDigest');
    expect(parsed.auxiliary.symbols.status).toBe('partial');
    expect(parsed.auxiliary.evidence.status).toBe('unknown');
  });
});

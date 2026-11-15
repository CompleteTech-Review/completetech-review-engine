import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildSharedPrContext, SharedPrContextError } from '../src/shared-pr-context.js';

const id = '00000000-0000-0000-0000-000000000001';
const sha = 'a'.repeat(40);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function sample() {
  const binding = {
    tenantId: id,
    runId: id,
    snapshotId: id,
    repositoryId: id,
    pullNumber: 1,
    headSha: sha,
    app: 'review',
    installationId: id,
    githubAppId: 1,
    githubInstallationId: 2,
    githubRepositoryId: 3,
    owner: 'owner',
    repo: 'repo',
  };
  const document = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 2,
    repositoryId: 3,
    owner: 'owner',
    repo: 'repo',
    pullNumber: 1,
    headSha: sha,
    baseSha: sha,
    mergeBaseSha: sha,
    files: [],
    diff: '',
  });
  const capture = {
    document,
    contentHash: hash(document),
    tenantId: id,
    runId: id,
    snapshotId: id,
    repositoryId: id,
    pullNumber: 1,
    headSha: sha,
    app: 'review',
    installationId: id,
    githubAppId: 1,
  };
  const section = () => ({
    formatVersion: 1,
    status: 'complete',
    tenantId: id,
    runId: id,
    snapshotId: id,
    headSha: sha,
    sourceId: 'source',
    sourceDigest: 'b'.repeat(64),
    items: [] as Array<Record<string, unknown>>,
  });
  return {
    binding,
    capture,
    auxiliary: { symbols: section(), requirements: section(), evidence: section() },
    budgetBytes: 8_388_608,
  };
}
function replaceCapture(input: ReturnType<typeof sample>, document: string) {
  input.capture.document = document;
  input.capture.contentHash = hash(document);
}

describe('shared PR context v1 pure builder', () => {
  it('pins literal empty capture and context bytes, hash and exact budget', () => {
    const input = sample();
    expect(input.capture.contentHash).toBe(
      '19ad02ef2a77f1fa170f52d1ecf90537b997d43e15dc3560c244ddef0666c9b5',
    );
    const section = `{"formatVersion":1,"status":"complete","tenantId":"${id}","runId":"${id}","snapshotId":"${id}","headSha":"${sha}","sourceId":"source","sourceDigest":"${'b'.repeat(64)}","items":[]}`;
    const binding = `{"tenantId":"${id}","runId":"${id}","snapshotId":"${id}","repositoryId":"${id}","pullNumber":1,"headSha":"${sha}","app":"review","installationId":"${id}","githubAppId":1,"githubInstallationId":2,"githubRepositoryId":3,"owner":"owner","repo":"repo"}`;
    const bytes = `ctr-shared-pr-context-v1\n{"formatVersion":1,"binding":${binding},"captureContentHash":"19ad02ef2a77f1fa170f52d1ecf90537b997d43e15dc3560c244ddef0666c9b5","diff":"","headFiles":[],"auxiliary":{"symbols":${section},"requirements":${section},"evidence":${section}}}`;
    const result = buildSharedPrContext(input);
    expect(result.encodedContext).toBe(bytes);
    expect(result.byteLength).toBe(1720);
    expect(result.contextHash).toBe(
      'da8af432ae471aa96e4512b702c557d9a378a265a37e4923f8decded06143528',
    );
    expect(buildSharedPrContext({ ...input, budgetBytes: 1720 })).toEqual(result);
    expect(() => buildSharedPrContext({ ...input, budgetBytes: 1719 })).toThrow('budget_exceeded');
    expect(Object.isFrozen(result)).toBe(true);
  });
  it('accepts the canonical acquisition shape used by snapshot admission fixtures', () => {
    const input = sample();
    input.binding.owner = 'fixture';
    input.binding.githubInstallationId = 11;
    input.binding.githubRepositoryId = 23;
    input.binding.githubAppId = 41;
    input.binding.pullNumber = 7;
    input.capture.githubAppId = 41;
    input.capture.pullNumber = 7;
    const content = 'export const safe = true;\n';
    const bytes = Buffer.from(content);
    const blob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    const doc = {
      schemaVersion: 1,
      app: 'review',
      installationId: 11,
      repositoryId: 23,
      owner: 'fixture',
      repo: 'repo',
      pullNumber: 7,
      headSha: sha,
      baseSha: 'b'.repeat(40),
      mergeBaseSha: 'c'.repeat(40),
      files: [
        {
          filename: 'src/a.ts',
          status: 'added',
          sha: blob,
          additions: 1,
          deletions: 0,
          changes: 1,
          content,
        },
      ],
      diff: `diff --git a/src/a.ts b/src/a.ts\n--- /dev/null\n+++ b/src/a.ts\n@@ -0,0 +1 @@\n+${content}`,
    };
    replaceCapture(input, JSON.stringify(doc));
    expect(buildSharedPrContext(input).encodedContext).toContain('src/a.ts');
  });
  it('pins independent nonempty bytes and digest across all nested sections', () => {
    const input = sample();
    const content = 'é\n';
    const document = JSON.parse(input.capture.document);
    document.files = [
      {
        filename: 'new.ts',
        status: 'renamed',
        sha: 'c6003325155f475bd7c87731607525dce73be9cf',
        previousFilename: 'old.ts',
        additions: 1,
        deletions: 1,
        changes: 2,
        content,
      },
      {
        filename: 'removed.ts',
        status: 'removed',
        sha,
        additions: 0,
        deletions: 1,
        changes: 1,
        content: null,
      },
    ];
    document.diff = 'diff --git a/old.ts b/new.ts\n@@ -1 +1 @@\n-old\n+é\n';
    replaceCapture(input, JSON.stringify(document));
    input.auxiliary.symbols.items.push({
      id: 'sym',
      file: 'new.ts',
      label: 'é"',
      startLine: 1,
      endLine: 2,
    });
    input.auxiliary.requirements.items.push({ id: 'req', text: 'line\n雪' });
    input.auxiliary.evidence.items.push({ id: 'ev', summary: 'tab\t', provenance: 'tool' });
    const result = buildSharedPrContext(input);
    expect(result.encodedContext).toBe(
      'ctr-shared-pr-context-v1\n{"formatVersion":1,"binding":{"tenantId":"00000000-0000-0000-0000-000000000001","runId":"00000000-0000-0000-0000-000000000001","snapshotId":"00000000-0000-0000-0000-000000000001","repositoryId":"00000000-0000-0000-0000-000000000001","pullNumber":1,"headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","app":"review","installationId":"00000000-0000-0000-0000-000000000001","githubAppId":1,"githubInstallationId":2,"githubRepositoryId":3,"owner":"owner","repo":"repo"},"captureContentHash":"fbff9c451ced40de61bc6f7d18f0f6395f6d7d49da5e9ad7606b34c25f5084bb","diff":"diff --git a/old.ts b/new.ts\\n@@ -1 +1 @@\\n-old\\n+\u00e9\\n","headFiles":[{"filename":"new.ts","status":"renamed","sha":"c6003325155f475bd7c87731607525dce73be9cf","previousFilename":"old.ts","availability":"head-only","content":"\u00e9\\n"},{"filename":"removed.ts","status":"removed","sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","previousFilename":null,"availability":"unavailable","content":null}],"auxiliary":{"symbols":{"formatVersion":1,"status":"complete","tenantId":"00000000-0000-0000-0000-000000000001","runId":"00000000-0000-0000-0000-000000000001","snapshotId":"00000000-0000-0000-0000-000000000001","headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sourceId":"source","sourceDigest":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","items":[{"id":"sym","file":"new.ts","label":"\u00e9\\"","startLine":1,"endLine":2}]},"requirements":{"formatVersion":1,"status":"complete","tenantId":"00000000-0000-0000-0000-000000000001","runId":"00000000-0000-0000-0000-000000000001","snapshotId":"00000000-0000-0000-0000-000000000001","headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sourceId":"source","sourceDigest":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","items":[{"id":"req","text":"line\\n\u96ea"}]},"evidence":{"formatVersion":1,"status":"complete","tenantId":"00000000-0000-0000-0000-000000000001","runId":"00000000-0000-0000-0000-000000000001","snapshotId":"00000000-0000-0000-0000-000000000001","headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sourceId":"source","sourceDigest":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","items":[{"id":"ev","summary":"tab\\t","provenance":"tool"}]}}}',
    );
    expect(result.contextHash).toBe(
      '85f25aa270c9ba08ee60548b66b40a90cdaf4d8058d2c91fe86d40525fa0c3d5',
    );
    expect(result.byteLength).toBe(2246);
    expect(Buffer.byteLength(result.encodedContext, 'utf8')).toBe(2246);
  });
  it('encodes escapes and a surrogate pair crossing the 4096-code-unit chunk boundary', () => {
    const input = sample();
    const text =
      'x'.repeat(4092) +
      String.fromCharCode(34, 92, 10) +
      '😀' +
      String.fromCharCode(9, 13) +
      'tail';
    expect(text.charCodeAt(4095)).toBe(0xd83d);
    expect(text.charCodeAt(4096)).toBe(0xde00);
    input.auxiliary.requirements.items.push({ id: 'boundary', text });
    const section = (items: unknown[]) => ({
      formatVersion: 1,
      status: 'complete',
      tenantId: id,
      runId: id,
      snapshotId: id,
      headSha: sha,
      sourceId: 'source',
      sourceDigest: 'b'.repeat(64),
      items,
    });
    // Independent fixed-schema oracle: the input does not include the output shape.
    const binding = {
      tenantId: id,
      runId: id,
      snapshotId: id,
      repositoryId: id,
      pullNumber: 1,
      headSha: sha,
      app: 'review',
      installationId: id,
      githubAppId: 1,
      githubInstallationId: 2,
      githubRepositoryId: 3,
      owner: 'owner',
      repo: 'repo',
    };
    const expected =
      'ctr-shared-pr-context-v1\n' +
      JSON.stringify({
        formatVersion: 1,
        binding,
        captureContentHash: '19ad02ef2a77f1fa170f52d1ecf90537b997d43e15dc3560c244ddef0666c9b5',
        diff: '',
        headFiles: [],
        auxiliary: {
          symbols: section([]),
          requirements: section([{ id: 'boundary', text }]),
          evidence: section([]),
        },
      });
    const expectedBytes = Buffer.byteLength(expected, 'utf8');
    const result = buildSharedPrContext({ ...input, budgetBytes: expectedBytes });
    expect(result.encodedContext).toBe(expected);
    expect(result.byteLength).toBe(expectedBytes);
    expect(result.contextHash).toBe(createHash('sha256').update(expected, 'utf8').digest('hex'));
    const decoded = JSON.parse(result.encodedContext.slice('ctr-shared-pr-context-v1\n'.length));
    expect(decoded.auxiliary.requirements.items[0].text).toBe(text);
    expect(() => buildSharedPrContext({ ...input, budgetBytes: expectedBytes - 1 })).toThrow(
      'budget_exceeded',
    );
  });
  it('preserves raw diff, renamed/removed files and tagged head content', () => {
    const input = sample();
    const doc = JSON.parse(input.capture.document);
    const content = 'é\n';
    const blob = createHash('sha1')
      .update(`blob ${Buffer.byteLength(content)}\0`)
      .update(content)
      .digest('hex');
    doc.files = [
      {
        filename: 'new.ts',
        status: 'renamed',
        sha: blob,
        previousFilename: 'old.ts',
        additions: 1,
        deletions: 1,
        changes: 2,
        content,
      },
      {
        filename: 'removed.ts',
        status: 'removed',
        sha,
        additions: 0,
        deletions: 1,
        changes: 1,
        content: null,
      },
    ];
    doc.diff = 'diff --git a/old.ts b/new.ts\n@@ -1 +1 @@\n-old\n+é\n';
    replaceCapture(input, JSON.stringify(doc));
    const result = buildSharedPrContext(input);
    const body = JSON.parse(result.encodedContext.slice('ctr-shared-pr-context-v1\n'.length));
    expect(body.diff).toBe(doc.diff);
    expect(body.headFiles).toEqual([
      {
        filename: 'new.ts',
        status: 'renamed',
        sha: blob,
        previousFilename: 'old.ts',
        availability: 'head-only',
        content,
      },
      {
        filename: 'removed.ts',
        status: 'removed',
        sha,
        previousFilename: null,
        availability: 'unavailable',
        content: null,
      },
    ]);
  });
  it('sorts auxiliary ids, preserves Unicode and snapshots mutable input', () => {
    const input = sample();
    input.auxiliary.requirements.items.push({ id: 'z', text: 'é😀' }, { id: 'a', text: 'a\n' });
    const first = buildSharedPrContext(input);
    input.auxiliary.requirements.items.reverse();
    expect(buildSharedPrContext(input)).toEqual(first);
    input.auxiliary.requirements.items[0]!.text = 'changed';
    expect(first.encodedContext).toContain('é😀');
    const body = JSON.parse(first.encodedContext.slice('ctr-shared-pr-context-v1\n'.length));
    expect(body.auxiliary.requirements.items.map((x: { id: string }) => x.id)).toEqual(['a', 'z']);
  });
  it('rejects identity substitutions and corrupt or noncanonical capture documents', () => {
    const input = sample();
    for (const changed of [
      { ...input, binding: { ...input.binding, tenantId: '00000000-0000-0000-0000-000000000002' } },
      { ...input, binding: { ...input.binding, githubRepositoryId: 4 } },
      { ...input, capture: { ...input.capture, headSha: 'b'.repeat(40) } },
      { ...input, capture: { ...input.capture, contentHash: 'b'.repeat(64) } },
    ])
      expect(() => buildSharedPrContext(changed)).toThrow('invalid_input');
    for (const doc of [
      input.capture.document + ' ',
      input.capture.document.replace('{', '{"schemaVersion":1,'),
      '{',
    ]) {
      const candidate = sample();
      replaceCapture(candidate, doc);
      expect(() => buildSharedPrContext(candidate)).toThrow('invalid_input');
    }
  });
  it('rejects corrupted blob, invalid auxiliary status and duplicate items before budget errors', () => {
    const input = sample();
    const doc = JSON.parse(input.capture.document);
    doc.files = [
      {
        filename: 'x.ts',
        status: 'added',
        sha,
        additions: 1,
        deletions: 0,
        changes: 1,
        content: 'x',
      },
    ];
    replaceCapture(input, JSON.stringify(doc));
    expect(() => buildSharedPrContext(input)).toThrow('invalid_input');
    const aux = sample();
    aux.auxiliary.evidence.status = 'unavailable';
    aux.budgetBytes = 1;
    expect(() => buildSharedPrContext(aux)).toThrow('invalid_input');
    const duplicate = sample();
    duplicate.auxiliary.requirements.items.push(
      { id: 'same', text: 'one' },
      { id: 'same', text: 'two' },
    );
    expect(() => buildSharedPrContext(duplicate)).toThrow('invalid_input');
  });
  it('does not invoke getters and rejects sparse, cyclic, oversized or malformed input', () => {
    const input = sample();
    let invoked = false;
    const getter = {
      get value() {
        invoked = true;
        return 1;
      },
    };
    expect(() => buildSharedPrContext({ ...input, extra: getter })).toThrow('invalid_input');
    expect(invoked).toBe(false);
    const sparse = sample();
    sparse.auxiliary.symbols.items = new Array(1);
    expect(() => buildSharedPrContext(sparse)).toThrow('invalid_input');
    const cycle = sample();
    cycle.auxiliary.symbols.items.push(cycle);
    expect(() => buildSharedPrContext(cycle)).toThrow('invalid_input');
    const large = sample();
    large.auxiliary.requirements.items.push({ id: 'id', text: 'x'.repeat(16385) });
    expect(() => buildSharedPrContext(large)).toThrow('invalid_input');
    const unicode = sample();
    unicode.auxiliary.requirements.items.push({ id: 'id', text: String.fromCharCode(0) });
    expect(() => buildSharedPrContext(unicode)).toThrow('invalid_input');
  });
  it('enforces section field and list limits and exact UTF-8 byte budgets', () => {
    const at = sample();
    at.auxiliary.requirements.sourceId = 'x'.repeat(256);
    at.auxiliary.requirements.items.push({ id: 'x'.repeat(256), text: 'é'.repeat(8192) });
    const result = buildSharedPrContext(at);
    expect(buildSharedPrContext({ ...at, budgetBytes: result.byteLength }).encodedContext).toBe(
      result.encodedContext,
    );
    expect(() => buildSharedPrContext({ ...at, budgetBytes: result.byteLength - 1 })).toThrow(
      'budget_exceeded',
    );
    const over = sample();
    over.auxiliary.requirements.sourceId = 'x'.repeat(257);
    expect(() => buildSharedPrContext(over)).toThrow('invalid_input');
    const many = sample();
    many.auxiliary.evidence.items = Array.from({ length: 1001 }, (_, i) => ({
      id: String(i),
      summary: 's',
      provenance: 'p',
    }));
    expect(() => buildSharedPrContext(many)).toThrow('invalid_input');
  });
  it('rejects graph depth and node overflow without invoking accessors', () => {
    const deep = sample();
    let nested: unknown = 1;
    for (let i = 0; i < 17; i++) nested = [nested];
    deep.auxiliary.symbols.items.push(nested as Record<string, unknown>);
    expect(() => buildSharedPrContext(deep)).toThrow('invalid_input');
    const many = sample();
    many.auxiliary.symbols.items = Array(100_001).fill(null);
    expect(() => buildSharedPrContext(many)).toThrow('invalid_input');
    const long = sample();
    long.capture.document = 'x'.repeat(10_485_761);
    expect(() => buildSharedPrContext(long)).toThrow('invalid_input');
  });
  it('normalizes caller-thrown exported errors and validates late sections before output budget', () => {
    const injected = new SharedPrContextError('budget_exceeded');
    injected.message = 'private-value';
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw injected;
        },
      },
    );
    let caught: unknown;
    try {
      buildSharedPrContext(hostile);
    } catch (error) {
      caught = error;
    }
    expect(caught).not.toBe(injected);
    expect(caught).toMatchObject({
      reason: 'invalid_input',
      message: 'Shared PR context invalid_input',
    });
    const input = sample();
    input.budgetBytes = 1;
    input.auxiliary.requirements.items.push({ id: 'large', text: '\"'.repeat(16000) });
    input.auxiliary.evidence.status = 'stale';
    expect(() => buildSharedPrContext(input)).toThrow('invalid_input');
    input.auxiliary.evidence.status = 'complete';
    expect(() => buildSharedPrContext(input)).toThrow('budget_exceeded');
  });
});

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEvaluationCorpus } from '../src/corpus.js';

const roots: string[] = [];
const hash = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');

/** Independently authored data, not copied from the private companion corpus. */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ctr-eval-corpus-'));
  roots.push(root);
  await mkdir(join(root, 'snapshots'));
  await mkdir(join(root, 'cases'));
  const base = 'export const answer = 7;\n';
  const head = 'export const answer = eval("7");\n';
  const diff = '@@ -1 +1 @@\n-export const answer = 7;\n+export const answer = eval("7");\n';
  await writeFile(join(root, 'snapshots/base'), base);
  await writeFile(join(root, 'snapshots/head'), head);
  await writeFile(join(root, 'cases/change.diff'), diff);
  const caseValue = {
    version: 1,
    id: 'engine-synthetic-1',
    source: {
      repo: 'synthetic/synthetic-review-example',
      pr: 0,
      captured_at: '2026-11-13',
      synthetic: true,
    },
    snapshot: {
      base: { path: 'snapshots/base', repo_path: 'src/answer.tsx', sha256: hash(base) },
      head: { path: 'snapshots/head', repo_path: 'src/answer.tsx', sha256: hash(head) },
    },
    diff_path: 'cases/change.diff',
    expected_findings: [
      {
        path: 'src/answer.tsx',
        severity: 'blocking',
        rationale: 'The changed call evaluates code.',
      },
    ],
    labels: ['synthetic', 'security'],
  };
  const manifest = {
    version: 1,
    id: 'engine-smoke',
    corpusRevision: 'independently-authored-synthetic-v1',
    cases: [
      {
        path: 'cases/case.json',
        sha256: '',
        matchers: [{ title: 'Avoid eval() on untrusted input', line: 1 }],
      },
    ],
  };
  const save = async (): Promise<void> => {
    const json = JSON.stringify(caseValue);
    await writeFile(join(root, 'cases/case.json'), json);
    manifest.cases[0]!.sha256 = hash(json);
    await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest));
  };
  await save();
  return { root, base, head, diff, caseValue, manifest, save };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('hash-pinned synthetic v1 corpus admission', () => {
  it('captures exact immutable opened bytes and hash-only provenance', async () => {
    const f = await fixture();
    const loaded = await loadEvaluationCorpus(f.root, 'manifest.json');
    expect(loaded.id).toBe('engine-smoke');
    expect(loaded.cases[0]).toMatchObject({
      path: 'src/answer.tsx',
      headContent: f.head,
      headDigest: hash(f.head),
      diffDigest: hash(f.diff),
    });
    expect(loaded.cases[0]!.expected).toEqual([
      {
        file: 'src/answer.tsx',
        severity: 'blocker',
        title: 'Avoid eval() on untrusted input',
        line: 1,
      },
    ]);
    expect(JSON.stringify(loaded.provenance)).not.toContain(f.head);
    expect(Object.isFrozen(loaded.cases[0]!.expected[0])).toBe(true);
    await writeFile(join(f.root, 'snapshots/head'), 'changed after admission');
    expect(loaded.cases[0]!.headContent).toBe(f.head);
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'integrity',
    });
  });

  it('admits a genuinely clean case only with zero explicit matchers', async () => {
    const f = await fixture();
    f.caseValue.expected_findings = [];
    f.caseValue.labels = ['synthetic', 'clean', 'correctness'];
    f.manifest.cases[0]!.matchers = [];
    await f.save();
    const loaded = await loadEvaluationCorpus(f.root, 'manifest.json');
    expect(loaded.cases[0]!.expected).toEqual([]);
    expect(loaded.provenance.cases[0]!.expectedFindings).toBe(0);
  });

  it('preserves a source BOM as exact text rather than silently stripping bytes', async () => {
    const f = await fixture();
    const source = '\ufeff' + f.head;
    await writeFile(join(f.root, 'snapshots/head'), source);
    f.caseValue.snapshot.head.sha256 = hash(source);
    await f.save();
    const loaded = await loadEvaluationCorpus(f.root, 'manifest.json');
    expect(loaded.cases[0]!.headContent).toBe(source);
    expect(hash(loaded.cases[0]!.headContent)).toBe(loaded.cases[0]!.headDigest);
  });

  it.each([
    '../escape.json',
    '/etc/passwd',
    'cases//case.json',
    'cases/./case.json',
    'cases/../case.json',
    'C:/case.json',
    'cases\\case.json',
    'cases/a\n.json',
    'cases/\ud800.json',
  ])('rejects unsafe local path %j', async (path) => {
    const f = await fixture();
    await expect(loadEvaluationCorpus(f.root, path)).rejects.toMatchObject({
      reason: 'unsafe_path',
    });
  });

  it('rejects both final-file and directory symlinks even when referenced bytes match', async () => {
    const f = await fixture();
    await symlink('head', join(f.root, 'snapshots/link'));
    f.caseValue.snapshot.head.path = 'snapshots/link';
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'unsafe_path',
    });
    await symlink('snapshots', join(f.root, 'alias'));
    f.caseValue.snapshot.head.path = 'alias/head';
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'unsafe_path',
    });
  });

  it('rejects symlinked corpus roots and ancestors before admitting any cases', async () => {
    const f = await fixture();
    const alias = await mkdtemp(join(tmpdir(), 'ctr-eval-alias-'));
    roots.push(alias);
    await symlink(f.root, join(alias, 'root'));
    await expect(loadEvaluationCorpus(join(alias, 'root'), 'manifest.json')).rejects.toMatchObject({
      reason: 'unsafe_path',
    });
    await expect(
      loadEvaluationCorpus(join(alias, 'root', 'snapshots'), 'head'),
    ).rejects.toMatchObject({
      reason: 'unsafe_path',
    });
  });

  it('refuses a non-regular FIFO without waiting for a writer', async () => {
    const f = await fixture();
    execFileSync('mkfifo', [join(f.root, 'snapshots/fifo')]);
    f.caseValue.snapshot.head.path = 'snapshots/fifo';
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'unsafe_path',
    });
  });

  it.each(['manifest.json', 'cases/case.json'])(
    'refuses a JSON FIFO at %s before parsing or waiting for a writer',
    async (path) => {
      const f = await fixture();
      await rm(join(f.root, path));
      execFileSync('mkfifo', [join(f.root, path)]);
      await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
        reason: 'unsafe_path',
      });
    },
  );

  it.each([Buffer.from([0xc0, 0xaf]), Buffer.from('binary\0content')])(
    'rejects malformed UTF8 or binary bytes',
    async (bytes) => {
      const f = await fixture();
      await writeFile(join(f.root, 'snapshots/head'), bytes);
      f.caseValue.snapshot.head.sha256 = hash(bytes);
      await f.save();
      await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
        reason: 'invalid_case',
      });
    },
  );

  it('checks the case hash before any reinterpretation', async () => {
    const f = await fixture();
    await writeFile(join(f.root, 'cases/case.json'), '{}');
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'integrity',
    });
  });

  it('rejects unknown versions/keys and legacy cases rather than guessing identities', async () => {
    const f = await fixture();
    f.manifest.version = 2;
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_manifest',
    });
    f.manifest.version = 1;
    f.caseValue.version = 2;
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_case',
    });
    f.caseValue.version = 1;
    await f.save();
    const object = JSON.parse(await readFile(join(f.root, 'cases/case.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    delete object['version'];
    const legacy = JSON.stringify(object);
    await writeFile(join(f.root, 'cases/case.json'), legacy);
    f.manifest.cases[0]!.sha256 = hash(legacy);
    await writeFile(join(f.root, 'manifest.json'), JSON.stringify(f.manifest));
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_case',
    });
    await writeFile(
      join(f.root, 'manifest.json'),
      JSON.stringify({ ...f.manifest, execute: 'untrusted' }),
    );
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_manifest',
    });
  });

  it('rejects fabricated real-source claims, invalid dates and mismatched repository paths', async () => {
    const f = await fixture();
    f.caseValue.source.synthetic = false;
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_case',
    });
    f.caseValue.source.synthetic = true;
    f.caseValue.source.captured_at = '2026-02-29';
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_case',
    });
    f.caseValue.source.captured_at = '2026-11-13';
    f.caseValue.snapshot.head.repo_path = 'src/other.tsx';
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_case',
    });
  });

  it('requires exact unambiguous machine annotations for every positive label', async () => {
    const f = await fixture();
    const matcher = f.manifest.cases[0]!.matchers[0]!;
    f.manifest.cases[0]!.matchers = [];
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_case',
    });
    f.caseValue.expected_findings.push({ ...f.caseValue.expected_findings[0]! });
    f.manifest.cases[0]!.matchers = [matcher, { ...matcher }];
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_manifest',
    });
  });

  it('rejects duplicate case paths and duplicate case IDs', async () => {
    const f = await fixture();
    f.manifest.cases.push({ ...f.manifest.cases[0]! });
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_manifest',
    });
    await writeFile(
      join(f.root, 'cases/another.json'),
      await readFile(join(f.root, 'cases/case.json')),
    );
    f.manifest.cases[1]!.path = 'cases/another.json';
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_manifest',
    });
  });

  it('enforces manifest/file/depth/count/aggregate limits', async () => {
    const f = await fixture();
    await writeFile(join(f.root, 'manifest.json'), ' '.repeat(65537));
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'resource_limit',
    });
    await f.save();
    await writeFile(join(f.root, 'snapshots/head'), 'x'.repeat(1048577));
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'resource_limit',
    });
    await writeFile(join(f.root, 'manifest.json'), '['.repeat(34) + '0' + ']'.repeat(34));
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'resource_limit',
    });
    f.manifest.cases = Array.from({ length: 33 }, () => ({ ...f.manifest.cases[0]! }));
    await f.save();
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'invalid_manifest',
    });
    const large = ' '.repeat(1048576);
    for (const path of ['snapshots/base', 'snapshots/head', 'cases/change.diff'])
      await writeFile(join(f.root, path), large);
    f.caseValue.snapshot.base.sha256 = hash(large);
    f.caseValue.snapshot.head.sha256 = hash(large);
    f.caseValue.expected_findings = [];
    f.manifest.cases = [];
    for (let i = 0; i < 3; i++) {
      const value = JSON.stringify({ ...f.caseValue, id: `budget-${i}` });
      const path = `cases/budget-${i}.json`;
      await writeFile(join(f.root, path), value);
      f.manifest.cases.push({ path, sha256: hash(value), matchers: [] });
    }
    await writeFile(join(f.root, 'manifest.json'), JSON.stringify(f.manifest));
    await expect(loadEvaluationCorpus(f.root, 'manifest.json')).rejects.toMatchObject({
      reason: 'resource_limit',
    });
  });

  it('honors cancellation without exposing filesystem errors or corpus bytes', async () => {
    const f = await fixture();
    const controller = new AbortController();
    controller.abort(new Error('sensitive caller reason'));
    await expect(
      loadEvaluationCorpus(f.root, 'manifest.json', controller.signal),
    ).rejects.toMatchObject({ reason: 'cancelled', message: 'Evaluation corpus cancelled' });
    await expect(loadEvaluationCorpus(f.root, 'missing.json')).rejects.toMatchObject({
      reason: 'unavailable',
      message: 'Evaluation corpus unavailable',
    });
  });
});

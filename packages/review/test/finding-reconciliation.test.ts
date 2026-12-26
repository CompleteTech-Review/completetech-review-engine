import { describe, expect, it } from 'vitest';
import { buildFindingFingerprintV2 } from '@ctr/core';
import { extractAnchors } from '../src/fingerprint-anchor.js';
import {
  MockModelGateway,
  renderDryRunPayload,
  runMockReview,
  runMockReviewWithReconciliation,
  type ReconciliationPrior,
  type ReviewInput,
} from '../src/index.js';

const oldHead = 'a'.repeat(40),
  newHead = 'b'.repeat(40),
  path = 'src/a.ts';
const oldContent = 'function f(x: string) { eval(x); }';
const input = (content: string): ReviewInput => ({
  tenantId: 'tenant',
  repository: 'org/repo',
  pullRequestNumber: 1,
  headSha: newHead,
  files: [{ path, content }],
});
let cachedPrior: Promise<Readonly<ReconciliationPrior>> | undefined;
async function prior(): Promise<ReconciliationPrior> {
  cachedPrior ??= new MockModelGateway()
    .complete({
      headSha: oldHead,
      files: [{ path, content: oldContent }],
    })
    .then((response) =>
      Object.freeze({
        tenantId: 'tenant',
        repository: 'org/repo',
        pullRequestNumber: 1,
        headSha: oldHead,
        path,
        content: oldContent,
        fingerprint: response.findings[0]!.fingerprint,
        state: 'open' as const,
        agentKey: 'mock-reviewer',
        rule: 'security/no-eval',
        algorithm: 'ctr-finding/v2' as const,
        anchorCodec: 'typescript-5.9.3/ast-v1' as const,
      }),
    )
    .catch((error: unknown) => {
      cachedPrior = undefined;
      throw error;
    });
  return { ...(await cachedPrior) };
}
describe('offline finding reconciliation', () => {
  it('keeps concurrent observations and caller-asserted states independent', async () => {
    const h = await prior();
    const moved = input('\n\n' + oldContent);
    const absent = input('function f(x: string) { return x; }');
    const unavailable = { ...input(''), files: [] };
    const [open, regressed, resolved, unknown] = await Promise.all([
      runMockReviewWithReconciliation(moved, h),
      runMockReviewWithReconciliation(moved, { ...h, state: 'resolved' }),
      runMockReviewWithReconciliation(absent, h),
      runMockReviewWithReconciliation(unavailable, h),
    ]);
    expect(open.reconciliation).toMatchObject({
      classification: 'unchanged',
      reason: 'matched',
      currentLine: 3,
      fingerprint: h.fingerprint,
    });
    expect(regressed.reconciliation).toMatchObject({
      classification: 'regressed',
      reason: 'matched',
      currentLine: 3,
      fingerprint: h.fingerprint,
    });
    expect(resolved.reconciliation).toMatchObject({
      classification: 'resolved_in_observed_scope',
      reason: 'absent',
    });
    expect(unknown.reconciliation).toMatchObject({
      classification: 'unknown',
      reason: 'current_unavailable',
    });
    expect(open.findings).toEqual(regressed.findings);
    expect(open.decision).toEqual(regressed.decision);
    const openPayload = renderDryRunPayload(open);
    const regressedPayload = renderDryRunPayload(regressed);
    expect(openPayload.review).toEqual(regressedPayload.review);
    expect(openPayload.check).toEqual(regressedPayload.check);
  }, 30000);
  it('tracks shifted target behind a distinct first eval without adding policy findings', async () => {
    const h = await prior();
    const current = input('function g() { eval(1); }\n\n' + oldContent);
    const actual = await runMockReviewWithReconciliation(current, h);
    const normal = await runMockReview(current);
    expect(actual.reconciliation).toMatchObject({
      classification: 'unchanged',
      reason: 'matched',
      currentLine: 3,
      fingerprint: h.fingerprint,
    });
    expect(actual.findings).toEqual(normal.findings);
    expect(actual.decision).toEqual(normal.decision);
    expect(renderDryRunPayload(actual).review.comments).toEqual(
      renderDryRunPayload(normal).review.comments,
    );
  }, 30000);
  it('distinguishes scoped absence, conditional regression, and continued absence', async () => {
    const h = await prior();
    expect(
      (await runMockReviewWithReconciliation(input('function f() {}'), h)).reconciliation
        .classification,
    ).toBe('resolved_in_observed_scope');
    expect(
      (await runMockReviewWithReconciliation(input(oldContent), { ...h, state: 'resolved' }))
        .reconciliation.classification,
    ).toBe('regressed');
    expect(
      (await runMockReviewWithReconciliation(input('function f() {}'), { ...h, state: 'resolved' }))
        .reconciliation.classification,
    ).toBe('unchanged');
  }, 30000);
  it('requires retained target evidence to distinguish resolution from regression across commits', async () => {
    const original = await prior();
    // Apply inert, line-oriented fixture diffs to labelled snapshots. These are
    // caller-supplied bytes and head labels, not authenticated Git history.
    const apply = (before: string, removed: string[], added: string[]): string => {
      const lines = before.split('\n');
      const start = lines.findIndex((_, i) => removed.every((line, n) => lines[i + n] === line));
      expect(start).toBeGreaterThanOrEqual(0);
      lines.splice(start, removed.length, ...added);
      return lines.join('\n');
    };
    const a = oldContent;
    const b = apply(a, [oldContent], ['function f(x: string) { return x; }']);
    const c = apply(b, [b], ['function g() { eval(1); }', b]);
    const d = apply(c, [b], ['', oldContent]);
    const commits = {
      a: { head: oldHead, content: a },
      b: { head: 'b'.repeat(40), content: b },
      c: { head: 'c'.repeat(40), content: c },
      d: { head: 'd'.repeat(40), content: d },
    };
    const at = (commit: { head: string; content: string }): ReviewInput => ({
      ...input(commit.content),
      headSha: commit.head,
    });

    const resolved = await runMockReviewWithReconciliation(at(commits.b), original);
    expect(resolved.reconciliation).toMatchObject({
      priorHeadSha: commits.a.head,
      currentHeadSha: commits.b.head,
      fingerprint: original.fingerprint,
      classification: 'resolved_in_observed_scope',
      reason: 'absent',
    });

    // The caller retains A as target evidence and asserts the state observed at B.
    // B itself cannot prove the original target because it no longer contains it.
    const retained = { ...original, state: 'resolved' as const };
    const unverified = await runMockReviewWithReconciliation(at(commits.d), {
      ...retained,
      headSha: commits.b.head,
      content: commits.b.content,
    });
    expect(unverified.reconciliation).toMatchObject({
      classification: 'unknown',
      reason: 'target_unverified',
    });
    const stillAbsent = await runMockReviewWithReconciliation(at(commits.c), retained);
    expect(stillAbsent.reconciliation).toMatchObject({
      currentHeadSha: commits.c.head,
      fingerprint: original.fingerprint,
      classification: 'unchanged',
      reason: 'absent',
    });
    const returned = await runMockReviewWithReconciliation(at(commits.d), retained);
    expect(returned.reconciliation).toMatchObject({
      currentHeadSha: commits.d.head,
      fingerprint: original.fingerprint,
      classification: 'regressed',
      reason: 'matched',
      currentLine: 3,
    });
    const openControl = await runMockReviewWithReconciliation(at(commits.d), original);
    expect(openControl.reconciliation).toMatchObject({
      classification: 'unchanged',
      reason: 'matched',
      currentLine: 3,
    });
  }, 30000);
  it('does not accept an invented prior hash or an omitted path', async () => {
    const h = await prior();
    expect(
      (
        await runMockReviewWithReconciliation(input('function f() {}'), {
          ...h,
          fingerprint: '0'.repeat(32),
        })
      ).reconciliation.reason,
    ).toBe('target_unverified');
    expect(
      (await runMockReviewWithReconciliation({ ...input(''), files: [] }, h)).reconciliation.reason,
    ).toBe('current_unavailable');
  }, 30000);
  it('treats ambiguous or invalid prior observations as unknown', async () => {
    const h = await prior();
    expect(
      (
        await runMockReviewWithReconciliation(input('function f() {}'), {
          ...h,
          content: 'function f(x: string) { eval(x); eval(x); }',
        })
      ).reconciliation.classification,
    ).toBe('unknown');
    expect(
      (
        await runMockReviewWithReconciliation(input('function f() {}'), {
          ...h,
          content: 'function (',
        })
      ).reconciliation.classification,
    ).toBe('unknown');
  }, 30000);
  it('returns unknown when a later candidate is not encodable', async () => {
    const h = await prior();
    const result = await runMockReviewWithReconciliation(
      input('function g() { eval(1); eval(() => 2); }'),
      h,
    );
    expect(result.reconciliation).toMatchObject({
      classification: 'unknown',
      reason: 'observation_failed',
    });
  }, 30000);
  it('rejects scope/version/head and accessor violations without executing accessors', async () => {
    const h = await prior();
    await expect(
      runMockReviewWithReconciliation(input(oldContent), { ...h, headSha: newHead }),
    ).rejects.toThrow('Invalid reconciliation input');
    await expect(
      runMockReviewWithReconciliation(input(oldContent), { ...h, tenantId: 'other' }),
    ).rejects.toThrow('Invalid reconciliation input');
    await expect(
      runMockReviewWithReconciliation(input(oldContent), { ...h, algorithm: 'v1' } as never),
    ).rejects.toThrow('Invalid reconciliation input');
    let called = false;
    const malicious = {
      ...h,
      get content() {
        called = true;
        return oldContent;
      },
    };
    await expect(runMockReviewWithReconciliation(input(oldContent), malicious)).rejects.toThrow(
      'Invalid reconciliation input',
    );
    expect(called).toBe(false);
  }, 30000);
  it('rejects malformed graphs and keeps ordinary review failures as failures', async () => {
    const h = await prior();
    await expect(runMockReviewWithReconciliation(input('function ('), h)).rejects.toThrow();
    await expect(
      runMockReviewWithReconciliation(input(oldContent), { ...h, path: 'a\0.ts' }),
    ).rejects.toThrow('Invalid reconciliation input');
    await expect(
      runMockReviewWithReconciliation(input(oldContent), { ...h, repository: 'other/repo' }),
    ).rejects.toThrow('Invalid reconciliation input');
    const oversized = { ...h, content: 'x'.repeat(1024 * 1024 + 1) };
    await expect(runMockReviewWithReconciliation(input(oldContent), oversized)).rejects.toThrow(
      'Invalid reconciliation input',
    );
    for (const suffix of ['\0', '\ud800']) {
      await expect(
        runMockReviewWithReconciliation(
          { ...input(''), files: [] },
          { ...h, content: 'x'.repeat(512 * 1024 + 1) + suffix },
        ),
      ).rejects.toThrow('Invalid reconciliation input');
    }
  }, 30000);
  it('rejects sparse and extra array properties rather than dropping files', async () => {
    const h = await prior();
    const files = new Array(1);
    Object.defineProperty(files, '4294967295', {
      value: { path, content: oldContent },
      enumerable: true,
    });
    await expect(runMockReviewWithReconciliation({ ...input(''), files }, h)).rejects.toThrow(
      'Invalid reconciliation input',
    );
    const votes = new Array(1);
    Object.defineProperty(votes, '4294967295', { value: {}, enumerable: true });
    await expect(
      runMockReviewWithReconciliation({ ...input(oldContent), votes } as ReviewInput, h),
    ).rejects.toThrow('Invalid reconciliation input');
    const accessor = [{ path, content: oldContent }];
    Object.defineProperty(accessor, '0', {
      get() {
        throw Error('must not execute');
      },
      enumerable: true,
    });
    await expect(
      runMockReviewWithReconciliation({ ...input(''), files: accessor }, h),
    ).rejects.toThrow('Invalid reconciliation input');
  }, 30000);
  it('treats parenthesized eval and exhausted encoding reservation as unknown', async () => {
    const h = await prior();
    const wrapped = await runMockReviewWithReconciliation(
      input('function f(x: string) { (eval)(x); }'),
      h,
    );
    expect(wrapped.reconciliation).toMatchObject({
      classification: 'unknown',
      reason: 'observation_failed',
    });
    const many = `function g() { ${Array.from({ length: 3000 }, (_, i) => `eval(${i});`).join(' ')} }\n${oldContent}`;
    expect(
      (await runMockReviewWithReconciliation(input(many), h)).reconciliation.classification,
    ).toBe('unknown');
    const nested = Array.from(
      { length: 30 },
      (_, i) => 'eval('.repeat(55) + String(i) + ')'.repeat(55) + ';',
    ).join(' ');
    expect(
      (await runMockReviewWithReconciliation(input(`function g() { ${nested} }\n${oldContent}`), h))
        .reconciliation.classification,
    ).toBe('unknown');
  }, 30000);
  it('matches accepted core v2 identity bytes for a literal anchor', async () => {
    const literal = 'function f() { eval("a b"); }';
    const [anchor] = await extractAnchors(
      [{ path, content: literal }],
      [{ file: path, rule: 'security/no-eval' }],
      true,
    );
    const expected = buildFindingFingerprintV2({
      agentId: 'mock-reviewer',
      rule: 'security/no-eval',
      file: path,
      identity: ['source', 'typescript-5.9.3/ast-v1', anchor!.anchor, anchor!.discriminator],
    });
    const mock = await new MockModelGateway().complete({
      headSha: oldHead,
      files: [{ path, content: literal }],
    });
    expect(mock.findings[0]!.fingerprint).toBe(expected);
    const h = { ...(await prior()), content: literal, fingerprint: expected };
    expect((await runMockReviewWithReconciliation(input(literal), h)).reconciliation).toMatchObject(
      { classification: 'unchanged', reason: 'matched' },
    );
  }, 30000);
  it('bounds repeated long-path fingerprint serialization before allocation', async () => {
    const longPath = 'src/' + 'p'.repeat(12000) + '.ts';
    const original = await new MockModelGateway().complete({
      headSha: oldHead,
      files: [{ path: longPath, content: oldContent }],
    });
    const h = {
      ...(await prior()),
      path: longPath,
      fingerprint: original.findings[0]!.fingerprint,
    };
    const review = (content: string): ReviewInput => ({
      ...input(''),
      files: [{ path: longPath, content }],
    });
    expect(
      (await runMockReviewWithReconciliation(review(oldContent), h)).reconciliation,
    ).toMatchObject({ classification: 'unchanged', reason: 'matched' });
    const many = `function g() { ${Array.from({ length: 24 }, (_, i) => `eval(${i});`).join(' ')} }\n${oldContent}`;
    expect((await runMockReviewWithReconciliation(review(many), h)).reconciliation).toMatchObject({
      classification: 'unknown',
      reason: 'resource_limit',
    });
  }, 30000);
  it('rejects too many files before inspecting any file element', async () => {
    const h = await prior();
    let visits = 0;
    const sentinel = new Proxy(
      { path, content: oldContent },
      {
        getPrototypeOf(target) {
          visits++;
          return Reflect.getPrototypeOf(target);
        },
      },
    );
    await expect(
      runMockReviewWithReconciliation({ ...input(''), files: Array(101).fill(sentinel) }, h),
    ).rejects.toThrow('Invalid reconciliation input');
    expect(visits).toBe(0);
  }, 30000);
  it('stops at the aggregate budget before visiting a later record', async () => {
    const h = await prior();
    let visits = 0;
    const sentinel = new Proxy(
      { path: 'src/later.ts', content: '' },
      {
        getPrototypeOf(target) {
          visits++;
          return Reflect.getPrototypeOf(target);
        },
      },
    );
    const files = Array.from({ length: 9 }, (_, i) => ({
      path: `src/${i}.ts`,
      content: 'x'.repeat(512 * 1024),
    }));
    files.push(sentinel);
    await expect(runMockReviewWithReconciliation({ ...input(''), files }, h)).rejects.toThrow(
      'Invalid reconciliation input',
    );
    expect(visits).toBe(0);
  }, 30000);
  it('charges slash-containing unknown keys as metadata and retains the valid control', async () => {
    const h = await prior();
    let visits = 0;
    const sentinel = new Proxy(
      {},
      {
        getPrototypeOf(target) {
          visits++;
          return Reflect.getPrototypeOf(target);
        },
      },
    );
    const malicious = {
      ...input(oldContent),
      'files/0/content': 'x'.repeat(65537),
      later: sentinel,
    };
    await expect(runMockReviewWithReconciliation(malicious, h)).rejects.toThrow(
      'Invalid reconciliation input',
    );
    expect(visits).toBe(0);
    expect(
      (await runMockReviewWithReconciliation(input(oldContent), h)).reconciliation.classification,
    ).toBe('unchanged');
  }, 30000);
  it('detaches inputs before asynchronous work and enforces new-entry limits', async () => {
    const h = await prior();
    const current = input(oldContent);
    const pending = runMockReviewWithReconciliation(current, h);
    (current.files[0] as { content: string }).content = 'function f() {}';
    expect((await pending).reconciliation.classification).toBe('unchanged');
    await expect(
      runMockReviewWithReconciliation(input('x'.repeat(512 * 1024 + 1)), h),
    ).rejects.toThrow('Invalid reconciliation input');
    const many = Array.from({ length: 9 }, (_, i) => ({
      path: `src/${i}.ts`,
      content: 'x'.repeat(512 * 1024),
    }));
    await expect(runMockReviewWithReconciliation({ ...input(''), files: many }, h)).rejects.toThrow(
      'Invalid reconciliation input',
    );
    const tooMany = Array.from({ length: 101 }, (_, i) => ({ path: `src/${i}.ts`, content: '' }));
    await expect(
      runMockReviewWithReconciliation({ ...input(''), files: tooMany }, h),
    ).rejects.toThrow('Invalid reconciliation input');
  }, 30000);
});

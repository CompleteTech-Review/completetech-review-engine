import { describe, expect, it, vi } from 'vitest';
import {
  createAlertInstanceSource,
  type CodeScanningInstancePage,
} from '../src/alert-instance-pages.js';

const scope = { installationId: 3, repositoryId: 8, headSha: 'a'.repeat(40) };
const instance = (commitSha = scope.headSha) => ({
  commitSha,
  ruleId: 'js/xss',
  location: { path: 'src/file.ts', startLine: 4, endLine: 5 },
  message: 'Unsafe output',
  severity: 'warning' as const,
});
const inventory = [
  { number: 10, ruleId: 'js/xss' },
  { number: 11, ruleId: 'js/xss' },
];
const makeSource = (exchange: Parameters<typeof createAlertInstanceSource>[0]['exchange']) =>
  createAlertInstanceSource({ inventory, toolByRule: { 'js/xss': 'codeql' }, exchange });

describe('createAlertInstanceSource', () => {
  it('enumerates several alerts across pages and preserves instance commits and identity', async () => {
    const exchange = vi.fn(
      async (_grant, alertNumber, cursor): Promise<CodeScanningInstancePage> => {
        if (alertNumber === 10 && cursor === null)
          return { instances: [instance('b'.repeat(40))], next: 'p2' };
        if (alertNumber === 10) return { instances: [], next: null };
        return { instances: [instance()], next: null };
      },
    );
    const source = makeSource(exchange);
    const first = await source.read(scope, null);
    expect(first.alerts).toMatchObject([
      { alertNumber: 10, headSha: 'b'.repeat(40), ruleId: 'js/xss', toolId: 'codeql' },
    ]);
    expect(first.next).toBeTruthy();
    const second = await source.read(scope, first.next);
    expect(second).toMatchObject({
      alerts: [{ alertNumber: 11, headSha: scope.headSha }],
      next: null,
    });
    expect(exchange.mock.calls[0]?.[0]).toEqual({
      installationId: 3,
      repositoryId: 8,
      security: 'read',
    });
  });

  it('returns empty intermediate pages with a continuation and complete emptiness at the end', async () => {
    const source = makeSource(async (_grant, alertNumber, cursor) => {
      if (alertNumber === 10 && cursor === null) return { instances: [], next: 'more' };
      return { instances: [], next: null };
    });
    const first = await source.read(scope, null);
    expect(first).toMatchObject({ alerts: [], next: expect.any(String) });
    expect(await source.read(scope, first.next)).toMatchObject({ alerts: [], next: null });
    expect(
      await createAlertInstanceSource({ inventory: [], toolByRule: {}, exchange: vi.fn() }).read(
        scope,
        null,
      ),
    ).toMatchObject({ alerts: [], next: null });
  });

  it('rejects a continuation for another repository before making another exchange', async () => {
    const exchange = vi.fn(async () => ({ instances: [], next: 'more' }));
    const source = makeSource(exchange);
    const first = await source.read(scope, null);
    await expect(source.read({ ...scope, repositoryId: 9 }, first.next)).rejects.toThrow(
      'continuation',
    );
    expect(exchange).toHaveBeenCalledTimes(1);
  });

  it('rejects missing commit SHAs and malformed locations without substituting the requested head', async () => {
    const missingCommit = makeSource(async () => ({
      instances: [{ ...instance(), commitSha: '' }],
      next: null,
    }));
    await expect(missingCommit.read(scope, null)).rejects.toThrow('Malformed alert instance');
    const badLocation = makeSource(async () => ({
      instances: [{ ...instance(), location: { path: 'x', startLine: 0, endLine: 2 } }],
      next: null,
    }));
    await expect(badLocation.read(scope, null)).rejects.toThrow('Malformed alert instance');
  });

  it('keeps a repeated upstream continuation visible to the evidence reader', async () => {
    const source = makeSource(async (_grant, _number, cursor) => ({
      instances: [],
      next: cursor ?? 'loop',
    }));
    const first = await source.read(scope, null);
    const repeated = await source.read(scope, first.next);
    expect(repeated.next).toBe(first.next);
  });

  it('passes cancellation through and does not begin a subsequent exchange', async () => {
    const controller = new AbortController();
    const exchange = vi.fn(async (_grant, _number, _cursor, signal) => {
      expect(signal).toBe(controller.signal);
      controller.abort(new Error('cancelled'));
      return { instances: [], next: 'next' };
    });
    const source = makeSource(exchange);
    await expect(source.read(scope, null, controller.signal)).rejects.toThrow('cancelled');
    expect(exchange).toHaveBeenCalledTimes(1);
  });
});

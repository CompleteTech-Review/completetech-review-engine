import { describe, expect, it, vi } from 'vitest';
import {
  createAuthorizedAlertSource,
  type SecurityPermission,
} from '../src/authorized-alert-source.js';
import {
  ingestHeadScanningAlerts,
  type AlertObservation,
  type AlertPage,
  type AlertScope,
} from '../src/head-scanning-alerts.js';

const scope: AlertScope = {
  installationId: 17,
  repositoryId: 42,
  headSha: 'a'.repeat(40),
};
const permission: SecurityPermission = { ...scope, security: 'read' };
const previousHead = 'b'.repeat(40);
const alert = (alertNumber: number, changes: Partial<AlertObservation> = {}): AlertObservation => ({
  ...scope,
  alertNumber,
  toolId: 'codeql',
  ruleId: `rule-${alertNumber}`,
  message: `Finding ${alertNumber}`,
  severity: 'warning',
  path: `src/file-${alertNumber}.ts`,
  startLine: alertNumber,
  endLine: alertNumber + 1,
  ...changes,
});
const page = (alerts: readonly AlertObservation[], next: string | null): AlertPage => ({
  ...scope,
  alerts,
  next,
});
const provenance = () => ({ toolName: 'CodeQL', toolVersion: '2.19', tier: 1 as const });

function harness(pages: ReadonlyMap<string | null, AlertPage>) {
  const read = vi.fn(async (_requestedScope: AlertScope, cursor: string | null) => {
    const result = pages.get(cursor);
    if (!result) throw new Error(`Unexpected cursor ${cursor}`);
    return result;
  });
  const permissions = vi.fn(async (): Promise<SecurityPermission | null> => permission);
  const source = createAuthorizedAlertSource({ scope, source: { read }, permissions });
  const run = (signal?: AbortSignal) =>
    ingestHeadScanningAlerts({ scope, permission, source, toolProvenance: provenance }, signal);
  return { read, permissions, run };
}

describe('authorized head alert ingestion evidence package', () => {
  it('normalizes the same inventory identically across page layouts and preserves exact identities', async () => {
    const old = alert(4, { headSha: previousHead, message: 'Obsolete instance' });
    const one = alert(4);
    const two = alert(9);
    const layouts = [
      new Map([
        [null, page([old, one], 'p1')],
        ['p1', page([], 'p2')],
        ['p2', page([two], null)],
      ]),
      new Map([
        [null, page([], 'p1')],
        ['p1', page([one], 'p2')],
        ['p2', page([old, two], null)],
      ]),
      new Map([
        [null, page([old], 'p1')],
        ['p1', page([one, two], null)],
      ]),
    ];

    const results = await Promise.all(
      layouts.map(async (pages) => {
        const h = harness(pages);
        const result = await h.run();
        expect(result.status).toBe('complete');
        if (result.status !== 'complete') throw new Error('Expected complete inventory');
        expect(result.alerts.map(({ identity }) => identity)).toEqual([
          { installationId: 17, repositoryId: 42, alertNumber: 4, toolId: 'codeql' },
          { installationId: 17, repositoryId: 42, alertNumber: 9, toolId: 'codeql' },
        ]);
        expect(h.permissions).toHaveBeenCalledTimes(h.read.mock.calls.length * 2);
        return result.alerts.map(({ identity, evidence }) => ({ identity, evidence }));
      }),
    );

    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    expect(results[0]?.[0]?.evidence.results).toEqual([
      {
        ruleId: 'rule-4',
        message: 'Finding 4',
        severity: 'medium',
        path: 'src/file-4.ts',
        startLine: 4,
        endLine: 5,
      },
    ]);
  });

  it('deduplicates a replay that crosses a page boundary', async () => {
    const repeated = alert(11);
    const h = harness(
      new Map([
        [null, page([repeated], 'next')],
        ['next', page([repeated], null)],
      ]),
    );

    const result = await h.run();

    expect(result.status).toBe('complete');
    if (result.status === 'complete')
      expect(result.alerts.map((item) => item.identity.alertNumber)).toEqual([11]);
    expect(h.read.mock.calls.map(([, cursor]) => cursor)).toEqual([null, 'next']);
    expect(h.permissions).toHaveBeenCalledTimes(4);
  });

  it('rejects permission loss after a page and stops before reading the next page', async () => {
    const h = harness(
      new Map([
        [null, page([alert(1)], 'next')],
        ['next', page([alert(2)], null)],
      ]),
    );
    h.permissions.mockImplementation(async () =>
      h.permissions.mock.calls.length <= 2 ? permission : null,
    );

    await expect(h.run()).rejects.toMatchObject({ name: 'AlertPermissionUnavailableError' });
    expect(h.read.mock.calls.map(([, cursor]) => cursor)).toEqual([null]);
    expect(h.permissions).toHaveBeenCalledTimes(3);
  });

  it('rejects an unrelated repository on a later page without returning earlier evidence', async () => {
    const h = harness(
      new Map([
        [null, page([alert(1)], 'next')],
        ['next', { ...page([alert(2)], null), repositoryId: 99 }],
      ]),
    );

    await expect(h.run()).rejects.toMatchObject({ reason: 'invalid_provenance' });
    expect(h.read).toHaveBeenCalledTimes(2);
    expect(h.permissions).toHaveBeenCalledTimes(4);
  });

  it('rejects a conflicting replay on a later page without returning earlier evidence', async () => {
    const h = harness(
      new Map([
        [null, page([alert(3)], 'next')],
        ['next', page([alert(3, { message: 'Changed alert instance' })], null)],
      ]),
    );

    await expect(h.run()).rejects.toMatchObject({ reason: 'invalid_provenance' });
    expect(h.read.mock.calls.map(([, cursor]) => cursor)).toEqual([null, 'next']);
    expect(h.permissions).toHaveBeenCalledTimes(4);
  });

  it('propagates cancellation during a later read and does not expose the earlier page as complete', async () => {
    const controller = new AbortController();
    const read = vi.fn(async (_requestedScope: AlertScope, cursor: string | null) => {
      if (cursor === null) return page([alert(5)], 'next');
      controller.abort(new Error('inventory cancelled'));
      return page([alert(6)], null);
    });
    const permissions = vi.fn(async (): Promise<SecurityPermission | null> => permission);
    const source = createAuthorizedAlertSource({ scope, source: { read }, permissions });

    await expect(
      ingestHeadScanningAlerts(
        { scope, permission, source, toolProvenance: provenance },
        controller.signal,
      ),
    ).rejects.toThrow('inventory cancelled');
    expect(read.mock.calls.map(([, cursor]) => cursor)).toEqual([null, 'next']);
    expect(permissions).toHaveBeenCalledTimes(3);
  });
});

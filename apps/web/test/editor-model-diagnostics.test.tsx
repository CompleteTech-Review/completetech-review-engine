// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.test/"}
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TenantDashboard from '../app/dashboard/[tenantId]/tenant-dashboard';

const tenant = '11111111-1111-1111-1111-111111111111';
const session = { tenantId: tenant, user: { id: '1', login: 'user' }, csrf: 'a'.repeat(43) };
const snapshot = {
  state: 'ready',
  servedAtMs: 1000,
  observedAtMs: 1000,
  expiresAtMs: 61000,
  repositories: [],
};
const turn = (id: string, provider: string, modelRevision: string) => ({
  id,
  type: 'model_turn',
  dependsOn: ['start'],
  config: {
    provider,
    model: 'shared',
    modelRevision,
    context: 'fresh',
    maxOutputTokens: 100,
    timeoutMs: 1000,
    maxCostMicrousd: 1000,
  },
});
const first = turn('first', 'provider-a', 'rev-1');
const second = turn('second', 'provider-a', 'rev-2');
const third = turn('third', 'provider-b', 'rev-2');
function draft(...turns: (typeof first)[]) {
  return JSON.stringify(
    {
      schemaVersion: 1,
      key: 'example',
      version: 1,
      nodes: [
        { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
        ...turns,
        { id: 'end', type: 'finish', dependsOn: turns.map((t) => t.id), config: {} },
      ],
    },
    null,
    2,
  );
}
const denied = (index: string, message: string) => ({
  code: 'model_turn_unavailable',
  path: ['nodes', index, 'config'],
  message,
});
const tier = { code: 'tier_mappings_unavailable', path: [], message: 'Tier mappings unavailable.' };
const result = (...errors: ReturnType<typeof denied>[]) =>
  Response.json({ valid: false, graphValid: true, complete: false, errors: [tier, ...errors] });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const container = document.createElement('div');
document.body.append(container);
const root = createRoot(container);
const fetcher = vi.fn(async (url: string) => {
  if (url.endsWith('/session')) return Response.json(session);
  if (url.endsWith('/repositories')) return Response.json(snapshot);
  throw new Error('Unexpected request');
});
beforeEach(async () => {
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(<TenantDashboard tenantId={tenant} />));
  fetcher.mockClear();
});
afterEach(() => {
  act(() => root.render(null));
  vi.unstubAllGlobals();
  localStorage.clear();
});

const editor = () => container.querySelector<HTMLElement>('[aria-label="Workflow editor"]')!;
const input = () => editor().querySelector('textarea')!;
const rows = () => [
  ...editor().querySelectorAll<HTMLLIElement>('[aria-label="Model selections"] > li'),
];
function edit(source: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      input(),
      source,
    );
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function validate(response: Response | Promise<Response>) {
  fetcher
    .mockResolvedValueOnce(Response.json(session))
    .mockImplementationOnce(async () => response);
  await act(async () => editor().querySelector('button')!.click());
}

it('shows the exact blocked pins and reasons next to the preview, with focus on the submitted config', async () => {
  const source = draft(first, second, third);
  edit(source);
  await validate(result(denied('3', 'Provider unavailable.'), denied('2', 'Revision withdrawn.')));
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    `/tenants/${tenant}/auth/session`,
    '/workflow-versions/validate',
    `/tenants/${tenant}/auth/session`,
  ]);
  expect(editor().querySelector('pre')!.textContent).toBe(source);
  expect(editor().querySelector('#workflow-diagnostics')!.textContent).toContain(tier.message);
  expect(input().getAttribute('aria-invalid')).toBe('true');
  expect(editor().textContent).toContain('Graph checks passed.');
  expect(editor().textContent).toContain('Graph checks do not authorize models.');
  expect(editor().textContent).toContain('cannot activate a workflow');
  expect(rows()).toHaveLength(3);
  const [a, b, c] = rows();
  expect(a!.textContent).toMatch(/first.*provider-a.*shared.*rev-1.*[Uu]nverified/);
  expect(a!.querySelector('button')).toBeNull();
  expect(b!.textContent).toMatch(/second.*provider-a.*shared.*rev-2.*Blocked.*Revision withdrawn/);
  expect(c!.textContent).toMatch(/third.*provider-b.*shared.*rev-2.*Blocked.*Provider unavailable/);
  expect(b!.closest('[aria-live="polite"]')).toBeTruthy();
  for (const [row, node] of [
    [b!, second],
    [c!, third],
  ] as const) {
    const button = row.querySelector('button')!;
    expect(button.tabIndex).toBe(0);
    expect(button.textContent).toContain(node.id);
    expect(
      document.getElementById(button.getAttribute('aria-describedby')!)!.textContent,
    ).toContain('Blocked');
    button.focus();
    act(() => button.click());
    expect(document.activeElement).toBe(input());
    expect(JSON.parse(source.slice(input().selectionStart, input().selectionEnd))).toEqual(
      node.config,
    );
    expect(input().value).toBe(source);
  }
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('clears results on editing and maps reordered nodes by the new array positions', async () => {
  edit(draft(first, second));
  await validate(result(denied('2', 'Old reason')));
  expect(rows()[1]!.textContent).toContain('Old reason');
  edit(draft(second, first));
  expect(rows()).toHaveLength(0);
  expect(input().hasAttribute('aria-invalid')).toBe(false);
  expect(editor().textContent).not.toContain('Old reason');
  expect(editor().querySelector('pre')).toBeNull();
  await validate(result(denied('1', 'New reason')));
  expect(rows()[0]!.textContent).toMatch(/second.*rev-2.*Blocked.*New reason/);
  expect(rows()[1]!.textContent).toMatch(/first.*rev-1.*[Uu]nverified/);
});

it('keeps unknown inventory and malformed paths in the linter without inferring a denial or approval', async () => {
  edit(draft(first));
  await validate(result());
  expect(rows()[0]!.textContent).toMatch(/unverified/i);
  expect(editor().textContent).toMatch(/inventory/i);
  const invalid = [
    [],
    ['nodes', '1'],
    ['nodes', '1', 'config', 'model'],
    ['nodes', '1', 'other'],
    ['other', '1', 'config'],
    ...['0', '2', '3', '01', '+1', ' 1', '1.0', '1e0', '-1', 'constructor'].map((i) => [
      'nodes',
      i,
      'config',
    ]),
  ].map((path, i) => ({ ...denied('1', `Invalid path ${i}.`), path }));
  await validate(result(...invalid, { ...denied('1', 'Other error.'), code: 'invalid_document' }));
  for (const issue of invalid)
    expect(editor().querySelector('#workflow-diagnostics')!.textContent).toContain(issue.message);
  expect(rows()[0]!.textContent).toMatch(/unverified/i);
  expect(rows()[0]!.textContent).not.toMatch(/Blocked|approved|authorized|Other error/i);
  expect(editor().querySelectorAll('button')).toHaveLength(1);
});

it('discards a validation that finishes after an edit and a new validation', async () => {
  let finish!: (value: Response) => void;
  const old = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  edit(draft(first, second));
  await validate(old);
  const request = vi.mocked(fetch).mock.calls[1]![1]!;
  edit(draft(second, first));
  expect(request.signal!.aborted).toBe(true);
  await validate(result(denied('2', 'Current reason')));
  await act(async () => finish(result(denied('2', 'Stale reason'))));
  expect(editor().textContent).not.toContain('Stale reason');
  expect(rows()[1]!.textContent).toMatch(/first.*rev-1.*Blocked.*Current reason/);
});

it('selects the reported config in compact JSON even when an earlier turn has an identical pin', async () => {
  const source = JSON.stringify(JSON.parse(draft(first, { ...first, id: 'repeat' })));
  edit(source);
  await validate(result(denied('1', 'Missing'), denied('2', 'Missing')));
  const button = rows()[1]!.querySelector('button')!;
  act(() => button.click());
  expect(input().selectionStart).toBe(source.lastIndexOf(JSON.stringify(first.config)));
  expect(input().value.slice(input().selectionStart, input().selectionEnd)).toBe(
    JSON.stringify(first.config),
  );
});

it('keeps a failed graph generic and clears classifications if revalidation is denied', async () => {
  edit(draft(first));
  await validate(
    Response.json({
      graphValid: false,
      complete: false,
      valid: false,
      errors: [denied('1', 'Unexpected issue.')],
    }),
  );
  expect(editor().textContent).toContain('Unexpected issue.');
  expect(rows()).toHaveLength(0);
  await validate(result(denied('1', 'Unavailable revision')));
  expect(rows()[0]!.textContent).toContain('Blocked');
  await validate(new Response(null, { status: 403 }));
  expect(rows()).toHaveLength(0);
  expect(editor().textContent).not.toContain('Unavailable revision');
  expect(editor().textContent).toContain('Validation is unavailable');
  expect(input().value).toBe(draft(first));
});

it('uses the submitted value for repeated JSON keys and keeps every denial for the same path', async () => {
  const source = draft(first).replace(
    '"id": "first"',
    '"config": {"model":"ignored"}, "id": "first"',
  );
  edit(source);
  await validate(result(denied('1', 'First reason.'), denied('1', 'Second reason.')));
  expect(rows()).toHaveLength(1);
  const row = rows()[0]!;
  expect(row.textContent).toMatch(/first.*shared.*Blocked.*First reason.*Second reason/);
  act(() => row.querySelector('button')!.click());
  expect(JSON.parse(source.slice(input().selectionStart, input().selectionEnd))).toEqual(
    first.config,
  );
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WorkflowEditor from '../app/dashboard/[tenantId]/workflow-editor';
import { locateDiagnostic } from '../app/dashboard/[tenantId]/workflow-data';

const snapshot = {
  deadline: 1000,
  wallDeadline: 1000,
  state: 'ready' as const,
  servedAtMs: 0,
  observedAtMs: 0,
  expiresAtMs: 1000,
  repositories: [],
};
const csrf = 'a'.repeat(43);
const identity = { userId: '1', login: 'user', csrf, snapshot };
const tenant = '11111111-1111-1111-1111-111111111111';
const container = document.createElement('div');
const root = createRoot(container);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => document.body.append(container));
afterEach(() => {
  act(() => root.render(null));
  container.remove();
  vi.unstubAllGlobals();
});

it('locates escaped keys, indices and multibyte source using UTF-16 offsets', () => {
  const source = '{"label":"🧪","nodes":[{"na\\u006de":"first"},{"name":"second"}]}';
  const range = locateDiagnostic(source, ['nodes', '1', 'name']);
  expect(range).not.toBeNull();
  expect(source.slice(range!.offset, range!.offset + range!.length)).toBe('"second"');
  expect(locateDiagnostic(source, ['nodes', '01'])).toBeNull();
  expect(locateDiagnostic(source, ['missing'])).toBeNull();
});

it('uses document selection for ambiguous or invalid paths and rejects duplicate keys', () => {
  expect(locateDiagnostic('{"nodes":[}', ['nodes'])).toBeNull();
  expect(locateDiagnostic('{"node\\u0073":[],"nodes":[]}', ['nodes'])).toBeNull();
});

it('offers keyboard operable location actions and clears diagnostics on source edits', async () => {
  const source = '{"nodes":[{"name":"café"}]}';
  const validation = {
    valid: false,
    graphValid: false,
    complete: true,
    errors: [
      { code: 'bad', path: ['nodes', '0', 'name'], message: 'Invalid name' },
      { code: 'missing', path: ['nodes', '4'], message: 'Missing node' },
    ],
  };
  const fetcher = vi.fn(async (input: RequestInfo | URL) =>
    String(input).endsWith('/auth/session')
      ? Response.json({
          tenantId: tenant,
          user: { id: '1', login: 'user' },
          csrf,
        })
      : Response.json(validation),
  );
  vi.stubGlobal('fetch', fetcher);
  const render = (value: string) => (
    <WorkflowEditor
      tenantId={tenant}
      identity={identity}
      source={value}
      onSourceChange={() => {}}
      onInvalid={() => {}}
    />
  );
  await act(async () => root.render(render(source)));
  await act(async () => (container.querySelector('button') as HTMLButtonElement).click());
  const action = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Show location'),
  )!;
  await act(async () => action.click());
  const input = container.querySelector('textarea')!;
  expect(document.activeElement).toBe(input);
  expect(source.slice(input.selectionStart, input.selectionEnd)).toBe('"café"');
  const fallback = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Select workflow document'),
  )!;
  await act(async () => fallback.click());
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(source.length);
  await act(async () => root.render(render('{"nodes":[]}')));
  expect(container.textContent).not.toContain('Invalid name');
});

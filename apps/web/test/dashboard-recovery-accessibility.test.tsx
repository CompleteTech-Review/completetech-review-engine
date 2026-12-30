// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.test/"}
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import axe from 'axe-core';
import { afterEach, expect, it, vi } from 'vitest';
import TenantDashboard from '../app/dashboard/[tenantId]/tenant-dashboard';

const tenant = '11111111-1111-1111-1111-111111111111';
const repo = '22222222-2222-2222-2222-222222222222';
const session = { tenantId: tenant, user: { id: '1', login: 'user' }, csrf: 'a'.repeat(43) };
const snapshot = {
  state: 'ready',
  servedAtMs: 1000,
  observedAtMs: 1000,
  expiresAtMs: 121000,
  repositories: [{ repositoryId: repo, fullName: 'org/repo' }],
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function audit(node: HTMLElement) {
  const result = await axe.run(node, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations).toEqual([]);
}

it('keeps focus available through repeated session outages, recovery, and lost access', async () => {
  vi.useFakeTimers();
  let outage: 'none' | 'unavailable' | 'denied' = 'none';
  let sessions = 0;
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/session')) {
      sessions++;
      if (outage === 'denied') return new Response('{}', { status: 403 });
      if (outage === 'unavailable') return new Response('{}', { status: 503 });
      return Response.json(session);
    }
    if (url.endsWith('/auth/repositories') || url.endsWith('/auth/repositories/refresh'))
      return Response.json(snapshot);
    return Response.json({ reviews: [] });
  });
  vi.stubGlobal('fetch', fetcher);
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  try {
    await act(async () => root.render(<TenantDashboard tenantId={tenant} />));
    const toggle = [...node.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Show reviews'),
    )!;
    await act(async () => toggle.click());
    toggle.focus();
    expect(document.activeElement).toBe(toggle);

    outage = 'unavailable';
    await act(async () => vi.advanceTimersByTimeAsync(15000));
    expect(node.textContent).toContain('Access is unavailable. Retrying automatically.');
    expect((document.activeElement as HTMLElement).textContent).toBe('Refresh access');
    expect((document.activeElement as HTMLElement).textContent?.trim()).toBe('Refresh access');
    expect(toggle.closest('[aria-hidden]')?.getAttribute('aria-hidden')).toBe('true');
    vi.useRealTimers();
    await audit(node);

    const firstRetryCount = sessions;
    outage = 'none';
    const retry = [...node.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Refresh access',
    )!;
    retry.focus();
    await act(async () => {
      retry.click();
    });
    expect(sessions).toBeGreaterThanOrEqual(firstRetryCount + 2);
    expect(document.activeElement).toBe(
      [...node.querySelectorAll('button')].find(
        (button) =>
          button.textContent?.trim() === 'Refresh access' &&
          button.closest('[aria-hidden="false"]'),
      ),
    );
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await audit(node);

    outage = 'denied';
    await act(async () => {
      [...node.querySelectorAll('button')]
        .find((button) => button.textContent === 'Refresh access')!
        .click();
    });
    expect(node.textContent).toContain('Sign in to continue');
    expect(document.activeElement?.textContent?.trim()).toBe('Repository access');
    await audit(node);
  } finally {
    await act(async () => root.unmount());
  }
}, 20000);

it('does not move focus when the user is outside the hidden repository panel', async () => {
  vi.useFakeTimers();
  let outage = false;
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/session'))
      return outage ? new Response('{}', { status: 503 }) : Response.json(session);
    if (url.endsWith('/auth/repositories')) return Response.json(snapshot);
    return Response.json({ reviews: [] });
  });
  vi.stubGlobal('fetch', fetcher);
  const outside = document.createElement('button');
  outside.textContent = 'Outside dashboard';
  document.body.append(outside);
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  try {
    await act(async () => root.render(<TenantDashboard tenantId={tenant} />));
    const toggle = [...node.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Show reviews'),
    )!;
    await act(async () => toggle.click());
    outside.focus();
    outage = true;
    await act(async () => vi.advanceTimersByTimeAsync(15000));
    expect(document.activeElement).toBe(outside);
    expect(node.textContent).toContain('Access is unavailable. Retrying automatically.');
  } finally {
    await act(async () => root.unmount());
  }
});

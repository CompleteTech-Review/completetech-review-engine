// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.test/"}
import { type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import axe from 'axe-core';
import { afterEach, expect, it, vi } from 'vitest';
import AuditPage from '../app/dashboard-preview/audit/page';
import PlanningPage from '../app/dashboard-preview/planning/page';
import RootLayout from '../app/layout';

vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('server-only', () => ({}));

afterEach(() => {
  document.documentElement.innerHTML = '';
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup(page: ReactElement) {
  const html = renderToStaticMarkup(await RootLayout({ children: page }));
  document.documentElement.innerHTML = html.replace(/^<html[^>]*>|<\/html>$/g, '');
  document.documentElement.lang = 'en';
  document.title = 'CompleteTech Review';
}

async function audit() {
  // jsdom has no layout or canvas; keep the existing axe rules used by preview coverage.
  const results = await axe.run(document, { rules: { 'color-contrast': { enabled: false } } });
  expect(results.violations).toEqual([]);
}

function expectNamedPlanningNavigation() {
  const names = [...document.querySelectorAll('nav[aria-label]')].map((nav) =>
    nav.getAttribute('aria-label'),
  );
  expect(names).toContain('Example planning sessions');
  expect(names).toContain('Retained draft versions');
}

function expectNamedAuditControls() {
  for (const id of ['actor', 'action', 'repository', 'from', 'to']) {
    const control = document.getElementById(id);
    expect(control).not.toBeNull();
    expect(control?.tagName).toMatch(/^(SELECT|INPUT)$/);
    expect(document.querySelector(`label[for="${id}"]`)).not.toBeNull();
  }
}

function expectVisibleFragmentTargetsResolveUniquely() {
  const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')];
  for (const link of links) {
    const id = decodeURIComponent(link.hash.slice(1));
    expect(id).not.toBe('');
    expect(
      [...document.querySelectorAll('[id]')].filter((element) => element.id === id),
    ).toHaveLength(1);
  }
}

it('audits the retained approved planning draft', async () => {
  await setup(
    await PlanningPage({ searchParams: Promise.resolve({ session: 'history', version: '1' }) }),
  );
  expect(document.body.textContent).toContain('Selected draft: version 1');
  expect(document.body.textContent).toContain('Selected version is approved');
  expect(document.body.textContent).toContain('Keep a searchable catalog');
  expectNamedPlanningNavigation();
  await audit();
});

it('audits an unavailable planning draft version', async () => {
  await setup(
    await PlanningPage({ searchParams: Promise.resolve({ session: 'history', version: '99' }) }),
  );
  expect(document.body.textContent).toContain('Requested draft version is unavailable');
  expect(document.body.textContent).not.toContain('Selected draft: version');
  expectNamedPlanningNavigation();
  await audit();
});

it('audits the current planning draft with its coverage gap', async () => {
  await setup(await PlanningPage({ searchParams: Promise.resolve({ session: 'history' }) }));
  expect(document.body.textContent).toContain('Selected draft: version 2');
  expect(document.body.textContent).toContain('Current draft: version 2 (not approved)');
  expect(document.body.textContent).toContain(
    'Coverage gap: the decided requirement to track catalog changes has no task.',
  );
  expectNamedPlanningNavigation();
  await audit();
});

it('audits a narrowed audit result and its filtered fragment targets', async () => {
  await setup(await AuditPage({ searchParams: Promise.resolve({ actor: 'alex' }) }));
  expect(document.body.textContent).toContain('delivery-example-101');
  expect(document.body.textContent).not.toContain('delivery-example-102');
  expectNamedAuditControls();
  expectVisibleFragmentTargetsResolveUniquely();
  await audit();
});

it('audits an audit query with no matching events', async () => {
  await setup(
    await AuditPage({ searchParams: Promise.resolve({ actor: 'alex', repository: 'harbor' }) }),
  );
  expect(document.body.textContent).toContain('No example events match these filters.');
  expect(document.querySelector('table')).toBeNull();
  expectNamedAuditControls();
  expectVisibleFragmentTargetsResolveUniquely();
  await audit();
});

it('audits malformed audit filters', async () => {
  await setup(await AuditPage({ searchParams: Promise.resolve({ from: 'not-a-date' }) }));
  expect(document.body.textContent).toContain('Invalid filters.');
  expect(document.body.textContent).not.toContain('delivery-example-101');
  expectNamedAuditControls();
  expectVisibleFragmentTargetsResolveUniquely();
  await audit();
});

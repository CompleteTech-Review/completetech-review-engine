// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.test/"}
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import axe from 'axe-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import InterviewPage from '../app/dashboard-preview/interview/page';
import PlanningPage from '../app/dashboard-preview/planning/page';
import RootLayout from '../app/layout';

vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('server-only', () => ({}));

type SearchParams = Record<string, string | string[]>;

beforeEach(() => {
  vi.stubEnv('BILLING_MODE', 'disabled');
});

afterEach(() => {
  vi.unstubAllEnvs();
  document.body.innerHTML = '';
});

async function setup(page: ReactElement) {
  const html = renderToStaticMarkup(await RootLayout({ children: page }));
  document.documentElement.innerHTML = html.replace(/^<html[^>]*>|<\/html>$/g, '');
  document.documentElement.lang = 'en';
  document.title = 'CompleteTech Review';
}

async function audit() {
  // jsdom has no layout or canvas; contrast requires a real browser.
  const results = await axe.run(document, { rules: { 'color-contrast': { enabled: false } } });
  expect(results.violations).toEqual([]);
}

function parseHref(href: string): { pathname: string; searchParams: SearchParams; hash: string } {
  const url = new URL(href, 'https://example.test');
  const searchParams: SearchParams = {};
  for (const [key, value] of url.searchParams.entries()) {
    const existing = searchParams[key];
    if (existing === undefined) {
      searchParams[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      searchParams[key] = [existing, value];
    }
  }
  return { pathname: url.pathname, searchParams, hash: url.hash.slice(1) };
}

function assertLandmarksIdsAndLinks(expectedCurrentByNav: Record<string, number>) {
  const navs = [...document.querySelectorAll('nav')];
  expect(navs.length).toBeGreaterThan(0);

  const seenNavNames = new Set<string>();
  for (const nav of navs) {
    const label = nav.getAttribute('aria-label')?.trim() ?? '';
    expect(label.length).toBeGreaterThan(0);
    expect(seenNavNames.has(label)).toBe(false);
    seenNavNames.add(label);

    const currentLinks = [...nav.querySelectorAll('a[aria-current]')];
    for (const current of currentLinks) {
      expect(current.getAttribute('aria-current')).toBe('page');
    }
    if (label in expectedCurrentByNav) {
      expect(currentLinks).toHaveLength(expectedCurrentByNav[label]!);
    } else {
      expect(currentLinks.length).toBeLessThanOrEqual(1);
    }
  }

  for (const label of Object.keys(expectedCurrentByNav)) {
    expect(seenNavNames.has(label)).toBe(true);
  }

  const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
  for (const id of ids) {
    expect(id.length).toBeGreaterThan(0);
  }
  expect(new Set(ids).size).toBe(ids.length);

  const links = [...document.querySelectorAll('a[href]')];
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    const name = (link.getAttribute('aria-label') ?? link.textContent ?? '').trim();
    expect(name.length).toBeGreaterThan(0);
  }
}

function getRequirementLinks(): HTMLAnchorElement[] {
  return [...document.querySelectorAll('a[href]')].filter((anchor) => {
    const href = anchor.getAttribute('href') ?? '';
    const parsed = parseHref(href);
    return (
      parsed.pathname === '/dashboard-preview/planning' &&
      parsed.searchParams.requirement !== undefined
    );
  }) as HTMLAnchorElement[];
}

it('traverses interview requirement links for selected history and approved older draft', async () => {
  await setup(await InterviewPage({ searchParams: Promise.resolve({}) }));
  assertLandmarksIdsAndLinks({ 'Example interview sessions': 1 });
  await audit();

  const requirementLinks = getRequirementLinks();
  expect(requirementLinks.length).toBe(2);

  const targets = requirementLinks.map((link) => parseHref(link.getAttribute('href')!));
  expect(targets).toEqual([
    {
      pathname: '/dashboard-preview/planning',
      searchParams: { session: 'history', version: '1', requirement: 'REQ-01' },
      hash: 'REQ-01',
    },
    {
      pathname: '/dashboard-preview/planning',
      searchParams: { session: 'history', version: '2', requirement: 'REQ-02' },
      hash: 'REQ-02',
    },
  ]);

  // Approved older draft (version 1, REQ-01)
  const approvedTarget = targets[0]!;
  await setup(await PlanningPage({ searchParams: Promise.resolve(approvedTarget.searchParams) }));
  assertLandmarksIdsAndLinks({
    'Example planning sessions': 1,
    'Retained draft versions': 1,
  });
  expect(document.getElementById(approvedTarget.hash)).not.toBeNull();
  expect(document.body.textContent).toContain('Approved draft: version 1');
  expect(document.body.textContent).toContain('Selected draft: version 1');
  expect(document.body.textContent).toContain('Selected version is approved');
  expect(document.body.textContent).toContain('Current draft: version 2 (not approved)');
  await audit();

  // Selected requirement history on unapproved current draft (version 2, REQ-02)
  const historyTarget = targets[1]!;
  await setup(await PlanningPage({ searchParams: Promise.resolve(historyTarget.searchParams) }));
  assertLandmarksIdsAndLinks({
    'Example planning sessions': 1,
    'Retained draft versions': 1,
  });
  expect(document.getElementById(historyTarget.hash)).not.toBeNull();
  expect(document.body.textContent).toContain('Approved draft: version 1');
  expect(document.body.textContent).toContain('Selected draft: version 2');
  expect(document.body.textContent).toContain('Selected version is not approved');
  expect(document.body.textContent).toContain('Coverage gap:');
  await audit();
});

it('traverses interview requirement links for the unapproved current draft', async () => {
  await setup(await InterviewPage({ searchParams: Promise.resolve({ session: 'unapproved' }) }));
  assertLandmarksIdsAndLinks({ 'Example interview sessions': 1 });
  await audit();

  const requirementLinks = getRequirementLinks();
  expect(requirementLinks).toHaveLength(1);
  const target = parseHref(requirementLinks[0]!.getAttribute('href')!);
  expect(target).toEqual({
    pathname: '/dashboard-preview/planning',
    searchParams: { session: 'unapproved', version: '1', requirement: 'REQ-01' },
    hash: 'REQ-01',
  });

  await setup(await PlanningPage({ searchParams: Promise.resolve(target.searchParams) }));
  assertLandmarksIdsAndLinks({
    'Example planning sessions': 1,
    'Retained draft versions': 1,
  });
  expect(document.getElementById(target.hash)).not.toBeNull();
  expect(document.body.textContent).toContain('No draft has been approved');
  expect(document.body.textContent).toContain('Current draft: version 1 (not approved)');
  expect(document.body.textContent).toContain('Selected version is not approved');
  await audit();
});

it('traverses interview requirement links for the missing-verifier state', async () => {
  await setup(
    await InterviewPage({ searchParams: Promise.resolve({ session: 'missing-verifier' }) }),
  );
  assertLandmarksIdsAndLinks({ 'Example interview sessions': 1 });
  await audit();

  const requirementLinks = getRequirementLinks();
  expect(requirementLinks).toHaveLength(1);
  const target = parseHref(requirementLinks[0]!.getAttribute('href')!);
  expect(target).toEqual({
    pathname: '/dashboard-preview/planning',
    searchParams: { session: 'missing-verifier', version: '1', requirement: 'REQ-01' },
    hash: 'REQ-01',
  });

  await setup(await PlanningPage({ searchParams: Promise.resolve(target.searchParams) }));
  assertLandmarksIdsAndLinks({
    'Example planning sessions': 1,
    'Retained draft versions': 1,
  });
  expect(document.getElementById(target.hash)).not.toBeNull();
  expect(document.body.textContent).toContain('No verifier result recorded for this draft');
  expect(document.body.textContent).toContain('No draft has been approved');
  await audit();
});

it.each([
  {
    name: 'repeated session selecting unapproved then history',
    href: '/dashboard-preview/planning?session=unapproved&session=history',
    expectedNavs: { 'Example planning sessions': 0 },
    expectedText: 'Requested example session is unavailable',
    forbiddenText: ['Approved draft:', 'Selected version is approved', 'Selected draft:'],
  },
  {
    name: 'repeated session selecting history then unapproved',
    href: '/dashboard-preview/planning?session=history&session=unapproved',
    expectedNavs: { 'Example planning sessions': 0 },
    expectedText: 'Requested example session is unavailable',
    forbiddenText: ['Approved draft:', 'Selected version is approved', 'Selected draft:'],
  },
  {
    name: 'repeated version selecting unapproved then approved',
    href: '/dashboard-preview/planning?session=history&version=2&version=1',
    expectedNavs: { 'Example planning sessions': 1, 'Retained draft versions': 0 },
    expectedText: 'Requested draft version is unavailable',
    forbiddenText: ['Selected version is approved', 'Selected draft:'],
  },
  {
    name: 'repeated version selecting approved then unapproved',
    href: '/dashboard-preview/planning?session=history&version=1&version=2',
    expectedNavs: { 'Example planning sessions': 1, 'Retained draft versions': 0 },
    expectedText: 'Requested draft version is unavailable',
    forbiddenText: ['Selected version is approved', 'Selected draft:'],
  },
  {
    name: 'repeated requirement on unapproved current draft',
    href: '/dashboard-preview/planning?session=history&version=2&requirement=REQ-02&requirement=REQ-01',
    expectedNavs: { 'Example planning sessions': 1, 'Retained draft versions': 1 },
    expectedText: 'Requested requirement is unavailable in this draft',
    forbiddenText: ['Selected version is approved'],
  },
])(
  'rejects $name without silently selecting another approved draft',
  async ({ href, expectedNavs, expectedText, forbiddenText }) => {
    const target = parseHref(href);
    await setup(await PlanningPage({ searchParams: Promise.resolve(target.searchParams) }));
    assertLandmarksIdsAndLinks(expectedNavs);
    expect(document.body.textContent).toContain(expectedText);
    for (const text of forbiddenText) {
      expect(document.body.textContent).not.toContain(text);
    }
    await audit();
  },
);

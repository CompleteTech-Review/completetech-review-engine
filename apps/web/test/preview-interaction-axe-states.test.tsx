// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.test/"}
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import axe from 'axe-core';
import { expect, it } from 'vitest';
import InterviewPage from '../app/dashboard-preview/interview/page';
import PlanningPage from '../app/dashboard-preview/planning/page';

async function markup(page: ReactNode) {
  return renderToStaticMarkup(page);
}

async function interview(session?: string) {
  return markup(
    await InterviewPage({
      searchParams: Promise.resolve(session === undefined ? {} : { session }),
    }),
  );
}

async function planning(url: URL) {
  const params = url.searchParams;
  return markup(
    await PlanningPage({
      searchParams: Promise.resolve({
        ...(params.has('session') ? { session: params.get('session')! } : {}),
        ...(params.has('version') ? { version: params.get('version')! } : {}),
        ...(params.has('requirement') ? { requirement: params.get('requirement')! } : {}),
      }),
    }),
  );
}

function load(html: string) {
  document.documentElement.innerHTML = html.replace(/^<html[^>]*>|<\/html>$/g, '');
  document.documentElement.lang = 'en';
  document.title = 'CompleteTech Review';
}

function currentLinks(nav: Element) {
  return [...nav.querySelectorAll('a[aria-current]')];
}

async function audit() {
  const results = await axe.run(document, { rules: { 'color-contrast': { enabled: false } } });
  expect(results.violations).toEqual([]);
}

it('follows the rendered interview link into the retained requirement and audits each state', async () => {
  const interviewHtml = await interview('history');
  const interviewDocument = new DOMParser().parseFromString(interviewHtml, 'text/html');
  const answerLink = [...interviewDocument.querySelectorAll('a')].find((link) =>
    link.textContent?.includes('REQ-01: Keep a searchable catalog'),
  );
  expect(answerLink).toBeDefined();
  const target = new URL(answerLink!.getAttribute('href')!, 'https://example.test');
  expect(target.pathname).toBe('/dashboard-preview/planning');
  expect(target.searchParams.get('session')).toBe('history');
  expect(target.searchParams.get('version')).toBe('1');
  expect(target.searchParams.get('requirement')).toBe('REQ-01');
  expect(target.hash).toBe('#REQ-01');

  const states = [
    { name: 'retained answer target', url: target, currentSession: true, currentVersion: true },
    {
      name: 'changed current draft',
      url: new URL('/dashboard-preview/planning?session=history&version=2', 'https://example.test'),
      currentSession: true,
      currentVersion: true,
    },
    {
      name: 'unapproved session',
      url: new URL('/dashboard-preview/planning?session=unapproved', 'https://example.test'),
      currentSession: true,
      currentVersion: true,
    },
    {
      name: 'unavailable version',
      url: new URL(
        '/dashboard-preview/planning?session=history&version=99',
        'https://example.test',
      ),
      currentSession: true,
      currentVersion: false,
    },
    {
      name: 'unknown requirement',
      url: new URL(
        '/dashboard-preview/planning?session=history&version=1&requirement=REQ-404',
        'https://example.test',
      ),
      currentSession: true,
      currentVersion: true,
    },
  ];

  for (const state of states) {
    const html = await planning(state.url);
    load(html);

    const fragment = decodeURIComponent(state.url.hash.slice(1));
    if (fragment) {
      expect(
        [...document.querySelectorAll('[id]')].filter((node) => node.id === fragment),
      ).toHaveLength(1);
      expect(document.getElementById(fragment)).not.toBeNull();
    }

    const navs = [...document.querySelectorAll('nav')];
    expect(navs.map((nav) => nav.getAttribute('aria-label'))).toEqual([
      'Example planning sessions',
      'Retained draft versions',
    ]);
    expect(currentLinks(navs[0]!)).toHaveLength(state.currentSession ? 1 : 0);
    expect(currentLinks(navs[1]!)).toHaveLength(state.currentVersion ? 1 : 0);
    for (const nav of navs) {
      for (const link of nav.querySelectorAll('a')) {
        expect(link.hasAttribute('aria-current')).toBe(
          link.getAttribute('aria-current') === 'page',
        );
      }
    }

    const table = document.querySelector('table');
    if (table) {
      const headers = [...table.querySelectorAll('thead th')];
      expect(headers.length).toBeGreaterThan(0);
      expect(headers.every((header) => header.getAttribute('scope') === 'col')).toBe(true);
      for (const row of table.querySelectorAll<HTMLTableRowElement>('tbody tr')) {
        expect(row.cells.length).toBe(headers.length);
      }
    }

    if (state.name === 'unapproved session')
      expect(document.body.textContent).toContain('No draft has been approved');
    if (state.name === 'unavailable version') {
      expect(document.body.textContent).toContain('Requested draft version is unavailable');
      expect(document.querySelector('table')).toBeNull();
    }
    if (state.name === 'unknown requirement') {
      expect(document.body.textContent).toContain(
        'Requested requirement is unavailable in this draft',
      );
    }
    await audit();
  }
});

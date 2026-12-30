// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.test/"}
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import axe from 'axe-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AuditPage from '../app/dashboard-preview/audit/page';
import ComparisonPage from '../app/dashboard-preview/comparison/page';
import DashboardPreview from '../app/dashboard-preview/page';
import BillingPage from '../app/dashboard-preview/billing/page';
import FindingPage from '../app/dashboard-preview/finding/page';
import InterviewPage from '../app/dashboard-preview/interview/page';
import PlanningPage from '../app/dashboard-preview/planning/page';
import QualityAlertsPage from '../app/dashboard-preview/quality-alerts/page';
import QualityPage from '../app/dashboard-preview/quality/page';
import ReviewPage from '../app/dashboard-preview/review/page';
import TrialPage from '../app/dashboard-preview/trial/page';
import DashboardPage from '../app/dashboard/[tenantId]/page';
import AgentsPage from '../app/docs/agents/page';
import ConfigurationPage from '../app/docs/configuration/page';
import InstallPage from '../app/docs/install/page';
import DocsLayout from '../app/docs/layout';
import DocsIndexPage from '../app/docs/page';
import TechWriterPage from '../app/docs/tech-writer/page';
import RootLayout from '../app/layout';
import HomePage from '../app/page';
import nextConfig from '../next.config';

vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('server-only', () => ({}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = '11111111-1111-1111-1111-111111111111';
const repo = '22222222-2222-2222-2222-222222222222';
const firstReview = {
  id: '30000000-0000-4000-8000-000000000001',
  headSha: 'a'.repeat(40),
  status: 'completed',
  decision: 'allow',
  routing: {
    tableVersion: 'routing-v1',
    selectedAgents: ['security', 'quality', 'docs'],
    mandatoryAgents: ['security'],
    depth: 3,
    risk: 'high',
    tiers: { security: 'critical', quality: 'standard', docs: 'lightweight' },
    fusionGroups: [['quality', 'docs']],
    justification: 'High risk changes need security review.',
  },
};
const secondReview = {
  id: '30000000-0000-4000-8000-000000000002',
  headSha: 'b'.repeat(40),
  status: 'completed',
  decision: 'review',
  routing: {
    tableVersion: 'routing-v2',
    selectedAgents: ['api', 'tests', 'docs'],
    mandatoryAgents: ['tests'],
    depth: 1,
    risk: 'low',
    tiers: { api: 'standard', tests: 'focused', docs: 'lightweight' },
    fusionGroups: [['api', 'docs']],
    justification: 'A focused API and test pass is sufficient.',
  },
};
let root: Root | undefined;

beforeEach(() => {
  vi.stubEnv('BILLING_MODE', 'disabled');
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  localStorage.clear();
  vi.unstubAllGlobals();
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

const docs = [DocsIndexPage, InstallPage, ConfigurationPage, AgentsPage, TechWriterPage];
const paths = [
  '/',
  '/docs',
  '/docs/install',
  '/docs/configuration',
  '/docs/agents',
  '/docs/tech-writer',
  '/dashboard-preview',
  '/dashboard-preview/audit',
  '/dashboard-preview/billing',
  '/dashboard-preview/comparison',
  '/dashboard-preview/interview',
  '/dashboard-preview/planning',
  '/dashboard-preview/finding',
  '/dashboard-preview/quality-alerts',
  '/dashboard-preview/quality',
  '/dashboard-preview/review',
  '/dashboard-preview/trial',
  '/dashboard/[tenantId]',
];

function pages(dir: string, path = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return pages(join(dir, entry.name), `${path}/${entry.name}`);
    const extensions = nextConfig.pageExtensions ?? ['tsx', 'ts', 'jsx', 'js'];
    return extensions.some((extension) => entry.name === `page.${extension}`) ? [path || '/'] : [];
  });
}

function checkInventory(dir: string, inventory: string[]) {
  expect(pages(dir).sort()).toEqual([...inventory].sort());
}

it('lists every web page so new routes need an axe fixture', () => {
  checkInventory(join(process.cwd(), 'app'), paths);
});

it.each([
  '/dashboard-preview/audit',
  '/dashboard-preview/billing',
  '/dashboard-preview/comparison',
  '/dashboard-preview/finding',
  '/dashboard-preview/interview',
  '/dashboard-preview/quality-alerts',
  '/dashboard-preview/quality',
  '/dashboard-preview/trial',
])('includes the %s preview in the route inventory', (path) => {
  expect(pages(join(process.cwd(), 'app'))).toContain(path);
  expect(paths).toContain(path);
  const incomplete = paths.filter((route) => route !== path);
  expect(() => checkInventory(join(process.cwd(), 'app'), incomplete)).toThrow();
});

it.each(['tsx', 'ts', 'jsx', 'js'])('rejects an unlisted page.%s route', (extension) => {
  const dir = mkdtempSync(join(tmpdir(), 'axe-pages-'));
  try {
    mkdirSync(join(dir, 'probe'));
    writeFileSync(join(dir, 'probe', `page.${extension}`), '');
    expect(pages(dir)).toEqual(['/probe']);
    expect(() => checkInventory(dir, [])).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('detects a known accessibility violation', async () => {
  await setup(
    <main>
      <h1>Fixture</h1>
      <button />
    </main>,
  );
  const result = await axe.run(document, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map((v) => v.id)).toContain('button-name');
});

it('audits the home page', async () => {
  await setup(<HomePage />);
  await audit();
});

it.each(docs)('audits a documentation page', async (Page) => {
  await setup(
    <DocsLayout>
      <Page />
    </DocsLayout>,
  );
  await audit();
});

it.each([undefined, 'north', 'south'])('audits the dashboard preview: %s', async (selected) => {
  await setup(
    await DashboardPreview({
      searchParams: Promise.resolve(selected === undefined ? {} : { tenant: selected }),
    }),
  );
  await audit();
});

it('audits the comparison preview', async () => {
  await setup(<ComparisonPage />);
  await audit();
});

it('audits the planning preview', async () => {
  await setup(await PlanningPage({ searchParams: Promise.resolve({}) }));
  await audit();
});

it('audits the audit preview', async () => {
  await setup(await AuditPage({ searchParams: Promise.resolve({}) }));
  await audit();
});

it.each([undefined, 'missing-verifier'])('audits the interview preview: %s', async (session) => {
  await setup(await InterviewPage({ searchParams: Promise.resolve(session ? { session } : {}) }));
  await audit();
});

it.each(['example-1', 'example-2', 'unknown'])('audits the finding preview: %s', async (id) => {
  await setup(await FindingPage({ searchParams: Promise.resolve({ id }) }));
  await audit();
});

it.each([
  ['billing', BillingPage],
  ['quality alerts', QualityAlertsPage],
  ['quality', QualityPage],
  ['review', ReviewPage],
  ['trial', TrialPage],
] as const)('audits the %s preview', async (_, Page) => {
  await setup(<Page />);
  await audit();
});

it.each(['signed-out', 'ready'] as const)('audits the tenant dashboard: %s', async (state) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (state === 'signed-out') return new Response(null, { status: 401 });
      if (url.endsWith('/session'))
        return Response.json({
          tenantId: tenant,
          user: { id: '1', login: 'user' },
          csrf: 'a'.repeat(43),
        });
      if (url.endsWith('/auth/repositories'))
        return Response.json({
          state: 'ready',
          servedAtMs: Date.now(),
          observedAtMs: Date.now(),
          expiresAtMs: Date.now() + 120000,
          repositories: [{ repositoryId: repo, fullName: 'org/repo' }],
        });
      return Response.json({ reviews: [] });
    }),
  );
  await setup(
    <main>
      <h1>Loading</h1>
    </main>,
  );
  document.body.innerHTML = '<div id="mount"></div>';
  root = createRoot(document.getElementById('mount')!);
  const page = await DashboardPage({ params: Promise.resolve({ tenantId: tenant }) });
  await act(async () => {
    root?.render(page);
  });
  expect(document.body.textContent).toContain(
    state === 'ready' ? 'Your repositories' : 'Sign in to continue',
  );
  await audit();
  if (state === 'ready') {
    const button = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Show reviews'),
    )!;
    await act(async () => {
      button.click();
    });
    expect(document.body.textContent).toContain('No reviews available.');
    await audit();
  }
});

it('audits populated reviews and the denied refresh status', async () => {
  vi.useFakeTimers();
  let denied = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/session'))
        return Response.json({
          tenantId: tenant,
          user: { id: '1', login: 'user' },
          csrf: 'a'.repeat(43),
        });
      if (url.endsWith('/auth/repositories'))
        return Response.json({
          state: 'ready',
          servedAtMs: Date.now(),
          observedAtMs: Date.now(),
          expiresAtMs: Date.now() + 120000,
          repositories: [{ repositoryId: repo, fullName: 'org/repo' }],
        });
      if (url.endsWith('/reviews') && denied) return new Response(null, { status: 403 });
      return Response.json({ reviews: [firstReview, secondReview] });
    }),
  );
  await setup(
    <main>
      <h1>Loading</h1>
    </main>,
  );
  document.body.innerHTML = '<div id="mount"></div>';
  root = createRoot(document.getElementById('mount')!);
  const page = await DashboardPage({ params: Promise.resolve({ tenantId: tenant }) });
  await act(async () => root?.render(page));
  const showReviews = [...document.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Show reviews'),
  )!;
  expect(showReviews.textContent).toContain('Show reviews');
  await act(async () => showReviews.click());
  await act(async () => vi.advanceTimersByTimeAsync(60_000));

  expect(document.body.textContent).toContain('Review aaaaaaaaaaaa');
  expect(document.body.textContent).toContain('Review bbbbbbbbbbbb');
  expect(document.body.textContent).toContain('Selected agents');
  expect(document.body.textContent).toContain('Mandatory agents');
  expect(document.body.textContent).toContain('Riskhigh');
  expect(document.body.textContent).toContain('Depth3');
  expect(document.body.textContent).toContain(
    'security: critical, quality: standard, docs: lightweight',
  );
  expect(document.body.textContent).toContain('Fusion groupsquality, docs');
  expect(document.body.textContent).toContain('High risk changes need security review.');
  expect(document.body.textContent).toContain('api: standard, tests: focused, docs: lightweight');
  expect(document.body.textContent).toContain('A focused API and test pass is sufficient.');
  const populatedAudit = audit();
  await act(async () => vi.advanceTimersByTimeAsync(100));
  await populatedAudit;

  denied = true;
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(document.body.textContent).toContain('Access is unavailable');
  expect(document.body.textContent).toContain(
    'We couldn’t verify your current access. Please try again.',
  );
  expect(document.body.textContent).not.toContain('High risk changes need security review.');
  expect(document.body.textContent).not.toContain('A focused API and test pass is sufficient.');
  const unavailableAudit = audit();
  await act(async () => vi.advanceTimersByTimeAsync(100));
  await unavailableAudit;
});

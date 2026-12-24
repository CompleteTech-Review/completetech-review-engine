import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AgentsPage from '../app/docs/agents/page';
import ConfigurationPage from '../app/docs/configuration/page';
import InstallPage from '../app/docs/install/page';
import DocsLayout from '../app/docs/layout';
import DocsIndexPage from '../app/docs/page';
import TechWriterPage from '../app/docs/tech-writer/page';
import RootLayout from '../app/layout';
import HomePage from '../app/page';

// Provide the request context that Next supplies when rendering the layouts.
vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('server-only', () => ({}));

const DOCS_ROUTES = [
  { path: '/docs', name: 'Overview', Page: DocsIndexPage },
  { path: '/docs/install', name: 'Install', Page: InstallPage },
  { path: '/docs/configuration', name: 'Configuration', Page: ConfigurationPage },
  { path: '/docs/agents', name: 'Agent catalog', Page: AgentsPage },
  { path: '/docs/tech-writer', name: 'Tech Writer', Page: TechWriterPage },
];

const ROUTES = [
  { path: '/', page: <HomePage /> },
  ...DOCS_ROUTES.map(({ path, Page }) => ({
    path,
    page: (
      <DocsLayout>
        <Page />
      </DocsLayout>
    ),
  })),
];

const MARKUP_TOKENS =
  /<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>|[^<]+|</gi;
const ATTRIBUTES = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
const VOID_ELEMENTS = new Set(
  'area base br col embed hr img input link meta param source track wbr'.split(' '),
);

interface StaticElement {
  readonly tag: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly ancestors: readonly StaticElement[];
  readonly hidden: boolean;
  readonly text: string[];
}

beforeEach(() => {
  vi.stubEnv('BILLING_MODE', 'disabled');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function renderPage(page: ReactElement): Promise<string> {
  return renderToStaticMarkup(await RootLayout({ children: page }));
}

function readAttributes(markup: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [, name, doubleQuoted, singleQuoted, unquoted] of markup.matchAll(ATTRIBUTES)) {
    if (name !== undefined) {
      attributes.set(name.toLowerCase(), doubleQuoted ?? singleQuoted ?? unquoted ?? '');
    }
  }
  return attributes;
}

// Inspect balanced static HTML from React. The assertions use element ancestry and text.
// CSS visibility and accessible-name computation need a browser.
function exposedElements(html: string): StaticElement[] {
  const stack: StaticElement[] = [];
  const exposed: StaticElement[] = [];
  for (const [token, closing, name, rawAttributes = ''] of html.matchAll(MARKUP_TOKENS)) {
    const parent = stack.at(-1);
    if (name === undefined) {
      if (parent?.hidden === false && !token.startsWith('<!--')) {
        for (const ancestor of stack) ancestor.text.push(token);
      }
      continue;
    }

    const tag = name.toLowerCase();
    if (closing === '/') {
      if (stack.pop()?.tag !== tag) throw new Error(`Unexpected closing tag ${tag} in test markup`);
      continue;
    }

    const attributes = readAttributes(rawAttributes);
    const element: StaticElement = {
      tag,
      attributes,
      ancestors: [...stack],
      hidden:
        parent?.hidden === true ||
        attributes.has('hidden') ||
        attributes.has('inert') ||
        attributes.get('aria-hidden')?.trim().toLowerCase() === 'true',
      text: [],
    };
    if (!element.hidden) exposed.push(element);
    if (!VOID_ELEMENTS.has(tag) && !token.endsWith('/>')) stack.push(element);
  }
  if (stack.length > 0) throw new Error('Unclosed element in React test markup');
  return exposed;
}

function textOf(element: StaticElement | undefined): string {
  const text = element?.text.join('') ?? '';
  return text.match(/\S+/g)?.join(' ') ?? '';
}

describe('public static accessibility', () => {
  it.each(ROUTES)(
    '$path declares English and renders one main landmark with a named level-one heading',
    async ({ page }) => {
      const exposed = exposedElements(await renderPage(page));
      const document = exposed.find((element) => element.tag === 'html');
      const landmarks = exposed.filter((element) => element.tag === 'main');
      const headings = exposed.filter((element) => element.tag === 'h1');

      expect(document?.attributes.get('lang')).toMatch(/^en(?:-[a-z0-9]+)*$/i);
      expect(landmarks).toHaveLength(1);
      expect(headings).toHaveLength(1);
      expect(headings[0]?.ancestors).toContain(landmarks[0]);
      expect(textOf(headings[0])).not.toBe('');
    },
  );

  it('renders named links to the docs routes within the named navigation landmark', async () => {
    const exposed = exposedElements(
      await renderPage(
        <DocsLayout>
          <DocsIndexPage />
        </DocsLayout>,
      ),
    );
    const navigation = exposed.find(
      (element) =>
        element.tag === 'nav' && element.attributes.get('aria-label') === 'Documentation',
    );
    expect(navigation).toBeDefined();

    const links = exposed
      .filter(
        (element) =>
          element.tag === 'a' && element.ancestors.some((ancestor) => ancestor === navigation),
      )
      .map((link) => ({ path: link.attributes.get('href'), name: textOf(link) }));
    expect(links).toEqual(
      expect.arrayContaining(DOCS_ROUTES.map(({ path, name }) => ({ path, name }))),
    );
  });

  it('explains the two planned apps separately on the install page', async () => {
    const elements = exposedElements(await renderPage(<InstallPage />));
    const permissions = elements.find(
      (element) => element.tag === 'section' && element.attributes.get('id') === 'app-permissions',
    );
    expect(permissions).toBeDefined();
    const within = elements.filter(
      (element) => permissions && element.ancestors.includes(permissions),
    );
    expect(textOf(within.find((element) => element.tag === 'h2'))).toMatch(/planned/i);
    expect(textOf(permissions)).toMatch(/personal account.*choose which repositories/i);
    expect(textOf(permissions)).toContain('Organization owners can install');
    expect(textOf(permissions)).toMatch(/repository admins.*repositories they administer/i);
    expect(textOf(permissions)).toContain('organization policy allows');
    expect(textOf(permissions)).toContain(
      'neither organization permissions nor repository administration',
    );
    expect(textOf(permissions)).toContain('ask an organization owner to install');
    const requirements = within.find(
      (element) =>
        element.attributes.get('href') ===
        'https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party#requirements-to-install-a-github-app',
    );
    expect(textOf(requirements)).toContain('GitHub App installation requirements');
    const items = within.filter((element) => element.tag === 'li').map(textOf);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/Review.*read.*pull requests.*checks/i);
    expect(items[0]).toContain('cannot edit issues, milestones or Projects');
    expect(items[1]).toMatch(/Tech Writer.*optional.*write access.*exact draft/i);
    expect(items[1]).toContain('cannot change code, submit reviews or update checks');
    expect(textOf(permissions)).toMatch(/separate read and write access to organization Projects/);
    expect(textOf(permissions)).toContain('permissions for both apps are still under review');
    const link = within.find((element) => element.attributes.get('href') === '/docs/tech-writer');
    expect(textOf(link)).toContain('Tech Writer');
  });

  it('renders scaffold statuses as named terms paired with textual descriptions', async () => {
    const exposed = exposedElements(await renderPage(<HomePage />));
    const statuses = exposed.flatMap((term, index) => {
      if (term.tag !== 'dt' || !term.ancestors.some((element) => element.tag === 'dl')) return [];

      const parent = term.ancestors.at(-1);
      const nextSibling = exposed
        .slice(index + 1)
        .find((element) => element.ancestors.at(-1) === parent);
      return nextSibling?.tag === 'dd' ? [[textOf(term), textOf(nextSibling)]] : [];
    });

    expect(statuses).toEqual(
      expect.arrayContaining([
        ['API', 'Scaffolded'],
        ['Worker', 'Scaffolded'],
        ['Dashboard', 'Scaffolded'],
      ]),
    );
  });

  it('excludes markup under an aria-hidden ancestor and preserves its following sibling', async () => {
    const html = await renderPage(
      <>
        <div aria-hidden="true">
          <div aria-hidden="false">
            <main>
              <h1>Hidden fixture heading</h1>
              <br />
            </main>
          </div>
        </div>
        <main>
          <h1>
            Visible <span>fixture heading</span>
            <span aria-hidden="true">Decorative fixture text</span>
          </h1>
        </main>
      </>,
    );

    expect(html).toContain('<h1>Hidden fixture heading</h1>');
    const exposed = exposedElements(html);
    expect(exposed.filter((element) => element.tag === 'h1').map(textOf)).toEqual([
      'Visible fixture heading',
    ]);
    expect(exposed.filter((element) => element.tag === 'main')).toHaveLength(1);
  });
});

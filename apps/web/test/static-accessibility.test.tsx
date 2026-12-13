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

beforeEach(() => {
  vi.stubEnv('BILLING_MODE', 'disabled');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function renderPage(page: ReactElement): Promise<string> {
  return renderToStaticMarkup(await RootLayout({ children: page }));
}

function hidesSubtree(attributes: string): boolean {
  for (const [, name, doubleQuoted, singleQuoted, unquoted] of attributes.matchAll(ATTRIBUTES)) {
    const attribute = name?.toLowerCase();
    const value = doubleQuoted ?? singleQuoted ?? unquoted;
    if (attribute === 'hidden' || attribute === 'inert') return true;
    if (attribute === 'aria-hidden' && value?.trim().toLowerCase() === 'true') return true;
  }
  return false;
}

// These fixtures are balanced React markup. Filter attribute-hidden subtrees before checking
// semantics and text. CSS visibility and accessible-name computation need a browser.
function removeHiddenMarkup(html: string): string {
  let hiddenDepth = 0;
  return html.replace(
    MARKUP_TOKENS,
    (token, closing: string | undefined, name?: string, attributes = '') => {
      if (name === undefined) return hiddenDepth === 0 && !token.startsWith('<!--') ? token : '';
      if (closing === '/') {
        if (hiddenDepth === 0) return token;
        hiddenDepth -= 1;
        return '';
      }
      if (hiddenDepth === 0 && !hidesSubtree(attributes)) return token;
      if (!VOID_ELEMENTS.has(name.toLowerCase()) && !token.endsWith('/>')) hiddenDepth += 1;
      return '';
    },
  );
}

// Ignore presentational inline tags and whitespace in rendered text assertions.
function textContent(markup: string | undefined): string {
  return (markup ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('public static accessibility', () => {
  it.each(ROUTES)(
    '$path declares English and renders one main landmark with a named level-one heading',
    async ({ page }) => {
      const html = await renderPage(page);
      const exposed = removeHiddenMarkup(html);

      expect(html).toMatch(/<html(?=\s)[^>]*\slang="en(?:-[a-z0-9]+)*"/i);
      expect(exposed.match(/<main[\s>]/g) ?? []).toHaveLength(1);
      expect(exposed.match(/<h1[\s>]/g) ?? []).toHaveLength(1);

      const main = /<main(?:\s[^>]*)?>([\s\S]*?)<\/main>/.exec(exposed);
      const heading = /<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/.exec(main?.[1] ?? '');
      expect(textContent(heading?.[1])).not.toBe('');
    },
  );

  it('renders named links to the docs routes within the named navigation landmark', async () => {
    const exposed = removeHiddenMarkup(
      await renderPage(
        <DocsLayout>
          <DocsIndexPage />
        </DocsLayout>,
      ),
    );
    const navigation = /<nav(?=\s)[^>]*\saria-label="Documentation"[^>]*>([\s\S]*?)<\/nav>/.exec(
      exposed,
    );

    const links = Array.from(
      (navigation?.[1] ?? '').matchAll(/(<a(?:\s[^>]*)?>)([\s\S]*?)<\/a>/g),
      ([, opening, contents]) => ({
        path: /\shref="([^"]+)"/.exec(opening ?? '')?.[1],
        name: textContent(contents),
      }),
    );
    expect(links).toEqual(
      expect.arrayContaining(DOCS_ROUTES.map(({ path, name }) => ({ path, name }))),
    );
  });

  it('renders scaffold statuses as named terms paired with textual descriptions', async () => {
    const exposed = removeHiddenMarkup(await renderPage(<HomePage />));
    const lists = exposed.match(/<dl(?:\s[^>]*)?>[\s\S]*?<\/dl>/g) ?? [];
    const statuses = lists.flatMap((list) =>
      Array.from(
        list.matchAll(/<dt(?:\s[^>]*)?>([\s\S]*?)<\/dt>\s*<dd(?:\s[^>]*)?>([\s\S]*?)<\/dd>/g),
        ([, term, description]) => [textContent(term), textContent(description)],
      ),
    );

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
          <h1>Visible fixture heading</h1>
        </main>
      </>,
    );

    expect(html).toContain('<h1>Hidden fixture heading</h1>');
    const exposed = removeHiddenMarkup(html);
    expect(exposed).not.toContain('Hidden fixture heading');
    expect(exposed).toContain('<h1>Visible fixture heading</h1>');
    expect(exposed.match(/<main[\s>]/g) ?? []).toHaveLength(1);
  });
});

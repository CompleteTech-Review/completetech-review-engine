import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import AgentsPage from '../app/docs/agents/page';

it('names the AccessFirst catalog article from its own heading', () => {
  const html = renderToStaticMarkup(<AgentsPage />);
  const cards = html.match(/<article class="agent-card"[^>]*>[\s\S]*?<\/article>/g) ?? [];
  const accessFirst = cards.find((card) => card.includes('>AccessFirst</h3>'));

  expect(accessFirst).toMatch(
    /<article\b[^>]*\baria-labelledby="agent-access-first"[^>]*>[\s\S]*?<h3 id="agent-access-first">AccessFirst<\/h3>/,
  );
  expect(html.match(/ id="agent-access-first"/g)).toHaveLength(1);
});

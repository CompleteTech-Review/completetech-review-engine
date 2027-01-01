// @vitest-environment jsdom
import axe from 'axe-core';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WorkflowBuilder from '../app/dashboard/[tenantId]/workflow-builder';

vi.mock('../app/dashboard/[tenantId]/workflow-editor', () => ({
  default: ({
    source,
    onSourceChange,
  }: {
    source: string;
    onSourceChange: (source: string) => void;
  }) => (
    <div>
      <label htmlFor="draft">Draft</label>
      <textarea
        id="draft"
        value={source}
        onChange={(event) => onSourceChange(event.target.value)}
      />
    </div>
  ),
}));

const draft = (ids: string[]) =>
  JSON.stringify({
    nodes: ids.map((id, index) => ({
      id,
      type: index === 0 ? 'trigger' : 'finish',
      dependsOn: index ? [ids[index - 1]] : [],
      config: {},
    })),
  });
const identity = {
  userId: '1',
  login: 'user',
  csrf: 'token',
  snapshot: {
    deadline: 1,
    wallDeadline: 1,
    state: 'ready' as const,
    servedAtMs: 0,
    observedAtMs: 0,
    expiresAtMs: 1,
    repositories: [],
  },
};
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('main'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function Harness({ initial = draft(['a', 'b', 'c']) }: { initial?: string }) {
  const [source, setSource] = useState(initial);
  return (
    <WorkflowBuilder
      tenantId="tenant"
      identity={identity}
      source={source}
      onSourceChange={setSource}
      onInvalid={() => {}}
    />
  );
}
async function render(element: React.ReactNode) {
  await act(async () => root.render(element));
}
function button(label: string) {
  return container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
}
async function press(label: string) {
  const target = button(label);
  target.focus();
  await act(async () => target.click());
  return document.activeElement;
}
function ids() {
  return JSON.parse(container.querySelector('textarea')!.value).nodes.map(
    (node: { id: string }) => node.id,
  );
}
async function audit() {
  const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations).toEqual([]);
}

it('returns focus to the moved node through repeated moves to both ends and reversal', async () => {
  await render(<Harness />);
  expect(await press('Move b down')).toBe(button('Move b up'));
  expect(ids()).toEqual(['a', 'c', 'b']);
  expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe(
    'Moved b to position 3.',
  );
  expect(await press('Move b up')).toBe(button('Move b up'));
  expect(ids()).toEqual(['a', 'b', 'c']);
  expect(await press('Move b up')).toBe(button('Move b down'));
  expect(ids()).toEqual(['b', 'a', 'c']);
  expect(await press('Move b down')).toBe(button('Move b down'));
  expect(await press('Move b down')).toBe(button('Move b up'));
  expect(ids()).toEqual(['a', 'c', 'b']);
  expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe(
    'Moved b to position 3.',
  );
});

it('handles a single-node draft without exposing an invalid move', async () => {
  await render(<Harness initial={draft(['only'])} />);
  const up = button('Move only up');
  const down = button('Move only down');
  expect(up.disabled).toBe(true);
  expect(down.disabled).toBe(true);
  await audit();
  expect(container.querySelector('textarea')?.value).toBe(draft(['only']));
});

it('does not steal editor focus on unrelated source changes or rejected drops, and focuses after repair', async () => {
  await render(<Harness initial={'{"nodes":["broken"]}'} />);
  await audit();
  const editor = container.querySelector('textarea')!;
  editor.focus();
  expect(document.activeElement).toBe(editor);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      editor,
      draft(['a', 'b']),
    );
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.activeElement).toBe(editor);
  expect(button('Move b down')).toBeTruthy();
  await audit();
  await act(async () => {
    const first = container.querySelector('li')!;
    first.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
  });
  expect(document.activeElement).toBe(editor);
});

it('keeps focus and announcements independent while auditing populated markup', async () => {
  await render(<Harness />);
  await audit();
  const focused = await press('Move b up');
  expect(focused).toBe(button('Move b down'));
  const announcement = container.querySelector('[aria-live="polite"]');
  expect(announcement?.textContent).toBe('Moved b to position 1.');
  expect(document.activeElement).toBe(focused);
});

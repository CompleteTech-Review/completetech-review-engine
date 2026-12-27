// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import WorkflowBuilder from '../app/dashboard/[tenantId]/workflow-builder';

vi.mock('../app/dashboard/[tenantId]/workflow-editor', () => ({
  default: ({ source }: { source: string }) => <pre data-testid="editor">{source}</pre>,
}));
const source = JSON.stringify({
  nodes: [
    { id: 'a', type: 'trigger', dependsOn: [], config: {} },
    { id: 'b', type: 'finish', dependsOn: ['a'], config: {} },
  ],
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
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => act(() => root.render(null)));
function Harness() {
  const [draft, setDraft] = useState(source);
  return (
    <WorkflowBuilder
      tenantId="tenant"
      identity={identity}
      source={draft}
      onSourceChange={setDraft}
      onInvalid={() => {}}
    />
  );
}
it('moves nodes with buttons and drag while retaining the editor document', () => {
  act(() => root.render(<Harness />));
  act(() => (container.querySelector('[aria-label="Move b up"]') as HTMLButtonElement).click());
  expect(
    JSON.parse(container.querySelector('pre')!.textContent!).nodes.map((n: { id: string }) => n.id),
  ).toEqual(['b', 'a']);
  expect(container.textContent).toContain('Moved b to position 1.');
  const items = container.querySelectorAll('li');
  const start = new Event('dragstart', { bubbles: true, cancelable: true });
  Object.defineProperty(start, 'dataTransfer', { value: { effectAllowed: '' } });
  act(() => items[0]!.dispatchEvent(start));
  act(() => items[1]!.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true })));
  expect(
    JSON.parse(container.querySelector('pre')!.textContent!).nodes.map((n: { id: string }) => n.id),
  ).toEqual(['a', 'b']);
});
it('keeps an ambiguous draft in the editor without exposing move controls', () => {
  const ambiguous =
    '{"nodes":[{"id":"a","type":"t"},{"id":"b","type":"t","dependsOn":["a"],"dependsOn":[]}]}';
  const onSourceChange = vi.fn();
  act(() =>
    root.render(
      <WorkflowBuilder
        tenantId="tenant"
        identity={identity}
        source={ambiguous}
        onSourceChange={onSourceChange}
        onInvalid={() => {}}
      />,
    ),
  );
  expect(container.querySelector('pre')!.textContent).toBe(ambiguous);
  expect(container.querySelectorAll('button')).toHaveLength(0);
  expect(onSourceChange).not.toHaveBeenCalled();
});

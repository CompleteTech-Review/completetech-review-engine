// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import ProviderConnectionsPreview, {
  testMessage,
} from '../app/dashboard-preview/provider-connections';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('renders only fixed messages for test outcomes, including hostile diagnostics', () => {
  expect(testMessage({ status: 'passed', secret: 'synthetic-secret' })).toBe(
    'Connection test passed.',
  );
  for (const result of [
    null,
    { error: 'synthetic-secret' },
    'synthetic-secret',
    { status: 'failed' },
  ]) {
    expect(testMessage(result)).toBe('Connection test unavailable.');
  }
});

it('labels the simulation and displays no credentials while testing', async () => {
  const node = document.createElement('div');
  const root = createRoot(node);
  await act(async () => root.render(<ProviderConnectionsPreview />));
  expect(node.textContent).toContain('Example data only');
  expect(node.textContent).toContain('No connection is changed or tested');
  expect(node.querySelector('input')).toBeNull();
  await act(async () => node.querySelector('button')!.click());
  expect(node.textContent).toContain('Connection test passed.');
  expect(node.textContent).toContain('Simulated result');
  await act(async () => root.unmount());
});

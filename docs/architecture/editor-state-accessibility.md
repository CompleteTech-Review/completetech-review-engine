# Workflow editor state accessibility checks

`apps/web/test/editor-state-accessibility.test.tsx` mounts the existing workflow editor in a labeled jsdom page and audits its invalid JSON, pending validation, returned path-specific diagnostics, incomplete policy checks, cleared-after-edit state and corrected draft. Synthetic session and validation responses keep the test offline. Assertions cover the textarea description, visible error wording, polite announcement region, disabled pending button, diagnostic path and stale-message clearing.

The axe run disables color contrast because jsdom has no layout or canvas. These checks do not cover browser rendering or contrast, and the manual keyboard audit remains outstanding. Run the focused test with `pnpm --filter @ctr/web exec vitest run test/editor-state-accessibility.test.tsx --maxWorkers=1`.

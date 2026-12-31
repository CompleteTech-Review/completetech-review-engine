# Planning preview interaction accessibility states

`apps/web/test/preview-interaction-axe-states.test.tsx` follows the retained
requirement link rendered by the interview preview. It parses the link's real
session, version, requirement, and fragment values, then renders the requested
planning preview from those values.

The jsdom check verifies that the fragment resolves to exactly one element,
both navigation regions have names and expose only the selected link as current,
and requirement table cells continue to match their scoped column headers when
the selected draft changes. Axe runs for the retained target, a session without
approval, an unavailable version, and an unknown requirement. The existing
jsdom color-contrast exclusion is unchanged.

Run the focused check with:

```bash
pnpm --filter @ctr/web exec vitest run test/preview-interaction-axe-states.test.tsx --maxWorkers=1
```

This is automated jsdom evidence only. A person still needs to complete and
record the manual keyboard audit, including focus order and operation in a
browser.

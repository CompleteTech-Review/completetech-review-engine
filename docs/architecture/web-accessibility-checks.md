# Web accessibility checks

CI's web unit tests run axe-core against the home page, every documentation page,
the dashboard preview and the tenant dashboard. The dashboard uses synthetic session
and repository responses; the test covers signed-out, signed-in and expanded-review
states. A route inventory check requires an update when a page is added. Run locally:

```bash
pnpm --filter @ctr/web^... build
pnpm --filter @ctr/web exec vitest run test/axe-accessibility.test.tsx --maxWorkers=1
```

These checks run in jsdom, not a browser. Axe's color-contrast rule is disabled
because jsdom does not implement layout and canvas; CSS rendering, contrast, focus
order and keyboard operation need browser and human review. Automated checks do not
establish WCAG conformance. The manual keyboard audit remains to be performed and
recorded by a person. Revert the test and its axe dependency to roll back the CI check.

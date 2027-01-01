# Planning link axe traversal

`apps/web/test/planning-link-axe-traversal.test.tsx` extends automated accessibility
evidence beyond the default planning preview rendered by
`apps/web/test/axe-accessibility.test.tsx`. It starts from the fictional
`InterviewPage`, parses the actual requirement link query strings rendered on each
session, and renders the resulting `PlanningPage` under `RootLayout` in jsdom.

## Exercised paths

| Source interview state                                  | Followed link / query string                                                               | Verified planning state                                                                                                                                                  |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/dashboard-preview/interview` (default `history`)      | `/dashboard-preview/planning?session=history&version=1&requirement=REQ-01#REQ-01`          | Approved older draft (`Selected version is approved`, `Current draft: version 2 (not approved)`), `#REQ-01` target present                                               |
| `/dashboard-preview/interview` (default `history`)      | `/dashboard-preview/planning?session=history&version=2&requirement=REQ-02#REQ-02`          | Selected requirement history on unapproved current draft (`Approved draft: version 1`, `Selected version is not approved`, coverage gap shown), `#REQ-02` target present |
| `/dashboard-preview/interview?session=unapproved`       | `/dashboard-preview/planning?session=unapproved&version=1&requirement=REQ-01#REQ-01`       | Unapproved current draft (`No draft has been approved`, `Selected version is not approved`), `#REQ-01` target present                                                    |
| `/dashboard-preview/interview?session=missing-verifier` | `/dashboard-preview/planning?session=missing-verifier&version=1&requirement=REQ-01#REQ-01` | Missing-verifier state (`No verifier result recorded for this draft`, `No draft has been approved`), `#REQ-01` target present                                            |
| Repeated `session` query arguments                      | `session=unapproved&session=history`, `session=history&session=unapproved`                 | Rejected as unavailable; no approved draft selected and no active session link                                                                                           |
| Repeated `version` query arguments                      | `session=history&version=2&version=1`, `session=history&version=1&version=2`               | Rejected as unavailable; no approved draft selected and no active draft version link                                                                                     |
| Repeated `requirement` query arguments                  | `session=history&version=2&requirement=REQ-02&requirement=REQ-01`                          | Reported unavailable in the current draft without selecting an approved draft                                                                                            |

Each rendered page is checked for:

- named, uniquely labeled `<nav>` landmarks (`Example interview sessions`,
  `Example planning sessions`, `Retained draft versions`),
- unambiguous `aria-current="page"` state within each navigation set,
- unique non-empty element `id` attributes,
- non-empty accessible text on every `a[href]` link, and
- zero axe-core violations using the existing configuration.

## Axe setup and limitations

The test reuses the existing jsdom setup from
`apps/web/test/axe-accessibility.test.tsx`: `axe.run(document, { rules: { 'color-contrast': { enabled: false } } })`.
No extra rule exclusions are added. `color-contrast` stays disabled because jsdom
does not implement layout or canvas.

This is automated coverage over fictional preview fixtures only. It does not
exercise a real GitHub thread, live approval, or receipt, and it cannot certify
WCAG conformance or keyboard operation.

## Remaining manual browser checks

A person still needs to inspect these routes in a real browser and record the
results before claiming WCAG 2.2 AA conformance or completing the manual keyboard
audit:

- Color contrast for text, links, table headers, and current-page indicators.
- Keyboard-only navigation (`Tab`, `Shift+Tab`, `Enter`) across interview session
  links, requirement links, planning session links, and draft version links.
- Focus visibility, logical focus order, and fragment scroll/focus landing on
  `#REQ-01` and `#REQ-02`.
- Screen reader announcements for named navigation landmarks, `aria-current="page"`,
  the requirements table headers, and unavailable-state messages.
- Zoom/reflow behavior and horizontal scrolling of the requirements register table.

## Verification command

```bash
pnpm --filter @ctr/web exec vitest run test/planning-link-axe-traversal.test.tsx --maxWorkers=1
```

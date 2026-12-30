# Populated review accessibility coverage

`apps/web/test/axe-accessibility.test.tsx` audits the tenant dashboard with two
synthetic completed reviews. The records have distinct decisions and routing
details, including selected and mandatory agents, risk, depth, tiers, fusion
groups and justifications. The test checks that the review content and its
meaningful text labels are present before running axe with the existing enabled
rules.

The test then refreshes the review request into a denied response. It verifies
that the previous review details disappear and the access unavailable status is
shown, then runs axe against that status display. The fixture stubs network
requests and restores fake timers, React mounts, globals and environment state
after each test.

This is automated jsdom axe coverage only. Browser keyboard navigation and focus
behavior, and color contrast in a real browser, still need manual checks. No
manual audit is claimed, and this coverage does not change or approve a design.

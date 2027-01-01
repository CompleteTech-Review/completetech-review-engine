# Dashboard recovery accessibility

When a temporary session check fails while a repository panel is expanded, the
dashboard hides that panel immediately and exposes named **Refresh access** and
**Sign out** actions. If focus was inside the panel, focus moves to **Refresh
access**. After access is revalidated, focus returns to the still available
control that had focus before the outage. If access is lost, focus moves to the
visible **Repository access** heading. Focus stays where the user moved it when
it is outside the panel or recovery actions.

`apps/web/test/dashboard-recovery-accessibility.test.tsx` covers the mocked
session outage, repeated automatic retry, restored access, denied access, focus
placement, action names, an outside focus target, and axe audits during outage
and recovery. The jsdom audits disable color contrast because jsdom has no
browser layout or canvas. This automated coverage does not establish full WCAG
conformance.

Manual keyboard checks remain: tab through the expanded panel, trigger a
temporary outage with focus on an inner control, confirm the recovery action is
announced and usable, retry through successful and denied access, and move focus
outside the panel during the outage to confirm it stays there. Check visible
focus styling and screen reader announcements in supported browsers.

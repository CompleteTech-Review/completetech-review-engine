# Review timeline status updates

The [review preview](../design/review-stage-fixture.md) already shows stage
names, IDs, dependencies and text statuses. The [agent card](../design/review-agent-stages.md)
already has an atomic status for all nine states, finding and unresolved totals,
severity counts and an ordered row with a vote for each model step.

## Updates after mount

The workflow and each model timeline have separate, initially empty, polite
status regions. They sit outside the ordered lists so a refresh can announce
just the changes. The first render establishes a baseline. Later renders match
records by stable ID and combine changes from the same update in supplied order.
Identical data and order changes leave the live text untouched. No code moves
focus, polls or requests review data.

- A workflow message includes the stage name, ID and new status, such as
  “Scan (west) — Blocked.” Missing status still reads “No result”.
- A step message includes the agent, model and step ID, such as
  “Security (west), Atlas (retry) — Vote Comment.” A vote can arrive while
  the card stays completed. Newly supplied or changed finding counts, votes,
  elapsed times and costs appear independently. Zero is a result. Missing
  values and context mode alone produce no result announcement.

Callers should keep the same review mounted across refreshes, key cards by
stable identity and supply a unique `agent.id` when agent names repeat. That
ID is included in the accessible card and step text without changing visible
labels. Stage IDs must be unique in the graph and step IDs within each card.
Mount a fresh view for a different review to reset the baseline.

## Offline evidence and limits

Run the focused check after building web dependencies.

```sh
pnpm --filter @ctr/web exec vitest run test/timeline-status-updates.test.tsx --maxWorkers=1
```

React DOM rerenders in jsdom check text changes, node identity, quiet refreshes,
ordered rows and retained focus. Axe checks the rendered components with the
[same contrast limitation](web-accessibility-checks.md) as the preview suite.
These synthetic fixtures cannot verify live delivery, speech timing, browser
contrast or keyboard navigation. The design owner still needs to review the
announcements. Maintainers must check browser and screen reader behavior,
record a manual keyboard audit and confirm coverage of all surfaces before
assessing WCAG conformance.

Reverting the component changes restores the original card status and static lists.

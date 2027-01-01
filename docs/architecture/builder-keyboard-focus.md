# Workflow builder keyboard focus

The offline workflow builder keeps focus on the moved node after a successful reorder. It
prefers the control matching the move direction and uses the opposite enabled control at an
end of the list. A single-node draft has no enabled move control. A pending focus request is
bound to the exact reordered source, so an unrelated editor change or rejected drop does not
move focus. Position announcements remain in the polite live region. The editor stays mounted
in production routes as before: the builder itself remains unmounted pending release readiness.

## Automated evidence

`apps/web/test/builder-keyboard-focus.test.tsx` checks repeated movement to each end, reversal,
single-node controls, malformed draft repair, focus preservation for unrelated edits and a
rejected drop, and independent focus and announcement assertions. It runs axe against both a
populated builder and repaired markup, with color contrast disabled because jsdom has no layout
or canvas.

## Reproducible manual keyboard walkthrough

This is a procedure for a browser session; it is not a record of a manual observation. The
builder is intentionally not mounted in production, so run the focused test fixture in a local
development harness or temporarily render the component in a non-production route.

1. Tab to a middle node's **Move down** button and activate it with Enter or Space. Confirm that
   the same node moves one position and focus stays on its **Move down** button.
2. Activate **Move down** repeatedly until the node reaches the end. Confirm focus moves to that
   node's enabled **Move up** button at the boundary.
3. Activate **Move up** repeatedly to return it to the beginning. Confirm focus stays on **Move
   up** until the boundary, then moves to **Move down**.
4. Listen for the polite position announcement after each successful move. Edit the JSON draft
   and perform a rejected drop; confirm focus stays in the editor in both cases.
5. With a malformed draft, repair the JSON in the editor and confirm focus stays in the editor
   as the node controls appear. With a one-node draft, confirm both move buttons are disabled.

No browser or screen-reader observation is claimed by this change.

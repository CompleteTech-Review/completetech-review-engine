# Joint suggestions after posted fingerprint filtering

`apps/worker/test/suggestion-joint-filter-replay.test.ts` uses an admitted synthetic
JavaScript capture with two independently valid edits that both declare the same
top-level `const`, plus an unrelated finding with no edit. The unfiltered dry run
retains all three findings and both suggestion fences; applying the two fences
together produces a JavaScript parse error. Posted fingerprint history then suppresses
each conflicting finding in turn. The retained candidate and its range still resolve
through the original finding index, the unrelated comment remains inline, and parsing
the complete source after applying exactly the emitted suggestions succeeds. The
suppressed finding remains in the review summary. The same replay is exercised with
the conflict findings in reversed order.

The replay also makes the remaining candidate syntactically invalid and confirms that
the composer leaves its ordinary inline comment without suggestion markup. A history
with a different repository scope is rejected before a plan is returned. All successful
previews identify the admitted reviewed commit and have an empty writes list.

This is an offline interaction check. The existing sanitizer and per-candidate syntax
screen are unchanged; this test applies the rendered set as a whole to verify the
filtering outcome. It does not change or authorize posted receipt history, and it does
not establish live GitHub application behavior.

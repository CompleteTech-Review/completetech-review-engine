# TestPilot hunk and test footprint replay

The inline replay in `packages/evidence/test/testpilot-hunk-footprint-replay.test.ts` feeds the same synthetic per-test LCOV reports and changed ranges to `buildTestpilotTestFootprint` and `buildTestpilotHunkAttribution`. The files deliberately reuse a hunk ID across paths, include adjacent hunks, and include a sparse hunk. The expected path/hunk/test triples are hand-labelled in the test from the stated line intersections.

The clean replay has two tests with three covered changed lines each. Both builders produce the six labelled associations. The hunk view retains the adjacent boundaries and reports 1/2 coverage for each two-line hunk and 1/3 for each sparse three-line hunk. Reversing report order preserves the footprint and associations.

The negative replay exchanges the two reported path labels. Each test still has three covered lines, and each path/hunk still has the same coverage percentage, but every test is attributed to the other path. Against the hand labels, triple precision and recall fall from 1.0 to 0.0. This demonstrates why unchanged totals and percentages do not establish correct path/test associations.

The replay computes precision and recall over distinct `(path, hunk ID, test ID)` triples: true positives divided by predicted triples for precision, and true positives divided by hand-labelled triples for recall. It does not score line-level attribution, weight large hunks, estimate performance on real repositories, verify report completeness or provenance, run tests, or exercise GitHub. The records are synthetic and inline; no external corpus is modified. The external evaluation gate remains untouched.
